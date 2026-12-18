(function () {
    'use strict';

    const TOOLBAR_SELECTOR = '#cm-prisma-online-toolbar mo-toolbar';
    const ACTUALISE_BTN_SELECTOR = 'mo-toolbar-item[icon-name="actualize"], mo-toolbar-item[iconname="actualize"]';
    const PENDING_MASTER_SELECTOR = '#grid-container_hot .ht_master td.cell-invalid.mo-menu';
    const PENDING_FALLBACK_SELECTOR = '#grid-container_hot td.cell-invalid.mo-menu';
    const OPEN_MENU_SELECTOR = 'div.hot-bs-dropdown.dropdown.open > ul.dropdown-menu.show, ul.dropdown-menu.show';

    const BUTTON_ID = 'toolshed-reflight-all-btn';
    const POPOVER_ID = 'toolshed-reflight-all-popover';
    const DROPDOWN_ITEM_CLASS = 'toolshed-reflight-all-item';
    const DROPDOWN_DIVIDER_CLASS = 'toolshed-reflight-all-divider';

    let initialized = false;
    let isRunning = false;
    let observer = null;
    let applyFrame = null;
    let statusResetTimer = null;
    let boundClick = null;
    let boundKeydown = null;
    let boundScrollOrResize = null;

    function getCellKey(cell, index) {
        if (!cell) return String(index);
        if (cell.id) return cell.id;
        const caret = cell.querySelector('.mo-menu-caret');
        if (caret?.dataset?.row !== undefined && caret?.dataset?.col !== undefined) {
            return `${caret.dataset.row}:${caret.dataset.col}`;
        }
        return `idx:${index}`;
    }

    function getPendingCells() {
        const master = document.querySelector('#grid-container_hot .ht_master');
        const candidates = master
            ? document.querySelectorAll(PENDING_MASTER_SELECTOR)
            : document.querySelectorAll(PENDING_FALLBACK_SELECTOR);

        const seen = new Set();
        const result = [];
        let idx = 0;

        for (const cell of candidates) {
            if (!cell.querySelector('.distribution-error-icon')) continue;
            if (!cell.querySelector('.mo-menu-caret.has-action')) continue;
            const key = getCellKey(cell, idx++);
            if (seen.has(key)) continue;
            seen.add(key);
            result.push(cell);
        }

        return result;
    }

    function isDistributionMenu(menu) {
        if (!menu) return false;
        const submenus = menu.querySelectorAll(':scope > li.dropdown-submenu');
        for (const li of submenus) {
            if (!li.querySelector('ul.distribution-month-container')) continue;
            const anchor = li.querySelector(':scope > a');
            const label = (anchor?.textContent || '').trim();
            if (/^(Reflight|Redistribute)\s+(evenly|as\s+weighted)\b/i.test(label)) {
                return true;
            }
        }
        return false;
    }

    function enhanceOpenDropdown() {
        const menus = document.querySelectorAll(OPEN_MENU_SELECTOR);
        for (const menu of menus) {
            if (!isDistributionMenu(menu)) continue;
            if (menu.querySelector(`.${DROPDOWN_ITEM_CLASS}`)) continue;

            const dividerTop = document.createElement('li');
            dividerTop.setAttribute('role', 'presentation');
            dividerTop.className = `divider ${DROPDOWN_DIVIDER_CLASS}`;

            const weightedItem = document.createElement('li');
            weightedItem.setAttribute('role', 'presentation');
            weightedItem.className = DROPDOWN_ITEM_CLASS;
            const weightedLink = document.createElement('a');
            weightedLink.setAttribute('role', 'menuitem');
            weightedLink.setAttribute('tabindex', '-1');
            weightedLink.setAttribute('href', 'javascript:void(0)');
            weightedLink.dataset.toolshedReflightMode = 'weighted';
            weightedLink.textContent = 'Redistribute all, weighted';
            weightedItem.appendChild(weightedLink);

            const evenlyItem = document.createElement('li');
            evenlyItem.setAttribute('role', 'presentation');
            evenlyItem.className = DROPDOWN_ITEM_CLASS;
            const evenlyLink = document.createElement('a');
            evenlyLink.setAttribute('role', 'menuitem');
            evenlyLink.setAttribute('tabindex', '-1');
            evenlyLink.setAttribute('href', 'javascript:void(0)');
            evenlyLink.dataset.toolshedReflightMode = 'evenly';
            evenlyLink.textContent = 'Redistribute all, evenly';
            evenlyItem.appendChild(evenlyLink);

            const dividerBottom = document.createElement('li');
            dividerBottom.setAttribute('role', 'presentation');
            dividerBottom.className = `divider ${DROPDOWN_DIVIDER_CLASS}`;

            const revertLi = Array.from(menu.children).find(li =>
                /revert\s+change/i.test((li.textContent || '').trim())
            );

            if (revertLi) {
                menu.insertBefore(dividerTop, revertLi);
                menu.insertBefore(weightedItem, revertLi);
                menu.insertBefore(evenlyItem, revertLi);
                menu.insertBefore(dividerBottom, revertLi);
            } else {
                menu.appendChild(dividerTop);
                menu.appendChild(weightedItem);
                menu.appendChild(evenlyItem);
                menu.appendChild(dividerBottom);
            }
        }
    }

    function closePopover() {
        const existing = document.getElementById(POPOVER_ID);
        if (existing) existing.remove();
        const btn = document.getElementById(BUTTON_ID);
        if (btn) btn.setAttribute('aria-expanded', 'false');
    }

    function positionPopover(popover, anchor) {
        const rect = anchor.getBoundingClientRect();
        const margin = 8;
        const gap = 6;
        const popRect = popover.getBoundingClientRect();
        const popWidth = popRect.width || 160;
        const popHeight = popRect.height || 90;

        let left = rect.left;
        if (left + popWidth > window.innerWidth - margin) {
            left = window.innerWidth - popWidth - margin;
        }
        left = Math.max(margin, left);

        let top = rect.bottom + gap;
        if (top + popHeight > window.innerHeight - margin && rect.top - gap - popHeight >= margin) {
            top = rect.top - gap - popHeight;
        }

        popover.style.left = `${Math.round(left)}px`;
        popover.style.top = `${Math.round(top)}px`;
    }

    function openPopover(anchor) {
        closePopover();
        const pendingCount = getPendingCells().length;
        const popover = document.createElement('div');
        popover.id = POPOVER_ID;
        popover.className = 'toolshed-reflight-all-popover';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', 'Redistribute all options');

        const title = document.createElement('div');
        title.className = 'toolshed-reflight-all-popover-title';
        title.textContent = pendingCount > 0 ? `Redistribute all (${pendingCount})` : 'Choose method';

        const weightedBtn = document.createElement('button');
        weightedBtn.type = 'button';
        weightedBtn.className = 'toolshed-reflight-all-option';
        weightedBtn.dataset.toolshedReflightMode = 'weighted';
        weightedBtn.textContent = 'Weighted';

        const evenlyBtn = document.createElement('button');
        evenlyBtn.type = 'button';
        evenlyBtn.className = 'toolshed-reflight-all-option';
        evenlyBtn.dataset.toolshedReflightMode = 'evenly';
        evenlyBtn.textContent = 'Evenly';

        popover.append(title, weightedBtn, evenlyBtn);
        document.body.appendChild(popover);
        positionPopover(popover, anchor);
        anchor.setAttribute('aria-expanded', 'true');
        weightedBtn.focus();
    }

    function syncToolbarButton() {
        const toolbar = document.querySelector(TOOLBAR_SELECTOR);
        const actualiseBtn = toolbar?.querySelector(ACTUALISE_BTN_SELECTOR);
        let btn = document.getElementById(BUTTON_ID);
        const pendingCount = getPendingCells().length;
        const shouldShow = Boolean(toolbar && actualiseBtn && (pendingCount > 0 || isRunning || statusResetTimer !== null));

        if (!shouldShow) {
            if (btn) btn.remove();
            closePopover();
            return;
        }

        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.id = BUTTON_ID;
            btn.className = 'toolshed-reflight-all-btn';
            btn.setAttribute('aria-haspopup', 'dialog');
            btn.setAttribute('aria-expanded', 'false');
            btn.setAttribute('aria-label', 'Redistribute all pending cells');
            btn.dataset.toolbarPlacement = 'original';
            btn.textContent = 'Redistribute all';
        }

        if (btn.parentElement !== toolbar || actualiseBtn.nextElementSibling !== btn) {
            toolbar.insertBefore(btn, actualiseBtn.nextSibling);
        }

        btn.disabled = isRunning;
        if (btn.disabled) closePopover();
    }

    function setButtonStatus(text) {
        const btn = document.getElementById(BUTTON_ID);
        if (btn) btn.textContent = text;
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function triggerMousePress(el) {
        if (!el) return;
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        if (!el.isConnected) return;
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
        if (el.isConnected) el.click();
    }

    async function waitForOpenDistributionMenu(timeoutMs = 300) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() <= deadline) {
            const menus = Array.from(document.querySelectorAll(OPEN_MENU_SELECTOR)).filter(isDistributionMenu);
            if (menus.length > 0) return menus[menus.length - 1];
            await sleep(5);
        }
        return null;
    }

    async function waitForCellOrMenuSettled(cell, menu, timeoutMs = 150) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() <= deadline) {
            if (
                !menu?.isConnected ||
                !menu.classList.contains('show') ||
                !cell?.isConnected ||
                !cell.classList.contains('cell-invalid')
            ) {
                return;
            }
            await sleep(5);
        }
    }

    function findSubmenuForMode(menu, mode) {
        const pattern = mode === 'weighted'
            ? /^(Reflight|Redistribute)\s+(as\s+)?weighted\b/i
            : /^(Reflight|Redistribute)\s+evenly\b/i;

        for (const li of menu.querySelectorAll(':scope > li.dropdown-submenu')) {
            const anchor = li.querySelector(':scope > a');
            const label = (anchor?.textContent || '').trim();
            if (pattern.test(label) && li.querySelector('ul.distribution-month-container')) {
                return li;
            }
        }
        return null;
    }

    function isSaveEnabled(saveBtn) {
        return Boolean(saveBtn && !saveBtn.disabled && !saveBtn.classList.contains('disabled'));
    }

    function selectAllMonths(submenu) {
        const container = submenu.querySelector('ul.distribution-month-container');
        if (!container) return null;

        const selectAll = container.querySelector('.distribution-select-all');
        if (selectAll) {
            selectAll.click();
        }

        const saveBtn = container.querySelector('.distribute-save-button');
        if (!isSaveEnabled(saveBtn)) {
            const checkboxes = container.querySelectorAll('.distribution-month-list input[type="checkbox"]');
            for (const checkbox of checkboxes) {
                if (!checkbox.disabled && !checkbox.checked) {
                    checkbox.click();
                    if (!checkbox.checked) {
                        checkbox.checked = true;
                        checkbox.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            }
        }

        return container;
    }

    function closeOpenDistributionMenu() {
        const openMenus = Array.from(document.querySelectorAll(OPEN_MENU_SELECTOR))
            .filter(isDistributionMenu);
        if (openMenus.length === 0) return;
        for (const openMenu of openMenus) {
            const cancelBtn = openMenu.querySelector('.distribute-cancel-button');
            if (cancelBtn) {
                triggerMousePress(cancelBtn);
            }
        }
        document.body.click();
    }

    async function runReflightAll(mode) {
        if (isRunning) return 0;
        const normalizedMode = mode === 'evenly' ? 'evenly' : 'weighted';

        isRunning = true;
        closePopover();
        if (statusResetTimer) {
            clearTimeout(statusResetTimer);
            statusResetTimer = null;
        }
        if (applyFrame !== null) {
            if (typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(applyFrame);
            } else {
                clearTimeout(applyFrame);
            }
            applyFrame = null;
        }
        syncToolbarButton();
        setButtonStatus('Redistributing...');

        let processedCount = 0;
        const attemptedKeys = new Set();

        try {
            while (true) {
                const pending = getPendingCells();
                let targetCell = null;
                let targetKey = null;

                for (let i = 0; i < pending.length; i++) {
                    const key = getCellKey(pending[i], i);
                    if (!attemptedKeys.has(key)) {
                        targetCell = pending[i];
                        targetKey = key;
                        break;
                    }
                }

                if (!targetCell) break;
                attemptedKeys.add(targetKey);

                const caret = targetCell.querySelector('.mo-menu-caret.has-action');
                if (!caret) continue;

                caret.click();
                const menu = await waitForOpenDistributionMenu(300);
                if (!menu) continue;

                const submenu = findSubmenuForMode(menu, normalizedMode);
                if (!submenu) {
                    closeOpenDistributionMenu();
                    await waitForCellOrMenuSettled(targetCell, menu, 150);
                    continue;
                }

                const container = selectAllMonths(submenu);
                const saveBtn = container?.querySelector('.distribute-save-button');
                if (isSaveEnabled(saveBtn)) {
                    triggerMousePress(saveBtn);
                    processedCount++;
                } else {
                    const cancelBtn = container?.querySelector('.distribute-cancel-button');
                    if (cancelBtn) triggerMousePress(cancelBtn);
                    else closeOpenDistributionMenu();
                }

                await waitForCellOrMenuSettled(targetCell, menu, 150);
            }
        } finally {
            isRunning = false;
            if (processedCount > 0) {
                setButtonStatus(`Redistributed ${processedCount}`);
                statusResetTimer = setTimeout(() => {
                    statusResetTimer = null;
                    setButtonStatus('Redistribute all');
                    syncToolbarButton();
                }, 1800);
            } else {
                setButtonStatus('Redistribute all');
            }
            syncToolbarButton();
        }

        return processedCount;
    }

    function handleDocumentClick(event) {
        const target = event.target;
        if (!(target instanceof Element)) return;

        const modeTrigger = target.closest('[data-toolshed-reflight-mode]');
        if (modeTrigger) {
            event.preventDefault();
            event.stopPropagation();
            const mode = modeTrigger.dataset.toolshedReflightMode;
            closeOpenDistributionMenu();
            runReflightAll(mode);
            return;
        }

        const toolbarBtn = target.closest(`#${BUTTON_ID}`);
        if (toolbarBtn) {
            event.preventDefault();
            event.stopPropagation();
            if (toolbarBtn.disabled) return;
            if (document.getElementById(POPOVER_ID)) {
                closePopover();
            } else {
                openPopover(toolbarBtn);
            }
            return;
        }

        if (!target.closest(`#${POPOVER_ID}`)) {
            closePopover();
        }
    }

    function handleDocumentKeydown(event) {
        if (event.key === 'Escape' && document.getElementById(POPOVER_ID)) {
            closePopover();
            document.getElementById(BUTTON_ID)?.focus();
        }
    }

    function handleScrollOrResize() {
        if (document.getElementById(POPOVER_ID)) {
            closePopover();
        }
    }

    function apply() {
        if (!initialized) {
            init();
            return;
        }
        syncToolbarButton();
        enhanceOpenDropdown();
    }

    function scheduleApply() {
        if (!initialized || applyFrame !== null) return;
        const schedule = typeof window.requestAnimationFrame === 'function'
            ? window.requestAnimationFrame
            : callback => window.setTimeout(callback, 0);
        applyFrame = schedule(() => {
            applyFrame = null;
            if (!initialized) return;
            apply();
        });
    }

    function init() {
        if (initialized) {
            apply();
            return;
        }
        initialized = true;

        boundClick = handleDocumentClick;
        boundKeydown = handleDocumentKeydown;
        boundScrollOrResize = handleScrollOrResize;

        document.addEventListener('click', boundClick, true);
        document.addEventListener('keydown', boundKeydown);
        window.addEventListener('resize', boundScrollOrResize);
        window.addEventListener('scroll', boundScrollOrResize, true);

        observer = new MutationObserver(() => {
            scheduleApply();
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class']
        });

        apply();
    }

    function destroy() {
        initialized = false;
        isRunning = false;

        if (statusResetTimer) {
            clearTimeout(statusResetTimer);
            statusResetTimer = null;
        }
        if (applyFrame !== null) {
            if (typeof window.cancelAnimationFrame === 'function') {
                window.cancelAnimationFrame(applyFrame);
            } else {
                clearTimeout(applyFrame);
            }
            applyFrame = null;
        }
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        if (boundClick) {
            document.removeEventListener('click', boundClick, true);
            boundClick = null;
        }
        if (boundKeydown) {
            document.removeEventListener('keydown', boundKeydown);
            boundKeydown = null;
        }
        if (boundScrollOrResize) {
            window.removeEventListener('resize', boundScrollOrResize);
            window.removeEventListener('scroll', boundScrollOrResize, true);
            boundScrollOrResize = null;
        }

        closePopover();
        document.getElementById(BUTTON_ID)?.remove();
        document.querySelectorAll(`.${DROPDOWN_ITEM_CLASS}, .${DROPDOWN_DIVIDER_CLASS}`).forEach(el => el.remove());
    }

    window.buyReflightAllFeature = {
        initialize: init,
        init,
        apply,
        destroy,
        runReflightAll,
        getPendingCells
    };
})();
