import '../features/abw-po-verdict.js';
import { runFinanceBridgeJob } from './abw-finance-orders.js';
import { campaignContext, queryPurchaseOrdersInTab } from './abw-po-session.js';
import { PRISMA_ORIGIN } from './prisma-url.js';

export const ABW_PO_ALARM = 'abw-automatic-po-check';
const HOST = 'net.insidemedia.abw.po_check';
let polling = false;
let pollAgain = false;
let watchPort = null;
let watchRpcEnabled = false;
let rpcPort = null;
let rpcIdleTimer;
let rpcInFlight = Promise.resolve();
let rpcPendingResolve = null;
let rpcPendingReject = null;
let retryWatchAfter = 0;
let reconnectTimer;
let prismaReadyRevision = 0;
const activeJobs = new Set();
const pausedJobs = new Map();

function closeRpcPort() {
    clearTimeout(rpcIdleTimer);
    rpcIdleTimer = undefined;
    const port = rpcPort;
    rpcPort = null;
    if (rpcPendingReject) {
        const reject = rpcPendingReject;
        rpcPendingResolve = null;
        rpcPendingReject = null;
        reject(new Error('Native RPC port closed'));
    }
    port?.disconnect?.();
}

function getRpcPort() {
    if (rpcPort) return rpcPort;
    const port = chrome.runtime.connectNative(HOST);
    rpcPort = port;
    port.onMessage.addListener(reply => {
        if (rpcPort !== port) return;
        const resolve = rpcPendingResolve;
        rpcPendingResolve = null;
        rpcPendingReject = null;
        resolve?.(reply);
    });
    port.onDisconnect.addListener(() => {
        void chrome.runtime?.lastError;
        if (rpcPort !== port) return;
        rpcPort = null;
        clearTimeout(rpcIdleTimer);
        rpcIdleTimer = undefined;
        if (rpcPendingReject) {
            const reject = rpcPendingReject;
            rpcPendingResolve = null;
            rpcPendingReject = null;
            reject(new Error('Native RPC port disconnected'));
        }
    });
    return port;
}

function sendNativeRpc(payload) {
    if (!watchRpcEnabled || !chrome.runtime?.connectNative) {
        return chrome.runtime.sendNativeMessage(HOST, payload);
    }
    const run = async () => {
        clearTimeout(rpcIdleTimer);
        try {
            const port = getRpcPort();
            return await new Promise((resolve, reject) => {
                rpcPendingResolve = resolve;
                rpcPendingReject = reject;
                port.postMessage(payload);
            });
        } catch (err) {
            if (chrome.runtime?.sendNativeMessage) {
                return chrome.runtime.sendNativeMessage(HOST, payload);
            }
            throw err;
        } finally {
            clearTimeout(rpcIdleTimer);
            if (rpcPort) {
                rpcIdleTimer = setTimeout(closeRpcPort, 15000);
            }
        }
    };
    const next = rpcInFlight.then(run, run);
    rpcInFlight = next.then(() => {}, () => {});
    return next;
}

function parseBooking(raw) {
    const booking = Object.fromEntries(['media', 'client', 'product', 'po', 'start', 'end', 'total', 'plan']
        .map(key => [key, typeof raw?.[key] === 'string' ? raw[key].trim() : '']));
    booking.media = !booking.media || /^digital$/i.test(booking.media) ? 'D' : booking.media.toUpperCase();
    for (const key of ['client', 'product']) booking[key] = booking[key].toUpperCase();
    for (const key of ['start', 'end']) {
        booking[key] = booking[key].replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
    }
    for (const key of ['total', 'plan']) {
        const amount = booking[key].replace(/[£\s]/g, '');
        booking[key] = /^\d+,\d{1,2}$/.test(amount) ? amount.replace(',', '.') :
            /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount) ? amount.replace(/,/g, '') : '';
    }
    if (![booking.media, booking.client].every(code => /^[A-Z0-9]{1,20}$/.test(code)) ||
        (booking.product && !/^[A-Z0-9]{1,20}$/.test(booking.product)) ||
        !booking.po || booking.po.length > 100 || !booking.total || !booking.plan ||
        ![booking.start, booking.end].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))) ||
        booking.start > booking.end) return null;
    return booking;
}

export async function checkAutomaticPo(raw, context, fetchRows = fetch, readFromTab) {
    const booking = parseBooking(raw);
    if (!booking) return 'unavailable';
    if (!context) return 'signin';
    async function query(product) {
        const body = globalThis.abwPoVerdict.lookupBody({ ...booking, product });
        try {
            const response = await fetchRows(PRISMA_ORIGIN + '/campaign-service/secure/purchaseOrder/list', {
                method: 'PUT', credentials: 'include', redirect: 'manual', signal: AbortSignal.timeout(readFromTab ? 3000 : 8000),
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', 'x-mo-context': context },
                body,
            });
            if (response.type === 'opaqueredirect' || [401, 403].includes(response.status)) {
                return await readFromTab?.(body) ?? 'signin';
            }
            if (response.ok) {
                const rows = await response.json();
                if (Array.isArray(rows)) return rows;
            }
        } catch {
            // The signed-in Prisma tab can still make the request if the worker cannot.
        }
        return await readFromTab?.(body) ?? 'unavailable';
    }
    try {
        const rows = await query(booking.product);
        if (!Array.isArray(rows)) return rows;
        const verdict = globalThis.abwPoVerdict.compare(rows, booking);
        if (!booking.product || verdict.productEligible) return verdict.status;
        const broaderRows = await query('').catch(() => null);
        return Array.isArray(broaderRows)
            ? globalThis.abwPoVerdict.compare([...rows, ...broaderRows], booking).status
            : verdict.status;
    } catch {
        return 'unavailable';
    }
}

function dispatchJob(job, tasks, work) {
    if (activeJobs.has(job.id)) return;
    activeJobs.add(job.id);
    tasks.push(work().finally(() => activeJobs.delete(job.id)).then(retry => {
        if (retry) void pollAutomaticPoChecks();
    }));
}

async function runPoJob(job, tab, context, canReportProgress) {
    const message = (action, status) =>
        sendNativeRpc({ action, id: job.id, status });
    const readyRevision = prismaReadyRevision;
    if (canReportProgress) {
        if (!parseBooking(job.booking)) {
            await message('complete', 'unavailable');
            return;
        }
        // Keep the existing job parked while the user opens Prisma or refreshes sign-in.
        if (pausedJobs.has(job.id) && pausedJobs.get(job.id) === context) return;
        await message('progress', context ? 'checking' : 'needs_prisma');
        if (!context) {
            if (readyRevision !== prismaReadyRevision) return true;
            pausedJobs.set(job.id, context);
            return;
        }
    }
    const status = await checkAutomaticPo(job.booking, context, fetch, chrome.scripting && !tab?.discarded
        ? body => queryPurchaseOrdersInTab(tab, body, chrome.scripting)
        : undefined);
    if (canReportProgress && status === 'signin') {
        await message('progress', status);
        if (readyRevision === prismaReadyRevision) {
            pausedJobs.set(job.id, context);
        } else {
            // Navigation finished while this lookup was still using the previous session.
            return true;
        }
    } else {
        await message('complete', status);
        pausedJobs.delete(job.id);
    }
}

async function processPollResponse(pollResponse) {
    const tasks = [];
    const jobs = Array.isArray(pollResponse?.jobs) ? pollResponse.jobs : [];
    const financeJobs = Array.isArray(pollResponse?.financeJobs) ? pollResponse.financeJobs : [];
    const currentIds = new Set(jobs.map(job => job.id));
    for (const id of pausedJobs.keys()) {
        if (!currentIds.has(id)) pausedJobs.delete(id);
    }
    if (jobs.length || financeJobs.length) {
        const tabs = (await chrome.tabs.query({})).filter(tab => !tab.incognito);
        tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
        const tab = tabs.find(candidate => campaignContext(candidate));
        const context = campaignContext(tab);
        for (const job of jobs.slice(0, 8)) {
            dispatchJob(job, tasks, () => runPoJob(job, tab, context, pollResponse.poProgress === true));
        }
        for (const job of financeJobs.slice(0, 4)) {
            dispatchJob(job, tasks, async () => {
                const stored = chrome.storage?.sync?.get
                    ? await chrome.storage.sync.get({ abwFinanceSyncEnabled: false })
                    : { abwFinanceSyncEnabled: true };
                const result = stored?.abwFinanceSyncEnabled === true
                    ? await runFinanceBridgeJob(job, tabs, context, chrome.scripting)
                    : { ok: false, error: 'Enable "ABW Finance Sync (Beta)" in Ops Toolshed Settings -> Advanced first.' };
                await sendNativeRpc({ action: 'complete_finance', id: job.id, result });
            });
        }
    }
    await Promise.allSettled(tasks);
}

export async function pollAutomaticPoChecks() {
    if (!chrome.runtime?.sendNativeMessage && !chrome.runtime?.connectNative) return;
    if (polling) {
        pollAgain = true;
        return;
    }
    polling = true;
    let pollResponse = null;
    try {
        pollResponse = await sendNativeRpc({ action: 'poll', poProgress: true });
    } catch (err) {
        // The ABW helper is optional and may not have been paired on this machine.
        console.warn('[ABW Bridge] poll error:', err?.message || err);
    } finally {
        polling = false;
        if (pollAgain) {
            pollAgain = false;
            void pollAutomaticPoChecks();
        }
    }
    if (pollResponse) await processPollResponse(pollResponse);
}

function startNativeWatch() {
    if (watchPort || !chrome.runtime.connectNative || Date.now() < retryWatchAfter) return;
    try {
        const port = chrome.runtime.connectNative(HOST);
        watchPort = port;
        let acknowledged = false;
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (watchPort !== port) return;
            watchPort = null;
            if (acknowledged) reconnectTimer = setTimeout(startNativeWatch, 1000);
        });
        port.onMessage.addListener(reply => {
            if (watchPort !== port) return;
            if (reply?.watch !== true) {
                // Older installed versions still work through the alarm.
                retryWatchAfter = Date.now() + 120000;
                stopAutomaticPoWatch();
                return;
            }
            acknowledged = true;
            if (reply.rpc === true) watchRpcEnabled = true;
            if (reply.changed) {
                if (Array.isArray(reply.jobs)) {
                    void processPollResponse(reply);
                } else {
                    void pollAutomaticPoChecks();
                }
            }
            port.postMessage({ action: 'watch', includeJobs: true, poProgress: true });
        });
        port.postMessage({ action: 'watch', includeJobs: true, poProgress: true });
    } catch {
        stopAutomaticPoWatch();
    }
}

export function stopAutomaticPoWatch() {
    clearTimeout(reconnectTimer);
    watchRpcEnabled = false;
    const port = watchPort;
    watchPort = null;
    port?.disconnect();
    closeRpcPort();
}

export function retryPoWhenPrismaReady(tab, completedNavigation = false) {
    if (tab?.incognito || tab?.discarded) return;
    const context = campaignContext(tab);
    if (!context || (!completedNavigation && !pausedJobs.size)) return;
    prismaReadyRevision++;
    if (completedNavigation) {
        for (const [id, previousContext] of pausedJobs) {
            if (previousContext === context) pausedJobs.delete(id);
        }
    }
    void pollAutomaticPoChecks();
}

export async function startAutomaticPoPolling() {
    if (!chrome.alarms?.get) return;
    if (!await chrome.alarms.get(ABW_PO_ALARM)) await chrome.alarms.create(ABW_PO_ALARM, { periodInMinutes: 0.5 });
    startNativeWatch();
    await pollAutomaticPoChecks();
}
