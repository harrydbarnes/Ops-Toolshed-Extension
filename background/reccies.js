import '../reccie-core.js';
import { testReccieGoogleConnection } from './reccie-connection-probe.js';
import {autoMarkVerified,assigned,assignmentPrefs,verifiedCoverAccount,RECCIE_ALARM,clearAutoReceipt,appendReccieActivity} from './reccie-automation.js';
import { dispatchTrackerWrite, getSharedChecks, putSharedChecks } from './reccie-writes.js';
import { buildReccieQuery } from './reccie-query.js';
import { isFeatureModeActive } from './feature-mode.js';

const core = globalThis.reccieCore;
const RECCIE_SHEET_SYNC_ALARM = 'ops-reccie-sheet-sync';
const RECCIE_PREWARM_ALARM = 'ops-reccie-prewarm';
const SHARED_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
let checking = false;
let writes = Promise.resolve();
function queueWrite(work) {
    const pending = writes.then(work);
    writes = pending.catch(() => {});
    return pending;
}
const ownPage = sender => sender?.id === chrome.runtime.id &&
    ['reccies.html', 'popup.html'].some(path => sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL(path));
function assertActive() {
    if (!isFeatureModeActive()) throw new Error('Enable Prisma features to use Reccies.');
}
async function assertPrismaProfile() {
    assertActive();
    const settings = await chrome.storage.sync.get({ allFeaturesDisabled: false, onboardingAudience: 'prisma' });
    if (settings.allFeaturesDisabled || settings.onboardingAudience === 'non-prisma') throw new Error('Choose the Prisma profile and enable features to check Reccies.');
}
const elapsedMs = started => Math.round(performance.now() - started);
function captureResponseMetrics(response, timing) {
    timing.httpStatus = response.status ?? null;
    const length = response.headers?.get?.('content-length');
    if (length && /^\d+$/.test(length)) timing.contentLengthBytes = Number(length);
    for (const [header, field] of [['x-request-id','requestId'], ['x-correlation-id','correlationId']]) {
        const value = response.headers?.get?.(header);
        if (value && /^[A-Za-z0-9._:-]{1,128}$/.test(value)) timing[field] = value;
    }
}
function captureBrowserTiming(url, started, timing) {
    const entries = performance.getEntriesByName?.(url, 'resource') || [];
    const matches = entries.filter(entry => entry.initiatorType === 'fetch' && entry.startTime >= started);
    const [entry] = matches;
    if (matches.length !== 1 || !(entry.requestStart > 0)) return;
    const durations = {};
    for (const [key, start, end] of [
        ['beforeRequestMs',entry.fetchStart,entry.requestStart],
        ['dnsMs',entry.domainLookupStart,entry.domainLookupEnd],
        ['connectMs',entry.connectStart,entry.connectEnd],
        ['requestToResponseMs',entry.requestStart,entry.responseStart],
        ['transferMs',entry.responseStart,entry.responseEnd]
    ]) {
        if (start > 0 && end >= start) durations[key] = Math.round(end - start);
    }
    if (entry.nextHopProtocol) durations.protocol = entry.nextHopProtocol;
    const serverTiming = (entry.serverTiming || []).slice(0,10).filter(metric => /^[A-Za-z0-9_.-]{1,64}$/.test(metric.name) && Number.isFinite(metric.duration));
    if (serverTiming.length) durations.serverTiming = serverTiming.map(({name,duration}) => ({name,durationMs:duration}));
    if (entry.encodedBodySize > 0) durations.encodedBodyBytes = entry.encodedBodySize;
    if (entry.decodedBodySize > 0) durations.decodedBodyBytes = entry.decodedBodySize;
    timing.browserTiming = durations;
}
async function prisma(path, body, requests, attempt, deadline, method, activity) {
    const profileStarted = performance.now();
    await assertPrismaProfile();
    const started = performance.now();
    const timeoutMs = Math.min(method.requestTimeoutMs, Math.ceil(deadline - started));
    if (timeoutMs <= 0) throw new Error('Verification time limit reached. Verify these rows again.');
    const timing = { phase: body ? 'grid' : 'lookup', attempt, startedMs: Math.round(started - (deadline - method.runBudgetMs)),
        timeoutMs, profileCheckMs: elapsedMs(profileStarted), httpStatus: null, headersMs: null, totalMs: 0, ok: false };
    const payload = body ? JSON.stringify(body) : undefined;
    if (payload) {
        timing.requestBytes = new TextEncoder().encode(payload).length;
        timing.requestFields = body.fields.length;
    }
    activity.active++;
    if (body) activity.grids++;
    timing.activeRequestsAtStart = activity.active;
    timing.activeGridsAtStart = activity.grids;
    requests.push(timing);
    const url = `https://go.mediaocean.com/campaign-service/secure/campaign/${path}`;
    const fetchStarted = performance.now();
    try {
        const response = await fetch(url, {
            method: body ? 'PUT' : 'GET', credentials: 'include', redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            ...(body ? { body: payload } : {})
        });
        timing.headersMs = Math.round(performance.now() - started);
        captureResponseMetrics(response, timing);
        if (!response.ok) {
            const error = new Error(`Prisma HTTP ${response.status}. Check your signed-in session and campaign access.`);
            error.httpStatus = response.status;
            error.retryable = [500, 502, 503, 504].includes(response.status);
            throw error;
        }
        assertActive();
        const data = await response.json();
        timing.ok = true;
        return data;
    } catch (error) {
        timing.errorName = error.name;
        timing.timedOut = ['TimeoutError', 'AbortError'].includes(error.name);
        if (timing.timedOut) timing.timeoutPhase = timing.headersMs === null ? 'awaiting-headers' : 'reading-body';
        const fullGridHeaderTimeout = Boolean(body && timing.timedOut && timing.timeoutPhase === 'awaiting-headers' && timeoutMs >= method.requestTimeoutMs);
        const failure = timing.timedOut
            ? new Error(fullGridHeaderTimeout
                ? `Prisma request timed out after ${(timeoutMs / 1000).toFixed(1)} seconds awaiting response headers. Retry this campaign to check again.`
                : `Prisma request timed out after ${(timeoutMs / 1000).toFixed(1)} seconds. Verify these rows again if the retry also fails.`)
            : error;
        if (timing.timedOut) failure.name = error.name;
        if (fullGridHeaderTimeout) failure.fullGridHeaderTimeout = true;
        if (timing.timedOut || error instanceof TypeError) failure.retryable = true;
        throw failure;
    } finally {
        timing.totalMs = elapsedMs(started);
        if (timing.headersMs !== null) timing.afterHeadersMs = timing.totalMs - timing.headersMs;
        captureBrowserTiming(url, fetchStarted, timing);
        activity.active--;
        if (body) activity.grids--;
    }
}
function getRecciesPanelTarget(request, sender) {
    if (!isFeatureModeActive()) {
        const error = new Error('Enable Ops Toolshed features to open Reccies.');
        error.code = 'FEATURES_DISABLED';
        throw error;
    }
    let prismaSender = false;
    if (URL.canParse(sender?.url)) {
        const url = new URL(sender?.url);
        prismaSender = sender.id === chrome.runtime.id && sender.tab?.id &&
            (sender.frameId == null || sender.frameId === 0) && url.origin === 'https://go.mediaocean.com' && url.pathname.startsWith('/campaign-management/');
    }
    if (!ownPage(sender) && !prismaSender) throw new Error('Open Reccies from Ops Toolshed or Prisma.');
    const windowId = sender.tab?.windowId ?? request.windowId;
    if (!Number.isInteger(windowId)) throw new Error('Could not identify the active Chrome window.');
    const tabId = sender.tab?.id ?? request.tabId;
    return { windowId, tabId };
}

export async function prepareReccies(request, sender, sendResponse) {
    try {
        getRecciesPanelTarget(request, sender);
        // Enable the existing global panel without changing its current path or
        // opening it. Preparation must not replace an open Help Guides panel.
        await chrome.sidePanel.setOptions({ enabled: true });
        if (!isFeatureModeActive()) {
            await chrome.sidePanel.setOptions({ enabled: false });
            throw Object.assign(new Error('Enable Ops Toolshed features to open Reccies.'), { code: 'FEATURES_DISABLED' });
        }
        sendResponse({ status: 'success' });
    } catch (error) { sendResponse({ status: 'error', message: error.message, ...(error.code ? { code: error.code } : {}) }); }
}

export async function openReccies(request, sender, sendResponse) {
    try {
        const { windowId, tabId } = getRecciesPanelTarget(request, sender);
        // Preserve the original click gesture, as with the Help Guides launcher.
        const opening = chrome.sidePanel.open({ windowId });
        const options = [chrome.sidePanel.setOptions({ path: 'reccies.html', enabled: true })];
        // Replace a Help Guides tab override too; keep the global panel available
        // when a placement opens in a different tab in this window.
        if (Number.isInteger(tabId)) options.push(chrome.sidePanel.setOptions({ tabId, path: 'reccies.html', enabled: true }));
        await Promise.all([opening, ...options]);
        sendResponse({ status: 'success' });
    } catch (error) { sendResponse({ status: 'error', message: error.message, ...(error.code ? { code: error.code } : {}) }); }
}
function hashCsv(text) {
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 0x01000193);
        h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
    }
    return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}
export async function ensureBackgroundSyncAlarms(settings = null, tracker = null) {
    try {
        if (!isFeatureModeActive() || !chrome.alarms?.create) return;
        const data = settings && tracker ? null : await chrome.storage.local.get(['reccieAutomation', 'reccieTracker']);
        const automation = settings || data?.reccieAutomation;
        const report = tracker || data?.reccieTracker;
        if (report?.source?.type === 'google' && automation?.backgroundSync !== false) {
            await chrome.alarms.create(RECCIE_SHEET_SYNC_ALARM, { periodInMinutes: 4 });
            await chrome.alarms.create(RECCIE_PREWARM_ALARM, { periodInMinutes: 12 });
        } else if (chrome.alarms?.clear) {
            await chrome.alarms.clear(RECCIE_SHEET_SYNC_ALARM);
            await chrome.alarms.clear(RECCIE_PREWARM_ALARM);
        }
    } catch (_) {}
}
async function storeTracker(request, rows, source, checks = {}, expectedRevision, timing, csvHash) {
    const key = core.trackerKey(request.mode, request.month);
    const tracker = {rows,month:request.month,mode:request.mode || 'main',source,checks,importedAt:new Date().toISOString(),revision:crypto.randomUUID(),...(csvHash ? {csvHash} : {}),...(timing ? {lastCheckTiming:timing} : {})};
    assertActive();
    await queueWrite(async()=>{
        const previous=(await chrome.storage.local.get(key))[key];
        if (expectedRevision !== undefined && (previous?.revision || '') !== expectedRevision) throw new Error('The saved report changed while loading. Your newer report was kept. Use Refresh tracker to read the sheet again.');
        const values = {[key]:tracker};
        if (!request.mode || request.mode === 'main') {
            if (previous?.month) values[`${key}:${previous.month}`]=previous;
            values[`${key}:${request.month}`]=tracker;
        }
        await chrome.storage.local.set(values);
    });
    if (source?.type === 'google') await ensureBackgroundSyncAlarms(null, tracker);
    return tracker;
}
async function importTracker(request, text, source, timing) {
    const csvHash = typeof text === 'string' ? hashCsv(text) : '';
    if (request.skipIfUnchanged === true && csvHash) {
        const key = core.trackerKey(request.mode, request.month);
        const previous = (await chrome.storage.local.get(key))[key];
        if (previous && previous.month === request.month && previous.csvHash === csvHash && (!source?.url || previous.source?.url === source.url)) {
            if (timing) timing.unchanged = true;
            return previous;
        }
    }
    const parseStarted = performance.now();
    let rows,report;
    if (request.mode === 'early') {
        report=core.earlyRows(text,request.month);
        if(!report.rows.length)return discoverTracker(request,report.reason,source);
        rows=report.rows;source={...source,tab:'Early Reccie report',excludedRows:report.excludedRows,ambiguousRows:report.ambiguousRows};
    }else rows=core.importCsv(text,request.month);
    if (timing) {
        timing.parseMs = elapsedMs(parseStarted);
        timing.rows = rows.length;
    }
    const mergeStarted = performance.now();
    const checks={};
    if(request.preserveChecks===true){
        const key=core.trackerKey(request.mode,request.month),previous=(await chrome.storage.local.get(key))[key];
        const identity=row=>JSON.stringify([row.dNumber,row.campaignId,row.month]),priorRows=new Map(),counts=new Map();
        for(const row of previous?.rows||[]){const id=identity(row);priorRows.set(id,priorRows.has(id)?null:row);}
        for(const row of rows){const id=identity(row);counts.set(id,(counts.get(id)||0)+1);}
        for(const row of rows){
            const id=identity(row),prior=priorRows.get(id);
            if(!row.issue&&counts.get(id)===1&&prior&&previous.checks?.[prior.sourceRow])checks[row.sourceRow]=previous.checks[prior.sourceRow];
        }
    }
    if (timing) {
        timing.preserveChecksMs = elapsedMs(mergeStarted);
        timing.checksPreserved = Object.keys(checks).length;
    }
    const storeStarted = performance.now();
    try { return await storeTracker(request,rows,source,checks,request.expectedRevision,undefined,csvHash); }
    finally { if (timing) timing.storageMs = elapsedMs(storeStarted); }
}
async function runGroups(groups, method, options, started = performance.now()) {
        const storedCache = await chrome.storage.local.get('reccieCampaignIdCache').catch(() => ({}));
        const idCache = { ...(storedCache.reccieCampaignIdCache || {}) };
        let cacheDirty = false;
        const queueStarted = performance.now();
        const timing = { method, rows: options.rows, campaigns: groups.size, concurrency: method.concurrency,
            runBudgetMs: method.runBudgetMs, skippedRows: options.skippedRows || 0, cacheHits: 0, retries: 0, campaignsDetail: [] };
        const deadline = started + method.runBudgetMs;
        const activity = {active: 0, grids: 0};
        const queue = [...groups.values()].map(group => ({ group, attempt: 1, campaign: null, fromCache: false }));
        const worker = async () => {
            while (queue.length) {
                const task = queue.shift(), {group} = task, first = group[0];
                if (!task.timing) {
                    task.timing = { campaign: first.campaignId, month: first.month, rows: options.discovery ? 0 : group.length,
                        queueMs: Math.round(performance.now() - started), requests: [], outcome: 'error', attempts: 0, totalMs: 0 };
                    timing.campaignsDetail.push(task.timing);
                }
                const campaignTiming = task.timing;
                // Failed requests go behind untouched campaigns; avoid an immediate retry on small runs too.
                if (task.readyAt) await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(task.readyAt, deadline) - performance.now())));
                const campaignStarted = performance.now();
                try {
                    if (campaignStarted >= deadline) throw new Error('Verification time limit reached. Verify these rows again.');
                    campaignTiming.attempts++;
                    if (task.attempt > 1) {
                        timing.retries++;
                        campaignTiming.retryQueueMs = Math.round(campaignStarted - started);
                    }
                    if (!task.campaign && /^\d+$/.test(String(idCache[first.campaignId] || ''))) {
                        task.campaign = { id: String(idCache[first.campaignId]), publicId: first.campaignId };
                        task.fromCache = true;
                    }
                    if (task.campaign) timing.cacheHits++;
                    const campaign = task.campaign || await prisma(`publicforui/${first.campaignId}`, undefined, campaignTiming.requests, task.attempt, deadline, method, activity);
                    if (campaign.publicId !== first.campaignId || !/^\d+$/.test(String(campaign.id))) throw new Error('Prisma returned a different campaign.');
                    if (!task.fromCache && idCache[first.campaignId] !== String(campaign.id)) {
                        idCache[first.campaignId] = String(campaign.id);
                        cacheDirty = true;
                    }
                    task.campaign = campaign;
                    const data = await prisma(`${campaign.id}/queryservice/mediaplan/hybrid/actualize`, buildReccieQuery(first.month), campaignTiming.requests, task.attempt, deadline, method, activity);
                    const matchingStarted = performance.now();
                    const records = core.extractResults(data);
                    campaignTiming.returnedRecords = records.length;
                    if (typeof data.total === 'number') campaignTiming.reportedTotal = data.total;
                    const checkedAt = new Date().toISOString();
                    const count = options.onRecords(group, records, checkedAt);
                    campaignTiming.extractAndMatchMs = elapsedMs(matchingStarted);
                    if (Number.isInteger(count)) campaignTiming.rows = count;
                    campaignTiming.outcome = 'success';
                    delete campaignTiming.errorName;
                    delete campaignTiming.message;
                } catch (error) {
                    if (task.fromCache && (error.httpStatus === 404 || error.httpStatus === 403)) {
                        delete idCache[first.campaignId];
                        cacheDirty = true;
                        task.campaign = null;
                        task.fromCache = false;
                        error.retryable = true;
                    }
                    campaignTiming.errorName = error.name;
                    campaignTiming.message = error.message;
                    const canRetry = error.retryable && !(options.skipFullGridHeaderTimeoutRetry && error.fullGridHeaderTimeout);
                    if (task.attempt <= method.retryLimit && canRetry && performance.now() + 1000 < deadline) {
                        task.attempt++;
                        task.readyAt = performance.now() + 1000;
                        queue.push(task);
                        continue;
                    }
                    campaignTiming.retryDisposition = error.fullGridHeaderTimeout && options.skipFullGridHeaderTimeoutRetry
                        ? 'full-grid-header-timeout' : !error.retryable ? 'non-retryable'
                            : task.attempt > method.retryLimit ? 'retry-limit' : 'time-budget';
                    const checkedAt = new Date().toISOString();
                    options.onError(group, error, checkedAt);
                } finally { campaignTiming.totalMs += Math.round(performance.now() - campaignStarted); }
            }
        };
        await Promise.all(Array.from({length: method.concurrency}, () => worker()));
        if (cacheDirty) {
            const entries = Object.entries(idCache).slice(-2000);
            await chrome.storage.local.set({ reccieCampaignIdCache: Object.fromEntries(entries) }).catch(() => {});
        }
    timing.prepareMs = Math.round(queueStarted - started);
    timing.queryWallMs = elapsedMs(queueStarted);
    return timing;
}
async function checkRows(request,cover=null) {
    if (checking) throw new Error('A Reccies check is already running.');
    checking = true;
    const started = performance.now();
    try {
        const method = core.verificationMethod(request.method);
        const placementIds=request.placementIds?new Set(request.placementIds):null;
        const key = core.trackerKey(request.mode, request.month);
        const stored = await chrome.storage.local.get([key, 'opsToolshed_bannerUsername']);
        const tracker = stored[key];
        const currentLocation = core.prismaLocationFromUsername(stored.opsToolshed_bannerUsername);
        if (!tracker || tracker.revision !== request.revision) throw new Error('The report changed. Reload Reccies and check again.');
        if (!Array.isArray(request.rowIds) || !request.rowIds.length || request.rowIds.length > method.maxRows) throw new Error(`Choose up to ${method.maxRows} rows per check.`);
        const ids = new Set(request.rowIds);
        const rows = tracker.rows.filter(row => ids.has(row.sourceRow));
        if (rows.length !== ids.size) throw new Error('Some selected rows are no longer in this report.');
        const groups = new Map(), results = {}, bookings = [], publishedEntries = [];
        let searchedPlacements = false;
        for (const row of rows) {
            if (row.issue) { results[row.sourceRow] = { state: 'review', message: row.issue }; continue; }
            const groupKey = `${row.campaignId}/${row.month}`;
            if (!groups.has(groupKey)) groups.set(groupKey, []);
            groups.get(groupKey).push(row);
        }
        const totalCampaigns = groups.size, preSkippedRows = Object.keys(results).length;
        if (totalCampaigns > method.maxCampaigns) throw new Error(`Check up to ${method.maxCampaigns} campaigns per batch.`);
        let deltaResults = {}, completedCampaigns = 0, lastFlushAt = performance.now();
        const flushProgress = (force = false) => {
            if (!Object.keys(deltaResults).length) return;
            if (!force && performance.now() - lastFlushAt < 350) return;
            const partialResults = deltaResults;
            deltaResults = {};
            lastFlushAt = performance.now();
            chrome.runtime?.sendMessage?.({ action: 'reccieVerifyProgress', revision: tracker.revision, completedCampaigns, totalCampaigns, partialResults })?.catch?.(() => {});
        };
        let sharedCacheHits = 0;
        if (request.useSharedCache === true && groups.size && !request.financial && !placementIds) {
            const cacheKeys = [...groups.values()].map(([first]) => ({ campaignId: first.campaignId, month: first.month }));
            const hits = await (getSharedChecks?.(cacheKeys) || Promise.resolve({}));
            for (const [groupKey, group] of [...groups.entries()]) {
                const hit = hits?.[`${group[0].campaignId}:${group[0].month}`];
                const hitAge = Date.now() - Date.parse(hit?.checkedAt || '');
                if (hit && Number.isFinite(hitAge) && hitAge >= 0 && hitAge < SHARED_CACHE_MAX_AGE_MS && Array.isArray(hit.records)) {
                    const cachedRecords = hit.records.map(r => ({ buySerialNumber: r.d, month: group[0].month, okToPay: r.ok, buyStatus: r.st }));
                    group.forEach(row => {
                        const evalResult = { ...core.evaluateRow(row, cachedRecords), checkedAt: hit.checkedAt, sharedCacheHit: true };
                        results[row.sourceRow] = evalResult;
                        deltaResults[row.sourceRow] = evalResult;
                    });
                    groups.delete(groupKey);
                    sharedCacheHits++;
                    completedCampaigns++;
                }
            }
            if (sharedCacheHits) flushProgress(true);
        }
        const timing = groups.size ? await runGroups(groups, method, {
            rows: rows.length, skippedRows: preSkippedRows,
            skipFullGridHeaderTimeoutRetry: true,
            onRecords: (group, records, checkedAt) => {
                if (placementIds) {
                    searchedPlacements = true;
                    bookings.push(...changedBookings(records, group[0].month, placementIds));
                }
                const compact = records.filter(r => r.month === group[0].month && /^D\d{5,15}$/.test(r.buySerialNumber || ''))
                    .slice(0, 500)
                    .map(r => ({ d: r.buySerialNumber, ok: r.okToPay == null ? '' : String(r.okToPay), st: String(r.buyStatus || '') }));
                publishedEntries.push({ campaignId: group[0].campaignId, month: group[0].month, checkedAt, records: compact });
                group.forEach(row => {
                    if (placementIds && !records.some(record => record.buySerialNumber === row.dNumber && record.month === row.month && placementIds.has(record.placementNumber))) return;
                    const evalResult = { ...core.evaluateRow(row, records), checkedAt };
                    results[row.sourceRow] = evalResult;
                    deltaResults[row.sourceRow] = evalResult;
                });
                completedCampaigns++;
                flushProgress(false);
            },
            onError: (group, error, checkedAt) => {
                group.forEach(row => {
                    const expectedLocation = core.agencyToPrismaLocation(row.agency);
                    if (error.httpStatus === 403 && currentLocation && expectedLocation && expectedLocation !== currentLocation) {
                        const evalResult = {
                            state: 'other_location',
                            expectedLocation,
                            currentLocation,
                            message: `Prisma HTTP 403. Check your signed-in session and campaign access. Check you're on the right location (${expectedLocation}; currently ${currentLocation}).`,
                            checkedAt
                        };
                        results[row.sourceRow] = evalResult;
                        deltaResults[row.sourceRow] = evalResult;
                        return;
                    }
                    const evalResult = { state: 'error', message: error.message, checkedAt };
                    results[row.sourceRow] = evalResult;
                    deltaResults[row.sourceRow] = evalResult;
                });
                completedCampaigns++;
                flushProgress(false);
            }
        }, started) : { method, rows: rows.length, campaigns: 0, concurrency: method.concurrency, runBudgetMs: method.runBudgetMs, skippedRows: preSkippedRows, cacheHits: 0, retries: 0, campaignsDetail: [], prepareMs: 0, queryWallMs: 0 };
        flushProgress(true);
        if (sharedCacheHits) {
            timing.sharedCacheHits = sharedCacheHits;
            timing.campaigns += sharedCacheHits;
        }
        timing.resultCounts = {};
        for (const {state} of Object.values(results)) timing.resultCounts[state] = (timing.resultCounts[state] || 0) + 1;
        assertActive();
        const storeStarted = performance.now();
        let writeStarted;
        const updated = await queueWrite(async () => {
            writeStarted = performance.now();
            const current = (await chrome.storage.local.get(key))[key];
            if (current?.revision !== tracker.revision) throw new Error('Report refreshed during the check. Results were discarded.');
            current.checks = { ...current.checks, ...results };
            delete current.lastAutoUpdate;
            timing.totalMs = Math.round(performance.now() - started);
            current.lastCheckTiming = timing;
            await chrome.storage.local.set({ [key]: current, ...(!request.mode || request.mode==='main' ? {[`${key}:${current.month}`]:current} : {}) });
            return current;
        });
        if (!request.skipSharedCachePublish && publishedEntries.length) {
            putSharedChecks?.(publishedEntries)?.catch?.(() => {});
        }
        if(request.readOnly===true)return updated;
        timing.storageQueueMs = Math.round(writeStarted - storeStarted);
        timing.storageMs = elapsedMs(writeStarted);
        const updatesStarted = performance.now();
        const marked = await autoMarkVerified(updated,{...request,rowIds:Object.keys(results).map(Number)},{queueWrite,assertActive,cover});
        const lastCheckTiming = {...timing, automaticUpdatesMs: elapsedMs(updatesStarted), totalMs: elapsedMs(started)};
        return {...marked, lastCheckTiming, ...(placementIds ? {financialSearch: {searched: searchedPlacements, bookings}} : {})};
    } finally { checking = false; }
}
async function discoverTracker(request, fallbackReason = '', sheetSource = {}) {
    if (!['early','automatic'].includes(request.mode)) throw new Error('Choose Early Recs or Automatic for visited campaigns.');
    if (request.month !== core.currentMonth()) throw new Error('Visited campaign discovery uses the current month.');
    if (checking) throw new Error('A Reccies check is already running.');
    checking=true;
    const started=performance.now(), startedAt=new Date().toISOString();
    try {
        const key=core.trackerKey(request.mode,request.month);
        const stored=await chrome.storage.local.get(['campaignHistoryEntries',key]);
        const previous=stored[key];
        const history = Array.isArray(stored.campaignHistoryEntries) ? stored.campaignHistoryEntries : [];
        const eligible = new Map();
        history.slice().sort((a,b)=>(b.lastVisitedAt||0)-(a.lastVisitedAt||0)).forEach(entry=>{
            const date=new Date(entry.lastVisitedAt);
            const parts=Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit'}).formatToParts(date) : [];
            const month=`${parts.find(part=>part.type==='year')?.value}-${parts.find(part=>part.type==='month')?.value}`;
            if (month===request.month && /^CP[A-Z0-9]{3,20}$/.test(entry.campaignId) && !eligible.has(entry.campaignId)) eligible.set(entry.campaignId,entry);
        });
        const method=core.verificationMethod(request.method), seeds=[...eligible.values()].slice(0,method.maxCampaigns);
        const groups=new Map(seeds.map((entry,index)=>[entry.campaignId,[{...entry,sourceRow:index+1,month:request.month}]]));
        const rows=[],checks={},issues=[];
        const addRow=(row,result)=>{row.sourceRow=rows.length+2;rows.push(row);checks[row.sourceRow]=result;};
        const timing=await runGroups(groups,method,{rows:0,discovery:true,onRecords:(group,records,checkedAt)=>{
            const first=group[0],unique=[...new Set(records.filter(record=>record.month===request.month && /^D\d{5,15}$/.test(record.buySerialNumber)).map(record=>record.buySerialNumber))];
            if (rows.length+unique.length>10000) throw new Error('Discovery exceeded 10,000 placements.');
            unique.forEach(dNumber=>{
                const record=records.find(record=>record.buySerialNumber===dNumber && record.month===request.month);
                const row={dNumber,campaignId:first.campaignId,month:request.month,campaignName:first.campaignName || first.campaignId,client:first.clientName || '',supplier:String(record.supplier || first.supplier || ''),order:'',gross:'',comments:'',buyer:'',ops:'',group:'',reccied:'',issue:'',origin:'visited-campaign'};
                addRow(row,{...core.evaluateRow(row,records),checkedAt});
            });
            return unique.length;
        },onError:(group,error,checkedAt)=>{
            const campaignId=group[0].campaignId;issues.push({campaignId,message:error.message});
            (previous?.rows || []).filter(row=>row.campaignId===campaignId).forEach(row=>addRow({...row},{state:'error',message:error.message,checkedAt}));
        }});
        const source={type:'automatic',url:sheetSource.url || previous?.source?.url || '',fallback:request.mode==='early',fallbackReason,
            eligibleCampaigns:eligible.size,attemptedCampaigns:seeds.length,successfulCampaigns:seeds.length-issues.length,limited:eligible.size>seeds.length,issues,
            coverage:'Current-month placements from campaigns visited this month in this Chrome profile. Not proof of who booked them.'};
        timing.totalMs = Math.round(performance.now()-started);
        timing.startedAt=startedAt; timing.mode=request.mode; timing.methodConfirmed=true;
        const tracker=await storeTracker(request,rows,source,checks,previous?.revision || '',{...timing,type:'discovery',rows:rows.length});
        return tracker;
    } finally {checking=false;}
}
async function readTrackerCsv(source, mode, timing) {
    if (!await chrome.permissions.contains({ origins: ['https://docs.google.com/*'] })) throw new Error('Allow Google Sheets read access first.');
    const csvUrl = mode === 'early' ? `https://docs.google.com/spreadsheets/d/${source.spreadsheetId}/gviz/tq?tqx=out:csv&sheet=Early%20Reccie%20report` : source.csvUrl;
    const started = performance.now();
    try {
        const response = await fetch(csvUrl, { method: 'GET', credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(30000), cache: 'no-store' });
        if (timing) {
            timing.headersMs = elapsedMs(started);
            captureResponseMetrics(response, timing);
        }
        if (!response.ok || !(response.headers.get('content-type') || '').includes('text/csv')) throw new Error('Google did not return CSV. Sign into the Google account with tracker access, or import a CSV.');
        const bodyStarted = performance.now();
        const csv = await response.text();
        if (timing) {
            timing.bodyMs = elapsedMs(bodyStarted);
            timing.csvCharacters = csv.length;
        }
        return csv;
    } finally {
        if (timing) {
            timing.fetchMs = elapsedMs(started);
            captureBrowserTiming(csvUrl, started, timing);
        }
    }
}
export async function handleReccies(request, sender, sendResponse) {
    let readTiming;
    try {
        if (!ownPage(sender)) throw new Error('Tracker data is available only in Ops Toolshed.');
        await assertPrismaProfile();
        if (['previewTrackerWrite','previewTrackerEdit','commitTrackerWrite','autoCommitTrackerWrite','trackerWriteStatus','trackerWriteConnection','activatePerUserWriter'].includes(request.operation)) {
            const result = await dispatchTrackerWrite(request,{queueWrite,assertActive});
            sendResponse({status:'success',...result});
            return;
        }
        if (request.operation === 'testGoogleConnection') {
            sendResponse({status:'success', connection:await testReccieGoogleConnection()});
            return;
        }
        let tracker;
        core.trackerKey(request.mode,request.month);
        if (request.mode === 'automatic' && ['refresh','import'].includes(request.operation)) throw new Error('Automatic uses visited campaigns, not a sheet import.');
        if (request.operation === 'import') tracker = await importTracker(request, request.csv, { type: 'csv', name: String(request.name || 'CSV import').slice(0, 150) });
        else if (request.operation === 'refresh') {
            const source = core.sheetSource(request.url);
            readTiming = {};
            tracker = await importTracker(request, await readTrackerCsv(source, request.mode, readTiming), { type: 'google', url: source.url }, readTiming);
        } else if (request.operation === 'syncIfStale') {
            const synced = await runBackgroundSheetSync({ minAgeMs: 60000, forceUrl: request.url, mode: request.mode, month: request.month });
            tracker = synced.tracker;
            readTiming = synced.timing;
        } else if (request.operation === 'discover') tracker=await discoverTracker(request,request.mode==='early' ? 'Visited campaigns explicitly selected as Early Recs fallback.' : '');
        else if (request.operation === 'load') {
            const key=core.trackerKey(request.mode,request.month);
            const stored=await chrome.storage.local.get([key,`${key}:${request.month}`]);
            tracker=stored[`${key}:${request.month}`] || stored[key];
            if (tracker?.month !== request.month) tracker=null;
        } else if (request.operation === 'check') tracker = await checkRows(request);
        else if (request.operation === 'clear') {
            const key=core.trackerKey(request.mode,request.month);
            await queueWrite(async()=>{
                const saved=await chrome.storage.local.get([key,'reccieWriterTimings','reccieActivityLog']);
                const month = request.month || saved[key]?.month;
                await chrome.storage.local.remove([key,`${key}:${month}`, request.mode && request.mode!=='main' ? `${key}:preferences` : 'recciePreferences', request.mode && request.mode!=='main' ? `${key}:timing` : 'reccieLastRunTiming']);
                if (Array.isArray(saved.reccieWriterTimings)) {
                    const retained = saved.reccieWriterTimings.filter(timing => timing.month !== month || timing.mode !== (request.mode || 'main'));
                    if (retained.length !== saved.reccieWriterTimings.length) await chrome.storage.local.set({reccieWriterTimings:retained});
                }
                if (Array.isArray(saved.reccieActivityLog)) {
                    const retained = saved.reccieActivityLog.filter(entry => entry.month !== month || entry.mode !== (request.mode || 'main'));
                    if (retained.length !== saved.reccieActivityLog.length) await chrome.storage.local.set({reccieActivityLog:retained});
                }
            });
        }
        else throw new Error('Unknown Reccies action.');
        sendResponse({ status: 'success', tracker, ...(readTiming ? {readTiming} : {}) });
    } catch (error) { sendResponse({ status: 'error', message: error.message, ...(error.code ? { code: error.code } : {}), ...(readTiming ? {readTiming} : {}) }); }
}

// The content event is a scheduling hint, never evidence that a placement is ready.
export async function scheduleFinancialVerification(request,sender,sendResponse){
    try{
        await assertPrismaProfile();const url=new URL(sender?.url),params=new URLSearchParams(url.hash.slice(1));
        const campaignId=params.get('campaign-id');
        if(sender.id!==chrome.runtime.id||!sender.tab?.id||(sender.frameId!=null&&sender.frameId!==0)||url.origin!=='https://go.mediaocean.com'||!url.pathname.startsWith('/campaign-management/')||!/^CP[A-Z0-9]{3,20}$/.test(campaignId||'')||params.get('ptb-ctx')!=='actualize')throw Error('Use the Actualise financial update menu.');
        const settings=(await chrome.storage.local.get('reccieAutomation')).reccieAutomation;
        if(!settings?.afterFinancial){sendResponse({status:'success',scheduled:false});return;}
        if(!Array.isArray(request.changes)||!request.changes.length||request.changes.length>24)throw Error('No confirmed reconciliation changes were supplied.');
        const updates=request.changes.map(change=>{
            if(!core.validMonth(change.month)||!Array.isArray(change.placementIds)||!change.placementIds.length||change.placementIds.length>1000||change.placementIds.some(id=>!/^P[A-Z0-9]{3,20}$/.test(id)))throw Error('Invalid reconciliation change selection.');
            return {month:change.month,placementIds:[...new Set(change.placementIds)]};
        });
        const email=settings.autoMark&&settings.autoCover?await verifiedCoverAccount():null;
        const cover=email?{email,assign:settings.assignCover===true}:null;
        const due=Date.now()+6000;
        await queueWrite(async()=>{const jobs=(await chrome.storage.local.get('reccieFinancialJobs')).reccieFinancialJobs||{};
            for(const update of updates){const id=campaignId+':'+update.month;if(Object.keys(jobs).length>=50&&!jobs[id])throw Error('Too many pending financial checks.');const placementIds=[...new Set([...(jobs[id]?.placementIds||[]),...update.placementIds])];if(placementIds.length>1000)throw Error('Too many pending placement changes for this campaign/month.');// Merged events must share the same opt-in and account.
                const prior=jobs[id];
                const sameCover=!prior||(prior.cover?.email===cover?.email&&prior.cover?.assign===cover?.assign);
                jobs[id]={campaignId,month:update.month,placementIds,due,...(cover&&sameCover?{cover}:{})};}
            await chrome.storage.local.set({reccieFinancialJobs:jobs});
        });
        for(const update of updates)await chrome.alarms.create(RECCIE_ALARM+campaignId+':'+update.month,{when:due});
        const reportKeys = ['reccieTracker', ...updates.map(update => core.trackerKey('early', update.month))];
        const reports = await chrome.storage.local.get(reportKeys);
        const months = updates.map(update => update.month).filter(month => [reports.reccieTracker, reports[core.trackerKey('early', month)]]
            .some(report => report?.source?.type === 'google' && report.month === month));
        if (months.length) {
            await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),campaignId,months,state:'scheduled',due,message:'Reccie verification scheduled 6 seconds after confirmation.'}});
        }
        sendResponse({status:'success',scheduled:true,due});
    }catch(error){sendResponse({status:'error',message:error.message});}
}
export async function restoreReccieAlarms(){
    const data=await chrome.storage.local.get(['reccieFinancialJobs','reccieAutomation','reccieTracker']);
    const jobs=data.reccieFinancialJobs||{};
    for(const [id,job]of Object.entries(jobs))await chrome.alarms.create(RECCIE_ALARM+id,{when:Math.max(Date.now()+1000,job.due)});
    const all=await chrome.storage.local.get(null);for(const [key,job]of Object.entries(all))if(key.startsWith('reccieAutoReceipt:')&&job?.requestId&&job.attempts<3)await chrome.alarms.create(RECCIE_ALARM+'receipt:'+job.requestId,{when:Math.max(Date.now()+1000,job.due)});
    if(data.reccieTracker?.source?.type==='google' && data.reccieAutomation?.backgroundSync!==false){
        await ensureBackgroundSyncAlarms(data.reccieAutomation, data.reccieTracker);
    }
}
export async function runBackgroundSheetSync(options = {}) {
    if (!isFeatureModeActive() || checking) return { unchanged: true };
    const mode = options.mode || 'main';
    const key = core.trackerKey(mode, options.month);
    const data = await chrome.storage.local.get(['reccieAutomation', key]);
    if (data.reccieAutomation?.backgroundSync === false) return { tracker: data[key] || null, unchanged: true };
    const existing = data[key];
    const url = existing?.source?.type === 'google' ? existing.source.url : options.forceUrl;
    const month = existing?.month || options.month;
    if (!url || !core.validMonth(month) || existing?.source?.type !== 'google') return { tracker: existing || null, unchanged: true };
    if (options.minAgeMs && existing?.importedAt) {
        const age = Date.now() - Date.parse(existing.importedAt);
        if (Number.isFinite(age) && age < options.minAgeMs) return { tracker: existing, unchanged: true };
    }
    if (!await chrome.permissions?.contains?.({ origins: ['https://docs.google.com/*'] })) return { tracker: existing, unchanged: true };
    const source = core.sheetSource(url);
    const timing = {};
    const tracker = await importTracker(
        { mode, month, preserveChecks: true, skipIfUnchanged: true, expectedRevision: existing.revision },
        await readTrackerCsv(source, mode, timing),
        { type: 'google', url: source.url },
        timing
    );
    return { tracker, timing, unchanged: timing.unchanged === true };
}
export async function runBackgroundPrewarm() {
    if (!isFeatureModeActive() || checking) return;
    const data = await chrome.storage.local.get(['reccieAutomation', 'reccieTracker', 'recciePreferences']);
    if (data.reccieAutomation?.backgroundSync === false) return;
    const tracker = data.reccieTracker;
    if (tracker?.source?.type !== 'google' || !core.validMonth(tracker.month)) return;
    const tabs = await chrome.tabs?.query?.({ url: 'https://go.mediaocean.com/*' }).catch(() => []);
    if (!tabs?.length) return;
    const prefs = await assignmentPrefs(data.recciePreferences, tracker);
    const now = Date.now();
    const staleRows = tracker.rows.filter(row => {
        if (row.issue || row.month !== tracker.month || row.reccied.trim().toLowerCase() === 'yes' || !assigned(row, prefs)) return false;
        const check = tracker.checks?.[row.sourceRow];
        const age = now - Date.parse(check?.checkedAt || '');
        return !check || check.state === 'error' || !Number.isFinite(age) || age >= 15 * 60 * 1000;
    });
    if (!staleRows.length) return;
    const selectedIds = [], seenCampaigns = new Set();
    for (const row of staleRows) {
        const cKey = `${row.campaignId}/${row.month}`;
        if (!seenCampaigns.has(cKey) && seenCampaigns.size >= 50) continue;
        seenCampaigns.add(cKey);
        selectedIds.push(row.sourceRow);
        if (selectedIds.length >= 500) break;
    }
    if (selectedIds.length) {
        await checkRows({ mode: 'main', month: tracker.month, revision: tracker.revision, rowIds: selectedIds, method: 'workers-2', readOnly: true });
    }
}
export async function handlePassiveActualise(request, sender, sendResponse) {
    try {
        await assertPrismaProfile();
        if (!URL.canParse(sender?.url)) throw new Error('Untrusted sender.');
        const url = new URL(sender.url);
        if (sender.id !== chrome.runtime.id || !sender.tab?.id || (sender.frameId != null && sender.frameId !== 0) ||
            url.origin !== 'https://go.mediaocean.com' || !url.pathname.startsWith('/campaign-management/')) {
            throw new Error('Passive updates require a Prisma campaign tab.');
        }
        const campaignId = String(request.campaignId || '').trim().toUpperCase();
        if (!/^CP[A-Z0-9]{3,20}$/.test(campaignId)) throw new Error('Invalid campaign ID.');
        if (!Array.isArray(request.records) || request.records.length > 10000) throw new Error('Invalid records payload.');
        const requestMonth = core.validMonth(request.requestMonth) ? request.requestMonth : '';
        const records = request.records.filter(r => r && typeof r.buySerialNumber === 'string').map(r => ({
            buySerialNumber: r.buySerialNumber,
            month: core.validMonth(r.month) ? r.month : requestMonth,
            okToPay: r.okToPay != null ? String(r.okToPay) : '',
            buyStatus: r.buyStatus != null ? String(r.buyStatus) : '',
            placementNumber: r.placementNumber != null ? String(r.placementNumber) : ''
        }));
        const month = requestMonth || records.find(r => core.validMonth(r.month))?.month || '';
        if (!core.validMonth(month)) { sendResponse({ status: 'success', updated: 0 }); return; }
        const checkedAt = new Date().toISOString();
        if (/^\d+$/.test(String(request.numericCampaignId || ''))) {
            const { reccieCampaignIdCache = {} } = await chrome.storage.local.get('reccieCampaignIdCache').catch(() => ({}));
            if (reccieCampaignIdCache[campaignId] !== String(request.numericCampaignId)) {
                reccieCampaignIdCache[campaignId] = String(request.numericCampaignId);
                const entries = Object.entries(reccieCampaignIdCache).slice(-2000);
                await chrome.storage.local.set({ reccieCampaignIdCache: Object.fromEntries(entries) }).catch(() => {});
            }
        }
        let updatedCount = 0;
        let readyJob = null;
        await queueWrite(async () => {
            const earlyKey = core.trackerKey('early', month);
            const stored = await chrome.storage.local.get(['reccieTracker', earlyKey, 'reccieFinancialJobs', 'reccieAutomation']);
            const writes = {};
            for (const [mode, key] of [['main', 'reccieTracker'], ['early', earlyKey]]) {
                const report = stored[key];
                if (!report || report.month !== month) continue;
                const matched = report.rows.filter(row => row.campaignId === campaignId && row.month === month);
                if (!matched.length) continue;
                const nextChecks = { ...(report.checks || {}) };
                matched.forEach(row => {
                    nextChecks[row.sourceRow] = { ...core.evaluateRow(row, records), checkedAt, passive: true };
                    updatedCount++;
                });
                const updatedReport = { ...report, checks: nextChecks };
                writes[key] = updatedReport;
                if (mode === 'main') writes[`${key}:${month}`] = updatedReport;
            }
            const jobId = `${campaignId}:${month}`;
            const job = stored.reccieFinancialJobs?.[jobId];
            if (!checking && job && stored.reccieAutomation?.afterFinancial && Array.isArray(job.placementIds) && job.placementIds.length &&
                job.placementIds.every(pid => records.some(r => r.month === month && r.placementNumber === pid && r.okToPay === '1' && r.buyStatus === 'SUCCESSFUL'))) {
                const jobs = { ...stored.reccieFinancialJobs };
                delete jobs[jobId];
                writes.reccieFinancialJobs = jobs;
                readyJob = job;
            }
            if (Object.keys(writes).length) await chrome.storage.local.set(writes);
        });
        const compact = records.filter(r => r.month === month && /^D\d{5,15}$/.test(r.buySerialNumber))
            .slice(0, 500)
            .map(r => ({ d: r.buySerialNumber, ok: r.okToPay == null ? '' : String(r.okToPay), st: String(r.buyStatus || '') }));
        if (compact.length || Number(request.total) === 0) {
            putSharedChecks?.([{ campaignId, month, checkedAt, records: compact }])?.catch?.(() => {});
        }
        if (readyJob && !checking) {
            await chrome.alarms?.clear?.(RECCIE_ALARM + `${campaignId}:${month}`);
            checking = true;
            try {
                    const automation = (await chrome.storage.local.get('reccieAutomation')).reccieAutomation || {};
                    const cover = readyJob.cover && automation.autoCover && automation.autoMark && readyJob.cover.email === await verifiedCoverAccount() ? readyJob.cover : null;
                    const placementSet = new Set(readyJob.placementIds);
                    let savedTotal = 0, pendingTotal = 0, checkedTotal = 0;
                    const bookings = changedBookings(records, month, placementSet);
                    for (const mode of ['main', 'early']) {
                        const key = core.trackerKey(mode, mode === 'early' ? month : undefined), prefKey = mode === 'main' ? 'recciePreferences' : `${key}:preferences`;
                        const data = await chrome.storage.local.get([key, prefKey]), report = data[key];
                        if (report?.source?.type !== 'google' || report.month !== month) continue;
                        const prefs = await assignmentPrefs(data[prefKey], report);
                        const matchedIds = report.rows.filter(row => row.campaignId === campaignId && row.month === month && (cover || assigned(row, prefs)) &&
                            records.some(r => r.buySerialNumber === row.dNumber && r.month === row.month && placementSet.has(r.placementNumber))).map(r => r.sourceRow);
                        if (matchedIds.length) {
                            checkedTotal += matchedIds.length;
                            const marked = await autoMarkVerified(report, { placementIds: readyJob.placementIds, financial: true, mode, month, rowIds: matchedIds }, { queueWrite, assertActive, cover });
                            savedTotal += marked.lastAutoUpdate?.saved || 0;
                            pendingTotal += marked.lastAutoUpdate?.pending || 0;
                        }
                        if (mode === 'main') {
                            const missing = await missingMainBookings(report, bookings);
                            if (missing.length) {
                                const monthName = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(new Date(month + '-01'));
                                await chrome.storage.local.set({ reccieAutomationLastRun: { at: new Date().toISOString(), kind: 'missing-main-booking', campaignId, month, state: 'attention', message: `This campaign has ${monthName} ${missing.length === 1 ? 'booking' : 'bookings'} missing from the Reccie Tracker sheet: ${missing.join(', ')}.` } });
                                break;
                            }
                        }
                    }
                    if (checkedTotal) {
                        await chrome.storage.local.set({ reccieAutomationLastRun: {
                            at: new Date().toISOString(), kind: 'financial', campaignId,
                            state: pendingTotal ? 'recovering' : 'complete',
                            message: pendingTotal ? `${checkedTotal} D numbers checked; ${pendingTotal} save receipt awaiting confirmation.` : `${checkedTotal} D numbers checked${savedTotal ? `; ${savedTotal} marked Yes` : ''}.`
                        } });
                    }
                } finally { checking = false; }
        }
        sendResponse({ status: 'success', updated: updatedCount });
    } catch (error) {
        sendResponse({ status: 'error', message: error.message });
    }
}
export function retryableReccieCheck(check){
    return (check?.state==='error'&&/timeout|timed out|network|fetch|\b50[0234]\b/i.test(check.message||''))||
        (check?.state==='outstanding'&&check.reconciled==='1'&&['PENDING','PROCESSING','IN_PROGRESS'].includes(check.buyStatus));
}
function changedBookings(records, month, placementIds) {
    return records.filter(record => record.month === month && placementIds.has(record.placementNumber))
        .map(record => ({ placementId: record.placementNumber, dNumber: record.buySerialNumber }));
}
async function findChangedBookings(job, placementIds) {
    let bookings = [];
    let lookupError;
    const groups = new Map([[job.campaignId, [job]]]);
    await runGroups(groups, core.verificationMethod(), {
        rows: 0,
        skipFullGridHeaderTimeoutRetry: true,
        onRecords: (_, records) => { bookings = changedBookings(records, job.month, placementIds); },
        onError: (_, error) => { lookupError = error; }
    });
    if (lookupError) throw lookupError;
    return bookings;
}
async function missingMainBookings(tracker, bookings) {
    const cached = new Set(tracker.rows.map(row => row.dNumber));
    const candidates = [...new Set(bookings.map(booking => booking.dNumber))]
        .filter(dNumber => /^D\d{5,15}$/.test(dNumber) && !cached.has(dNumber));
    if (!tracker.source.url || !candidates.length) return [];
    const source = core.sheetSource(tracker.source.url);
    const live = new Set(core.importCsv(await readTrackerCsv(source, 'main'), tracker.month).map(row => row.dNumber));
    const {reccieTracker: current} = await chrome.storage.local.get('reccieTracker');
    if (current?.month !== tracker.month || current.source?.url !== tracker.source.url) return [];
    return candidates.filter(dNumber => !live.has(dNumber));
}
export async function runReccieAlarm(alarm){
    if(alarm.name===RECCIE_SHEET_SYNC_ALARM){await runBackgroundSheetSync();return;}
    if(alarm.name===RECCIE_PREWARM_ALARM){await runBackgroundPrewarm();return;}
    if(!alarm.name.startsWith(RECCIE_ALARM))return;
    await assertPrismaProfile();
    if(alarm.name.startsWith(RECCIE_ALARM+'receipt:')){
        const requestId=alarm.name.slice((RECCIE_ALARM+'receipt:').length),key='reccieAutoReceipt:'+requestId;
        const saved=(await chrome.storage.local.get(key))[key];
        if(saved&&saved.attempts<3){
            const clearPendingAuto=async(error='',confirmed=0)=>{
                const trackerKey=core.trackerKey(saved.mode,saved.month);
                await queueWrite(async()=>{
                    const data=await chrome.storage.local.get([trackerKey,`${trackerKey}:${saved.month}`]);
                    const active=data[trackerKey],report=active?.month===saved.month?active:data[`${trackerKey}:${saved.month}`];
                    if(!report||report.month!==saved.month||!(Number(report.lastAutoUpdate?.pending)>0))return;
                    report.lastAutoUpdate={...report.lastAutoUpdate,at:new Date().toISOString(),pending:0,...(confirmed>0?{confirmed}:{}),...(error?{error}:{})};
                    const values={[`${trackerKey}:${saved.month}`]:report};
                    if(active?.month===saved.month)values[trackerKey]=report;
                    await chrome.storage.local.set(values);
                });
            };
            if(checking){await chrome.alarms.create(alarm.name,{when:Date.now()+30000});return;}
            try{
                await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),kind:'receipt',state:'recovering',message:'Checking the existing save receipt; the save is not sent again.'}});
                const result=await dispatchTrackerWrite({operation:'trackerWriteStatus',mode:saved.mode,month:saved.month,requestId},{queueWrite,assertActive});
                await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),kind:'receipt',state:result.write.state}});
                if(result.write.state==='complete'){
                    const trackerKey=core.trackerKey(saved.mode,saved.month),prefKey=saved.mode==='main'?'recciePreferences':`${trackerKey}:preferences`;
                    const data=await chrome.storage.local.get([trackerKey,prefKey,'reccieAutomation']),tracker=data[trackerKey];
                    let ranNextBatch=false;
                    if(data.reccieAutomation?.autoMark&&(!saved.financial||data.reccieAutomation.afterFinancial)&&tracker?.source?.type==='google'&&tracker.month===saved.month){
                        const prefs=await assignmentPrefs(data[prefKey],tracker);
                        const cover=saved.financial&&saved.cover&&data.reccieAutomation.autoCover&&saved.cover.email===await verifiedCoverAccount()?saved.cover:null;
                        const remaining=(saved.remaining||[]).flatMap(identity=>{
                            const matches=tracker.rows.filter(row=>row.dNumber===identity.dNumber&&row.campaignId===identity.campaignId&&row.month===identity.month);
                            return matches.length===1&&(cover||assigned(matches[0],prefs))&&matches[0].reccied.trim().toLowerCase()!=='yes'?[matches[0].sourceRow]:[];
                        });
                        let revision=tracker.revision;
                        for(let offset=0;offset<remaining.length;offset+=500){
                            ranNextBatch=true;
                            const updated=await checkRows({mode:saved.mode,month:saved.month,revision,rowIds:remaining.slice(offset,offset+500),financial:saved.financial},cover);
                            revision=updated.revision;
                            if(updated.lastAutoUpdate?.pending)break;
                        }
                    }
                    if(!ranNextBatch){
                        const confirmedCount=Array.isArray(result.write.results)?result.write.results.filter(r=>r.confirmed===true&&['updated','already_yes'].includes(r.state)).length:1;
                        await clearPendingAuto('',confirmedCount||1);
                    }
                    await appendReccieActivity({trigger:'Receipt recovery',mode:saved.mode,month:saved.month,dNumbers:(result.write.results||[]).map(r=>r.dNumber),status:'Confirmed complete',tone:'green',detail:'Receipt confirmed tracker update finished.'});
                    await clearAutoReceipt(requestId);return;
                }
                if(result.write.state==='not_started'){
                    await clearPendingAuto();
                    await appendReccieActivity({trigger:'Receipt recovery',mode:saved.mode,month:saved.month,status:'Not started',tone:'amber',detail:'Server confirmed save never started; cleared pending notice.'});
                    await clearAutoReceipt(requestId);return;
                }
            }catch(error){await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),kind:'receipt',state:'error',message:error.message}});}
            saved.attempts++;saved.due=Date.now()+60000;
            await chrome.storage.local.set({[key]:saved});
            if(saved.attempts<3)await chrome.alarms.create(alarm.name,{when:saved.due});
            else {
                const msg='Save recovery stopped after three checks. Check the save result before another update.';
                await clearPendingAuto(msg);
                await appendReccieActivity({trigger:'Receipt recovery',mode:saved.mode,month:saved.month,status:'Needs attention',tone:'amber',detail:msg});
                await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),state:'attention',message:msg}});
            }
        }
        return;
    }
    const id=alarm.name.slice(RECCIE_ALARM.length),stored=await chrome.storage.local.get(['reccieFinancialJobs','reccieAutomation']);
    const job=stored.reccieFinancialJobs?.[id];if(!job)return;
    if(!Array.isArray(job.placementIds)||!job.placementIds.length){await removeJob(id,job.due);return;}
    if(Date.now()<job.due){await chrome.alarms.create(alarm.name,{when:job.due});return;}
    if(!stored.reccieAutomation?.afterFinancial){await removeJob(id,job.due);return;}
    if (checking) {
        await chrome.alarms.create(alarm.name,{when:Date.now()+30000});
        const {reccieAutomationLastRun: notice} = await chrome.storage.local.get('reccieAutomationLastRun');
        if (notice?.state === 'scheduled' && notice.campaignId === job.campaignId &&
            notice.due === job.due && notice.months?.includes(job.month)) {
            await chrome.storage.local.set({reccieAutomationLastRun:{
                at:new Date().toISOString(),campaignId:job.campaignId,months:notice.months,due:job.due,state:'waiting',
                message:'Another Reccies check is running. This one will retry shortly.'
            }});
        }
        return;
    }
    let retry=false,checked=0,pending=0,attention=0,searched=false,startedJob=false;
    let missingNotice;
    const placementIds = new Set(job.placementIds);
    const foundPlacements=new Set();
    try{
        const cover=job.cover&&stored.reccieAutomation.autoCover&&stored.reccieAutomation.autoMark&&job.cover.email===await verifiedCoverAccount()?job.cover:null;
        for(const mode of ['main','early']){
            const key=core.trackerKey(mode,mode==='early'?job.month:undefined),prefKey=mode==='main'?'recciePreferences':`${key}:preferences`;
            const data=await chrome.storage.local.get([key,prefKey]),tracker=data[key];
            if(tracker?.source?.type!=='google'||tracker.month!==job.month)continue;
            const prefs=await assignmentPrefs(data[prefKey],tracker);
            const rows=tracker.rows.filter(row=>row.campaignId===job.campaignId&&(!job.month||row.month===job.month)&&(cover||assigned(row,prefs)));
            if (!rows.length && (mode !== 'main' || !tracker.source.url)) continue;
            if (!startedJob) {
                startedJob = true;
                await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),campaignId:job.campaignId,state:'checking',message:`Verifying changed placements · attempt ${(job.attempts||0)+1} of 3.`}});
            }
            const bookings = [];
            let expectedRevision=tracker.revision;
            for(let offset=0;offset<rows.length;offset+=500){
                if(!(await chrome.storage.local.get('reccieAutomation')).reccieAutomation?.afterFinancial)break;
                const current=(await chrome.storage.local.get(key))[key];
                if(current?.revision!==expectedRevision)throw Error('Report changed before the scheduled check.');
                const started=Date.now();
                const updated=await checkRows({placementIds:job.placementIds,financial:true,mode,month:tracker.month,revision:current.revision,rowIds:rows.slice(offset,offset+500).map(row=>row.sourceRow)},cover);
                if(updated.financialSearch?.searched) searched=true;
                bookings.push(...(updated.financialSearch?.bookings || []));
                expectedRevision=updated.revision;
                const freshRows=rows.slice(offset,offset+500).filter(row=>Date.parse(updated.checks?.[row.sourceRow]?.checkedAt)>=started);
                checked+=freshRows.length;
                attention+=freshRows.filter(row=>['error','review'].includes(updated.checks?.[row.sourceRow]?.state)).length;
                pending+=updated.lastAutoUpdate?.pending||0;
                if(updated.lastAutoUpdate?.error)throw Error(updated.lastAutoUpdate.error);
                retry ||= freshRows.some(row=>retryableReccieCheck(updated.checks?.[row.sourceRow]));
            }
            if (mode === 'main' && tracker.source.url && rows.every(row => row.issue)) {
                bookings.push(...await findChangedBookings(job, placementIds));
                searched = true;
            }
            for (const booking of bookings) foundPlacements.add(booking.placementId);
            if (mode === 'main') {
                const missing = await missingMainBookings(tracker, bookings);
                if (missing.length) {
                    const month = new Intl.DateTimeFormat('en-GB', {month:'short', timeZone:'UTC'}).format(new Date(job.month + '-01'));
                    missingNotice = {kind:'missing-main-booking', month:job.month, state:'attention',
                        message:`This campaign has ${month} ${missing.length === 1 ? 'booking' : 'bookings'} missing from the Reccie Tracker sheet: ${missing.join(', ')}.`};
                }
            }
        }
        const missingPlacements=searched&&job.placementIds.some(placement=>!foundPlacements.has(placement));
        retry ||= missingPlacements;
        if (startedJob) await chrome.storage.local.set({reccieAutomationLastRun:{
            at:new Date().toISOString(),kind:'financial',campaignId:job.campaignId,
            state:pending?'recovering':attention?'attention':checked?'complete':'skipped',
            message:pending?`${checked} D numbers checked; ${pending} save receipt awaiting confirmation.`:`${checked} D numbers checked${attention?`; ${attention} need attention`:''}.`,
            ...missingNotice
        }});
    }catch(error){retry=error.code==='BUSY_TRY_AGAIN'||/timeout|timed out|network|fetch|\b50[0234]\b|another tracker save is running|BUSY_TRY_AGAIN/i.test(error.message);await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),kind:'financial',campaignId:job.campaignId,state:'error',message:error.message}});}
    finally{
        if(retry&&(job.attempts||0)<2){
            const delay=(job.attempts||0)===0?15000:45000;
            const due=Date.now()+delay;let retained=false;
            await queueWrite(async()=>{const jobs=(await chrome.storage.local.get('reccieFinancialJobs')).reccieFinancialJobs||{};if(jobs[id]?.due===job.due){jobs[id]={...job,attempts:(job.attempts||0)+1,due};await chrome.storage.local.set({reccieFinancialJobs:jobs});retained=true;}});
            if(retained){
                await chrome.alarms.create(alarm.name,{when:due});
                const retryMessage=(job.attempts||0)===0
                    ?'Some placements were not found or the check was temporarily unavailable. Retrying in 15 seconds.'
                    :'Some placements were not found or the check was temporarily unavailable. Retrying in 45 seconds (final attempt).';
                if (!missingNotice) await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),campaignId:job.campaignId,months:[job.month],state:'scheduled',due,message:retryMessage}});
            }
        }else{await removeJob(id,job.due);if(retry&&!missingNotice)await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),campaignId:job.campaignId,state:'attention',message:'Some placements could not be verified after three attempts. Check them manually in Prisma.'}});}
    }
}
async function removeJob(id,due){await queueWrite(async()=>{const jobs=(await chrome.storage.local.get('reccieFinancialJobs')).reccieFinancialJobs||{};if(jobs[id]?.due===due){delete jobs[id];await chrome.storage.local.set({reccieFinancialJobs:jobs});}});}
