import { PRISMA_ORIGIN } from './prisma-url.js';

function scrapePrismaOrdersFromDom() {
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const parseMoney = text => {
        const cleaned = String(text || '').replace(/[^0-9.-]/g, '');
        const n = Number.parseFloat(cleaned);
        return Number.isFinite(n) ? n : 0;
    };
    const parseCurrency = text => {
        const raw = String(text || '');
        if (raw.includes('€')) return 'EUR';
        if (raw.includes('$')) return 'USD';
        return 'GBP';
    };

    const headerCells = Array.from(
        document.querySelectorAll('[role="columnheader"], .ag-header-cell-text, thead th')
    ).map(el => clean(el.textContent).toLowerCase());

    const rowEls = Array.from(
        document.querySelectorAll('.ag-center-cols-container [role="row"], [role="rowgroup"] [role="row"], tbody tr')
    );

    const orders = [];
    const seen = new Set();

    for (const row of rowEls) {
        const cells = Array.from(row.querySelectorAll('[role="gridcell"], td'));
        if (cells.length < 5) continue;

        const texts = cells.map(c => clean(c.textContent));
        const orderVerIdx = texts.findIndex(t => /^O-[A-Z0-9]+-R\d+$/i.test(t));
        if (orderVerIdx < 0) continue;

        const orderVer = texts[orderVerIdx].toUpperCase();
        if (seen.has(orderVer)) continue;
        seen.add(orderVer);

        const colVal = (matcher, fallbackIdx) => {
            const idx = headerCells.findIndex(h => matcher.test(h));
            if (idx >= 0 && texts[idx] !== undefined) return texts[idx];
            return fallbackIdx >= 0 && texts[fallbackIdx] !== undefined ? texts[fallbackIdx] : '';
        };

        const rawStatus = colVal(/order status|status/, orderVerIdx + 1);
        const statusLines = rawStatus.split(/\s+(?=Due in|Overdue)/i);
        const status = clean(statusLines[0] || rawStatus).toUpperCase();
        const dueLabel = clean(statusLines.slice(1).join(' '));
        const totalStr = colVal(/order total|total/, orderVerIdx + 10);
        const linkEl = row.querySelector('a[href]');

        orders.push({
            orderVer,
            status,
            dueLabel,
            media: colVal(/^media$/, orderVerIdx + 3),
            orderType: colVal(/^type$/, orderVerIdx + 4),
            seller: colVal(/seller|supplier/, orderVerIdx + 5),
            mediaId: colVal(/media id/, orderVerIdx + 6),
            clientId: colVal(/client id/, orderVerIdx + 7),
            productId: colVal(/product id/, orderVerIdx + 8),
            estimateId: colVal(/estimate id/, orderVerIdx + 9),
            orderTotal: parseMoney(totalStr),
            currency: parseCurrency(totalStr),
            campaign: colVal(/^campaign$/, orderVerIdx + 11),
            campaignId: colVal(/campaign id/, orderVerIdx + 12),
            dates: colVal(/^dates$/, orderVerIdx + 13),
            buyer: colVal(/buyer|owner|created/, -1),
            agency: clean(document.querySelector('[data-testid="agency-selector"], .agency-code')?.textContent || ''),
            orderUrl: linkEl ? linkEl.href : location.href,
        });
    }

    return { orders, url: location.href };
}

function triggerPrismaOrderActionInDom(orderVer, action) {
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const rowEls = Array.from(
        document.querySelectorAll('.ag-center-cols-container [role="row"], [role="rowgroup"] [role="row"], tbody tr')
    );
    const targetRow = rowEls.find(row =>
        Array.from(row.querySelectorAll('[role="gridcell"], td')).some(
            c => clean(c.textContent).toUpperCase() === String(orderVer || '').toUpperCase()
        )
    );
    if (!targetRow) {
        return { ok: false, status: 'not_found', message: `Order ${orderVer} is not visible on the active Prisma Orders tab.` };
    }

    const checkbox = targetRow.querySelector('input[type="checkbox"], .ag-selection-checkbox');
    if (checkbox) {
        checkbox.click();
    } else {
        targetRow.click();
    }

    const buttonLabel = action === 'agency_accept' ? 'agency accept' : 'request revision';
    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
    const actionBtn = buttons.find(btn => clean(btn.textContent).toLowerCase().includes(buttonLabel));
    if (!actionBtn) {
        return { ok: false, status: 'button_missing', message: `Could not find '${buttonLabel}' button on Prisma Orders toolbar.` };
    }
    if (actionBtn.disabled || actionBtn.getAttribute('aria-disabled') === 'true') {
        return { ok: false, status: 'disabled', message: `'${buttonLabel}' is disabled for ${orderVer} in its current status.` };
    }

    actionBtn.click();
    return { ok: true, status: 'triggered', message: `Triggered '${buttonLabel}' for ${orderVer} in Prisma.` };
}

function findPrismaTabs(tabs) {
    return tabs
        .filter(tab => !tab.incognito && typeof tab.url === 'string' && tab.url.startsWith(PRISMA_ORIGIN))
        .sort((a, b) => {
            const aOrders = /orders|orderSummary|showOrders=true/i.test(a.url) ? 1 : 0;
            const bOrders = /orders|orderSummary|showOrders=true/i.test(b.url) ? 1 : 0;
            if (aOrders !== bOrders) return bOrders - aOrders;
            return (b.lastAccessed || 0) - (a.lastAccessed || 0);
        });
}

export async function runFinanceBridgeJob(job, tabs, context, scripting = chrome.scripting) {
    const prismaTabs = findPrismaTabs(tabs);
    if (!prismaTabs.length) {
        return { ok: false, error: 'Open and sign in to Prisma (Orders tab) in Chrome, then retry.' };
    }

    if (job.kind === 'prisma_orders_sync') {
        if (!scripting?.executeScript) {
            return { ok: false, error: 'Chrome scripting API unavailable in Ops Toolshed.' };
        }
        for (const tab of prismaTabs.slice(0, 3)) {
            try {
                const [res] = await scripting.executeScript({
                    target: { tabId: tab.id },
                    func: scrapePrismaOrdersFromDom,
                });
                if (Array.isArray(res?.result?.orders) && res.result.orders.length > 0) {
                    return { ok: true, orders: res.result.orders, context: context || null };
                }
            } catch {
                // Try next Prisma tab
            }
        }
        return {
            ok: false,
            error: 'Signed into Prisma, but no Orders rows were found. Open the Prisma Campaigns -> Orders tab in Chrome and click Sync Prisma.',
        };
    }

    if (job.kind === 'prisma_order_action') {
        const orderVer = job.payload?.orderVer;
        const action = job.payload?.action;
        if (!orderVer || !['agency_accept', 'request_revision'].includes(action)) {
            return { ok: false, status: 'invalid', message: 'Invalid Prisma order action request.' };
        }
        if (!scripting?.executeScript) {
            return { ok: false, status: 'unavailable', message: 'Chrome scripting API unavailable.' };
        }
        for (const tab of prismaTabs.slice(0, 3)) {
            try {
                const [res] = await scripting.executeScript({
                    target: { tabId: tab.id },
                    func: triggerPrismaOrderActionInDom,
                    args: [orderVer, action],
                });
                if (res?.result) return res.result;
            } catch {
                // Try next tab
            }
        }
        return {
            ok: false,
            status: 'not_found',
            message: `Could not locate ${orderVer} in an open Prisma Orders tab.`,
        };
    }

    return { ok: false, error: `Unsupported finance job kind: ${job.kind}` };
}
