(function() {
    'use strict';

    const NAME_CELL_SELECTOR = '#grid-container_hot .ht_clone_left td[id^="placementName-"]';
    const PLACEMENT_CELL_SELECTOR = '#grid-container_hot .ht_clone_left td[id^="placementNumber-"]';
    const STATUS_CELL_SELECTOR = '#grid-container_hot .ht_master .htCore td[id^="buyStatus-"]';
    const INDICATOR_CLASS = 'toolshed-actualise-buy-status-indicator';
    const INDICATOR_SELECTOR = `.${INDICATOR_CLASS}`;
    const INDICATOR_ICON_CLASS = 'toolshed-actualise-buy-status-icon';
    const TOOLTIP_ID = 'toolshed-actualise-buy-status-tooltip';
    const TOOLTIP_CLASS = 'toolshed-actualise-buy-status-tooltip';
    const TOOLTIP_GAP_PX = 8;
    const TOOLTIP_MARGIN_PX = 8;
    const PRIVATE_USE_GLYPH_PATTERN = /[\uE000-\uF8FF]/g;
    const BRIDGE_SOURCE = 'ops-toolshed-actualise-month-bridge';
    const BRIDGE_EVENT_TYPE = 'ops-toolshed-actualise-month-data';
    const BRIDGE_REQUEST_TYPE = 'ops-toolshed-actualise-month-request-latest';

    const STATUS_PRESENTATIONS = Object.freeze({
        SUCCESSFUL: { label: 'Successful', icon: 'fa-check-circle', className: 'successful', color: '--mo-success-dark-color' },
        SUCCESS: { label: 'Successful', icon: 'fa-check-circle', className: 'successful', color: '--mo-success-dark-color' },
        PENDING: { label: 'Pending', icon: 'fa-flag', className: 'pending', color: '--mo-alert-color' },
        PROCESSING: { label: 'Pending', icon: 'fa-flag', className: 'pending', color: '--mo-alert-color' },
        IN_PROGRESS: { label: 'Pending', icon: 'fa-flag', className: 'pending', color: '--mo-alert-color' },
        FAILED: { label: 'Failed', icon: 'fa-times-circle', className: 'failed', color: '--mo-error-dark-color' },
        ERROR: { label: 'Error', icon: 'fa-times-circle', className: 'failed', color: '--mo-error-dark-color' },
        UNSUCCESSFUL: { label: 'Failed', icon: 'fa-times-circle', className: 'failed', color: '--mo-error-dark-color' }
    });

    let initialized = false;
    let contextKey = '';
    let statusesByPlacementNumber = new Map();
    const statusSnapshotsByRow = new Map();
    let activeTooltipOwner = null;
    let tooltipEl = null;

    function getRouteParams() {
        return new URLSearchParams(window.location.hash.replace(/^#/, ''));
    }

    function isActualiseRoute() {
        const params = getRouteParams();
        return params.get('ptb-ctx') === 'actualize' || params.get('route') === 'actualize';
    }

    function getRowKey(cell, prefix) {
        return cell.id.startsWith(prefix) ? cell.id.slice(prefix.length) : '';
    }

    function getStatusLabel(statusCell) {
        return String(statusCell?.textContent || '')
            .replace(PRIVATE_USE_GLYPH_PATTERN, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function getContextKey() {
        const params = getRouteParams();
        return [params.get('campaign-id') || '', params.get('mos') || '', params.get('ptb-ctx') || params.get('route') || ''].join('|');
    }

    function requestLatestStatusRows() {
        if (!isActualiseRoute()) return;
        window.postMessage({ source: BRIDGE_SOURCE, type: BRIDGE_REQUEST_TYPE }, window.location.origin);
    }

    function resetStatusContext() {
        const nextContextKey = getContextKey();
        if (nextContextKey === contextKey) return;
        contextKey = nextContextKey;
        statusSnapshotsByRow.clear();
        statusesByPlacementNumber = new Map();
        requestLatestStatusRows();
    }

    function cloneNativeIcon(sourceIcon) {
        const icon = sourceIcon.cloneNode(true);
        const color = window.getComputedStyle(sourceIcon).color;
        if (color) icon.style.color = color;
        return icon;
    }

    function getPlacementNumber(nameCell, rowKey) {
        const rowCell = nameCell.closest('tr')?.querySelector(`[id="placementNumber-${rowKey}"]`);
        const placementCell = rowCell || document.querySelector(`${PLACEMENT_CELL_SELECTOR}[id="placementNumber-${rowKey}"]`);
        return String(placementCell?.textContent || '').trim();
    }

    function readLiveStatusCell(statusCell) {
        if (!statusCell) return null;
        const sourceIcon = statusCell.querySelector('i.buy-status, img, svg');
        return {
            icon: sourceIcon ? cloneNativeIcon(sourceIcon) : null,
            label: getStatusLabel(statusCell)
        };
    }

    function captureStatusCells(statusCells, placementNumbersByRow) {
        statusCells.forEach((statusCell, rowKey) => {
            const snapshot = readLiveStatusCell(statusCell);
            if (!snapshot?.icon) {
                statusSnapshotsByRow.delete(rowKey);
                return;
            }
            statusSnapshotsByRow.set(rowKey, {
                ...snapshot,
                placementNumber: placementNumbersByRow.get(rowKey) || ''
            });
        });
    }

    function getStatusSnapshot(statusValue) {
        const normalizedStatus = String(statusValue || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
        const presentation = STATUS_PRESENTATIONS[normalizedStatus];
        if (!presentation) return null;

        const icon = document.createElement('i');
        icon.className = `buy-status fa ${presentation.icon} ${presentation.className}`;
        icon.style.color = `var(${presentation.color})`;
        return { icon, label: presentation.label };
    }

    function handleNativeStatusRows(event) {
        if (event.source !== window || event.origin !== window.location.origin) return;
        const message = event.data;
        if (message?.source !== BRIDGE_SOURCE || message.type !== BRIDGE_EVENT_TYPE) return;

        const detail = message.detail;
        const params = getRouteParams();
        const expectedMonth = (params.get('mos') || '').slice(0, 7);
        if (!isActualiseRoute() || !detail ||
            detail.campaignId !== (params.get('campaign-id') || '') ||
            (expectedMonth && detail.requestMonth !== expectedMonth) ||
            !Array.isArray(detail.buyStatusRows)) return;

        statusesByPlacementNumber = new Map();
        detail.buyStatusRows.forEach(row => {
            const placementNumber = String(row?.placementNumber || '').trim();
            if (!placementNumber || placementNumber.length > 64) return;
            statusesByPlacementNumber.set(placementNumber, getStatusSnapshot(row?.buyStatus));
        });
        // Forward only observed pending rows. A previous successful status is
        // never evidence that a newly submitted finance update has finished.
        const pendingRows = detail.buyStatusRows.filter(row =>
            ['PENDING', 'PROCESSING', 'IN_PROGRESS'].includes(String(row?.buyStatus || '').trim().toUpperCase())
        ).map(row => ({ placementNumber: row.placementNumber }));
        if (expectedMonth && detail.requestMonth === expectedMonth &&
            pendingRows.length && window.chrome?.runtime?.sendMessage) {
            try {
                const sent = chrome.runtime.sendMessage({ action: 'financeTimingObserve', campaignId: detail.campaignId,
                    month: expectedMonth, observedAt: detail.observedAt, rows: pendingRows });
                sent?.catch?.(() => {});
            } catch (_) { /* Extension may be reloading. */ }
        }
        statusSnapshotsByRow.clear();
        apply();
    }

    function hideTooltip() {
        if (activeTooltipOwner) {
            activeTooltipOwner.removeAttribute('aria-describedby');
            activeTooltipOwner = null;
        }
        document.querySelectorAll(`[aria-describedby="${TOOLTIP_ID}"]`).forEach(element => {
            element.removeAttribute('aria-describedby');
        });
        if (tooltipEl) {
            tooltipEl.remove();
            tooltipEl = null;
        }
        document.getElementById(TOOLTIP_ID)?.remove();
    }

    function positionTooltip(indicator, tooltip) {
        const rect = indicator.getBoundingClientRect();
        const bounds = tooltip.getBoundingClientRect();
        const viewportWidth = document.documentElement?.clientWidth || window.innerWidth || 0;
        const viewportHeight = document.documentElement?.clientHeight || window.innerHeight || 0;
        let left = rect.left + (rect.width - bounds.width) / 2;
        if (viewportWidth > 0 && bounds.width > 0) {
            left = Math.max(
                TOOLTIP_MARGIN_PX,
                Math.min(left, viewportWidth - bounds.width - TOOLTIP_MARGIN_PX)
            );
        }
        const belowTop = rect.bottom + TOOLTIP_GAP_PX;
        const fitsBelow = viewportHeight <= 0 || belowTop + bounds.height <= viewportHeight - TOOLTIP_MARGIN_PX;
        const aboveTop = rect.top - bounds.height - TOOLTIP_GAP_PX;
        const top = fitsBelow
            ? belowTop
            : (aboveTop >= TOOLTIP_MARGIN_PX
                ? aboveTop
                : Math.max(TOOLTIP_MARGIN_PX, viewportHeight - bounds.height - TOOLTIP_MARGIN_PX));
        tooltip.style.left = `${Math.round(left)}px`;
        tooltip.style.top = `${Math.round(top)}px`;
    }

    function showTooltip(indicator) {
        if (!initialized || !isActualiseRoute() || !indicator?.isConnected) {
            hideTooltip();
            return;
        }
        const text = String(indicator.getAttribute('aria-label') || '').trim();
        if (!text) {
            hideTooltip();
            return;
        }
        hideTooltip();
        const tooltip = document.createElement('div');
        tooltip.id = TOOLTIP_ID;
        tooltip.className = TOOLTIP_CLASS;
        tooltip.setAttribute('role', 'tooltip');
        tooltip.textContent = text;
        (document.body || document.documentElement).appendChild(tooltip);
        indicator.setAttribute('aria-describedby', TOOLTIP_ID);
        activeTooltipOwner = indicator;
        tooltipEl = tooltip;
        positionTooltip(indicator, tooltip);
    }

    function handleMouseOver(event) {
        const indicator = event.target?.closest?.(INDICATOR_SELECTOR);
        if (indicator && !indicator.contains(event.relatedTarget)) {
            showTooltip(indicator);
        }
    }

    function handleMouseOut(event) {
        const indicator = event.target?.closest?.(INDICATOR_SELECTOR);
        if (indicator && indicator === activeTooltipOwner && !indicator.contains(event.relatedTarget)) {
            hideTooltip();
        }
    }

    function handleFocusIn(event) {
        const indicator = event.target?.closest?.(INDICATOR_SELECTOR);
        if (indicator) showTooltip(indicator);
    }

    function handleFocusOut(event) {
        const indicator = event.target?.closest?.(INDICATOR_SELECTOR);
        if (indicator && indicator === activeTooltipOwner) {
            hideTooltip();
        }
    }

    function handleKeyDown(event) {
        if (event.key === 'Escape') hideTooltip();
    }

    function removeIndicator(indicator) {
        if (indicator === activeTooltipOwner) hideTooltip();
        indicator.remove();
    }

    function removeIndicators(root = document) {
        hideTooltip();
        root.querySelectorAll(INDICATOR_SELECTOR).forEach(removeIndicator);
    }

    function updateIndicator(indicator, sourceIcon, statusLabel) {
        const iconSignature = [
            sourceIcon.tagName,
            sourceIcon.getAttribute('class') || '',
            sourceIcon.getAttribute('src') || '',
            sourceIcon.getAttribute('style') || '',
            sourceIcon.innerHTML || ''
        ].join('\u001f');

        const ariaLabel = statusLabel ? `Buy status: ${statusLabel}` : 'Buy status';
        indicator.removeAttribute('title');
        indicator.setAttribute('role', 'img');
        indicator.setAttribute('tabindex', '0');
        indicator.setAttribute('aria-label', ariaLabel);
        indicator.dataset.iconSignature = iconSignature;
        indicator.dataset.status = statusLabel;

        if (activeTooltipOwner === indicator && tooltipEl) {
            if (tooltipEl.textContent !== ariaLabel) {
                tooltipEl.textContent = ariaLabel;
            }
            positionTooltip(indicator, tooltipEl);
        }

        if (indicator.firstElementChild?.dataset?.sourceSignature === iconSignature) return;

        const icon = sourceIcon.cloneNode(true);
        icon.removeAttribute('id');
        icon.removeAttribute('title');
        icon.setAttribute('aria-hidden', 'true');
        icon.classList.add(INDICATOR_ICON_CLASS);
        icon.dataset.sourceSignature = iconSignature;
        indicator.replaceChildren(icon);
    }

    function resolveRowStatus(rowKey, placementNumber, statusCells) {
        if (statusCells.has(rowKey)) {
            const liveStatus = readLiveStatusCell(statusCells.get(rowKey));
            return liveStatus?.icon ? liveStatus : null;
        }
        if (placementNumber && statusesByPlacementNumber.has(placementNumber)) {
            const bridgeStatus = statusesByPlacementNumber.get(placementNumber);
            if (bridgeStatus?.icon) return bridgeStatus;
        }
        const snapshot = statusSnapshotsByRow.get(rowKey);
        if (snapshot?.icon && (!placementNumber || !snapshot.placementNumber || snapshot.placementNumber === placementNumber)) {
            return snapshot;
        }
        return null;
    }

    function apply() {
        if (!initialized) return 0;

        if (!isActualiseRoute()) {
            contextKey = '';
            statusSnapshotsByRow.clear();
            statusesByPlacementNumber = new Map();
            removeIndicators();
            return 0;
        }

        resetStatusContext();

        const statusCells = new Map(
            Array.from(document.querySelectorAll(STATUS_CELL_SELECTOR))
                .map(cell => [getRowKey(cell, 'buyStatus-'), cell])
                .filter(([rowKey]) => rowKey)
        );
        const nameCells = Array.from(document.querySelectorAll(NAME_CELL_SELECTOR));
        const placementNumbersByRow = new Map();
        nameCells.forEach(nameCell => {
            const rowKey = getRowKey(nameCell, 'placementName-');
            placementNumbersByRow.set(rowKey, getPlacementNumber(nameCell, rowKey));
        });
        captureStatusCells(statusCells, placementNumbersByRow);

        const retainedIndicators = new Set();

        nameCells.forEach(nameCell => {
            const rowKey = getRowKey(nameCell, 'placementName-');
            const placementNumber = placementNumbersByRow.get(rowKey) || '';
            const status = resolveRowStatus(rowKey, placementNumber, statusCells);
            let indicator = nameCell.querySelector(INDICATOR_SELECTOR);

            if (!status?.icon) {
                if (indicator) removeIndicator(indicator);
                return;
            }

            if (!indicator) {
                indicator = document.createElement('span');
                indicator.className = INDICATOR_CLASS;
                nameCell.appendChild(indicator);
            }

            updateIndicator(indicator, status.icon, status.label);
            retainedIndicators.add(indicator);
        });

        document.querySelectorAll(INDICATOR_SELECTOR).forEach(indicator => {
            if (!retainedIndicators.has(indicator)) removeIndicator(indicator);
        });

        if (activeTooltipOwner && !retainedIndicators.has(activeTooltipOwner)) {
            hideTooltip();
        }

        return retainedIndicators.size;
    }

    function handleNavigation() {
        if (!isActualiseRoute()) {
            contextKey = '';
            statusSnapshotsByRow.clear();
            statusesByPlacementNumber = new Map();
            removeIndicators();
            return;
        }
        hideTooltip();
        resetStatusContext();
        apply();
    }

    function initialize() {
        if (initialized) return;
        initialized = true;
        window.addEventListener('message', handleNativeStatusRows);
        window.addEventListener('hashchange', handleNavigation);
        window.addEventListener('popstate', handleNavigation);
        document.addEventListener('mouseover', handleMouseOver);
        document.addEventListener('mouseout', handleMouseOut);
        document.addEventListener('focusin', handleFocusIn);
        document.addEventListener('focusout', handleFocusOut);
        document.addEventListener('keydown', handleKeyDown);
        document.addEventListener('scroll', hideTooltip, true);
        window.addEventListener('resize', hideTooltip);
        if (typeof window.opsToolshedExtensionState?.subscribe === 'function') {
            window.opsToolshedExtensionState.subscribe(active => {
                if (active) {
                    resetStatusContext();
                    apply();
                    return;
                }
                contextKey = '';
                statusSnapshotsByRow.clear();
                statusesByPlacementNumber = new Map();
                removeIndicators();
            });
        }
        resetStatusContext();
        apply();
    }

    window.actualiseBuyStatusFeature = {
        initialize,
        apply,
        isActualiseRoute
    };
})();
