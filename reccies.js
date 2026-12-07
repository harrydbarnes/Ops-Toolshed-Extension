(function() {
    'use strict';
    const core = window.reccieCore, $ = id => document.getElementById(id);
    const SHEET_AUTO_SYNC_STALE_MS = 15 * 1000;
    const FRESH_READY_MS = 10 * 60 * 1000;
    let tracker = null, busy = false, verifying = false, cancelRequested = false, limit = 40, latestTiming = null, mode = 'main', mainMonth = '';
    let openingCampaigns = false, hasFreshReadySkipped = false;
    let pendingTrackerSave = false, postVerifyBannerVisible = false, multiSelectMode = false;
    let pendingTrackerSnapshot = null, dismissedAutoBannerAt = '';
    let teamBreakdownMinimised = false, teamBreakdownExpanded = false, instantBannerOverride = null, lastSheetCheckAt = 0;
    let lastTrackerProgressMode = '';
    let activityLog = [], autoBannerNotice = null, autoBannerMerged = false, autoDockRafId = null;
    let doneCelebrated = {}, celebrationBurstRunning = false;
    const selectedSourceRows = new Set();
    const exitMultiSelect = () => { multiSelectMode = false; selectedSourceRows.clear(); };
    const readyToMarkRows = () => shownRows().filter(row => !row.issue && row.reccied.trim().toLowerCase() !== 'yes' && tracker?.checks?.[row.sourceRow]?.state === 'ready');
    const manualWrites = window.reccieManualWrites?.create({
        context:()=>({tracker,mode,month:$('report-month').value,person:$('person').value}),busy:()=>busy,setBusy,message,
        updated:(saved,context)=>{if(mode===context.mode&&$('report-month').value===context.month){tracker=saved;render();}},
        onInstantSave:state=>{
            instantBannerOverride=state;
            if(state&&['complete','error'].includes(state.state)){
                const entry={
                    at:state.at||new Date().toISOString(),
                    trigger:'Manual Mark Yes',
                    mode,
                    month:$('report-month').value,
                    campaignId:state.campaignId||'',
                    dNumbers:Array.isArray(state.dNumbers)?state.dNumbers.slice(0,20):[],
                    status:state.state==='complete'?'Saved Yes':'Needs review',
                    tone:state.state==='complete'?'green':'amber',
                    detail:state.text||''
                };
                activityLog=[entry,...activityLog].slice(0,30);
                chrome.storage.local.set({reccieActivityLog:activityLog}).catch(()=>{});
            }
            renderAutoSaveBanner();
        }
    });
    const observed = () => tracker?.source?.type === 'automatic' || mode === 'automatic';
    const storageKey = suffix => mode === 'main' ? (suffix === 'preferences' ? 'recciePreferences' : 'reccieLastRunTiming') : `${core.trackerKey(mode, $('report-month').value)}:${suffix}`;
    const verificationTooltip=$('verification-scope'),verificationButton=$('check-rows');
    let verificationTooltipTimer=null;
    function hideVerificationTooltip(){
        clearTimeout(verificationTooltipTimer);verificationTooltipTimer=null;
        verificationTooltip.hidden=true;verificationTooltip.classList.remove('is-visible');
        verificationButton.removeAttribute('aria-describedby');
    }
    function showVerificationTooltip(){
        hideVerificationTooltip();
        verificationTooltipTimer=setTimeout(()=>{
            if(!verificationButton.isConnected||document.hidden)return;
            verificationTooltip.hidden=false;
            verificationTooltip.style.maxWidth=`${Math.max(0,Math.min(320,window.innerWidth-16))}px`;
            const rect=verificationButton.getBoundingClientRect(),tip=verificationTooltip.getBoundingClientRect();
            const above=rect.top>=tip.height+18;
            verificationTooltip.style.left=`${Math.max(8,Math.min(rect.left+(rect.width-tip.width)/2,window.innerWidth-tip.width-8))}px`;
            verificationTooltip.style.top=`${above?rect.top-tip.height-10:Math.max(8,Math.min(rect.bottom+10,window.innerHeight-tip.height-8))}px`;
            verificationButton.setAttribute('aria-describedby',verificationTooltip.id);
            window.requestAnimationFrame(()=>{if(!verificationTooltip.hidden)verificationTooltip.classList.add('is-visible');});
        },350);
    }
    verificationButton.addEventListener('mouseenter',showVerificationTooltip);
    verificationButton.addEventListener('focus',showVerificationTooltip);
    for(const event of ['mouseleave','blur','click'])verificationButton.addEventListener(event,hideVerificationTooltip);
    document.addEventListener('keydown',event=>{if(event.key==='Escape')hideVerificationTooltip();});
    document.addEventListener('scroll',hideVerificationTooltip,true);
    document.addEventListener('visibilitychange',hideVerificationTooltip);
    window.addEventListener('resize',hideVerificationTooltip);
    const statusTooltip=$('status-option-tooltip');
    let statusTooltipTimer=null,activeStatusTrigger=null;
    function hideStatusTooltip(){
        clearTimeout(statusTooltipTimer);statusTooltipTimer=null;
        if(statusTooltip){statusTooltip.hidden=true;statusTooltip.classList.remove('is-visible');}
        if(activeStatusTrigger){activeStatusTrigger.removeAttribute('aria-describedby');activeStatusTrigger=null;}
    }
    function attachStatusTooltip(element,text){
        if(!element||!text||!statusTooltip)return;
        function show(){
            hideStatusTooltip();hideVerificationTooltip();
            activeStatusTrigger=element;
            statusTooltipTimer=setTimeout(()=>{
                if(!element.isConnected||document.hidden)return;
                statusTooltip.textContent=text;
                statusTooltip.hidden=false;
                statusTooltip.style.maxWidth=`${Math.max(0,Math.min(280,window.innerWidth-16))}px`;
                const rect=element.getBoundingClientRect(),tip=statusTooltip.getBoundingClientRect();
                const above=rect.top>=tip.height+14;
                statusTooltip.style.left=`${Math.max(8,Math.min(rect.left+(rect.width-tip.width)/2,window.innerWidth-tip.width-8))}px`;
                statusTooltip.style.top=`${above?rect.top-tip.height-8:Math.max(8,Math.min(rect.bottom+8,window.innerHeight-tip.height-8))}px`;
                element.setAttribute('aria-describedby',statusTooltip.id);
                window.requestAnimationFrame(()=>{if(!statusTooltip.hidden)statusTooltip.classList.add('is-visible');});
            },300);
        }
        element.addEventListener('mouseenter',show);
        element.addEventListener('focus',show);
        for(const event of ['mouseleave','blur','click'])element.addEventListener(event,hideStatusTooltip);
    }
    document.addEventListener('keydown',event=>{if(event.key==='Escape')hideStatusTooltip();});
    document.addEventListener('scroll',hideStatusTooltip,true);
    document.addEventListener('visibilitychange',hideStatusTooltip);
    window.addEventListener('resize',hideStatusTooltip);
    function formatSyncTimestamp(importedAt){
        if(!importedAt)return 'Report loaded';
        const date=new Date(importedAt);
        if(Number.isNaN(date.getTime()))return 'Report loaded';
        const diffMinutes=Math.floor((Date.now()-date.getTime())/60000);
        if(diffMinutes<1)return 'Report loaded · Synced just now';
        if(diffMinutes<60)return `Report loaded · Synced ${diffMinutes}m ago`;
        return `Report loaded · Synced ${date.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}`;
    }
    const labels = { ready: 'Reconciled in Prisma', outstanding: 'Outstanding', review: 'Needs attention', error: 'Check failed', other_location: 'Other location' };
    // Keep existing filter values and persistence; visible pills drive their native change handlers.
    const segmentBindings = [];
    function bindSegments(container, options, read, choose, disabled) {
        const buttons = options.map(option => {
            const button = document.createElement('button');
            button.type='button'; button.dataset.value=option.value; button.textContent=option.label;
            button.addEventListener('click',()=>{ if (!disabled()) choose(option.value); });
            if (option.tooltip) attachStatusTooltip(button, option.tooltip);
            container.append(button); return button;
        });
        buttons.forEach((button,index)=>button.addEventListener('keydown',event=>{
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key) || disabled()) return;
            event.preventDefault();
            const next=event.key==='Home' ? 0 : event.key==='End' ? buttons.length-1 : (index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
            buttons[next].click(); buttons[next].focus();
        }));
        segmentBindings.push(()=>{buttons.forEach(button=>{
            const selected=button.dataset.value===read();
            button.classList.toggle('is-selected',selected);
            button.setAttribute('aria-pressed',String(selected));
            button.tabIndex=selected ? 0 : -1; button.disabled=disabled();
        });window.reccieUi?.updateSegments(container);});
    }
    ['show-by','tracker-status'].forEach(id=>{
        const select=$(id);
        const trackerTooltips = { any: 'All rows regardless of sheet tracker status.', outstanding: 'Rows not marked Yes in the Google Sheet.', reconciled: 'Rows marked Yes in the Google Sheet.' };
        bindSegments($(`${id}-segments`),[...select.options].map(option=>({value:option.value,label:option.textContent,tooltip:id==='tracker-status'?trackerTooltips[option.value]:undefined})),()=>select.value,value=>{
            select.value=value; select.dispatchEvent(new Event('change'));
        },()=>select.disabled);
    });
    bindSegments($('source-segments'),[...document.querySelectorAll('[name=mode]')].map(input=>({value:input.value,label:input.parentElement.textContent.trim()})),
        ()=>document.querySelector('[name=mode]:checked').value,value=>document.querySelector(`[name=mode][value="${value}"]`).click(),()=>busy);
    function trackerMismatch(row, result) {
        if (row.issue || row.reccied.toLowerCase() !== 'yes' || result?.state !== 'outstanding') return '';
        const reasons = [];
        if (result.reconciled === '0') reasons.push('Not reconciled');
        if (result.buyStatus && result.buyStatus !== 'SUCCESSFUL') reasons.push('Buy not successful');
        return reasons.join(' · ');
    }
    const dateLabel = value => value ? new Date(value).toLocaleString() : 'Never';
    const text = (tag, value, className) => { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node; };
    const disclosureStates = new WeakMap();
    const disclosureDuration = 200;
    function prepareDisclosure(details) {
        const summary = [...details.children].find(child => child.tagName === 'SUMMARY');
        if (!summary) return;
        const content = document.createElement('div');
        content.className = 'reccie-details-content';
        [...details.childNodes].filter(node => node !== summary).forEach(node => content.append(node));
        details.append(content);
        details.classList.toggle('reccie-is-open', details.open);
        disclosureStates.set(details, { content, frame: 0, timer: 0, token: 0, targetOpen: null, animating: false, transitionEnd: null });
    }
    function revealDebugSection(details) {
        if (window.reccieUi?.reveal(details)) return;
        if (details.id !== 'debug') return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        details.scrollIntoView?.({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'end' });
    }
    const isDisclosureOpen = details => {
        const state = disclosureStates.get(details);
        return state?.animating ? Boolean(state.targetOpen) : Boolean(details?.open);
    };
    function setDisclosureOpen(details, open, immediate = false) {
        if (details?.id === 'debug' && open) {
            const timings = $('timing-details');
            if (timings && !timings.hidden) setDisclosureOpen(timings, true, true);
        }
        const state = disclosureStates.get(details);
        if (!state) { details.open = open; return; }
        if (!state.animating && details.open === open && (!immediate || (!state.content.style.height && !state.content.style.opacity))) return;
        if (!immediate && state.animating && state.targetOpen === open) return;

        if (state.frame) window.cancelAnimationFrame(state.frame);
        if (state.timer) window.clearTimeout(state.timer);
        if (state.transitionEnd) state.content.removeEventListener('transitionend', state.transitionEnd);
        state.frame = 0;
        state.timer = 0;
        state.transitionEnd = null;
        const token = ++state.token;
        const content = state.content;
        if (immediate || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
            details.classList.toggle('reccie-is-open', open);
            details.open = open;
            content.style.height = '';
            content.style.opacity = '';
            state.animating = false;
            state.targetOpen = null;
            if (!immediate && open) revealDebugSection(details);
            return;
        }
        const currentHeight = content.getBoundingClientRect().height;
        const currentOpacity = open && !details.open ? '0' : window.getComputedStyle(content).opacity;
        content.style.height = `${currentHeight}px`;
        content.style.opacity = currentOpacity;
        details.classList.toggle('reccie-is-open', open);
        if (open) details.open = true;
        void content.offsetHeight;

        state.animating = true;
        state.targetOpen = open;
        state.frame = window.requestAnimationFrame(() => {
            state.frame = 0;
            if (token !== state.token) return;
            content.style.height = open ? `${content.scrollHeight}px` : '0px';
            content.style.opacity = open ? '1' : '0';
            const finish = () => {
                if (token !== state.token) return;
                if (state.transitionEnd) content.removeEventListener('transitionend', state.transitionEnd);
                state.transitionEnd = null;
                if (state.timer) window.clearTimeout(state.timer);
                if (!open) details.open = false;
                content.style.height = '';
                content.style.opacity = '';
                state.animating = false;
                state.targetOpen = null;
                state.frame = 0;
                state.timer = 0;
                if (open) revealDebugSection(details);
            };
            state.transitionEnd = function onTransitionEnd(event) {
                if (event.target !== content || event.propertyName !== 'height') return;
                finish();
            };
            content.addEventListener('transitionend', state.transitionEnd);
            state.timer = window.setTimeout(finish, disclosureDuration + 80);
        });
    }
    document.querySelectorAll('details').forEach(prepareDisclosure);
    document.addEventListener('click', event => {
        const summary = event.target.closest?.('summary');
        const details = summary?.parentElement;
        if (!details || !disclosureStates.has(details)) return;
        event.preventDefault();
        setDisclosureOpen(details, !isDisclosureOpen(details));
    });
    const highlighted = (tag, value, className) => {
        const node = text(tag, '', className);
        window.OpsToolshedSearchHighlight.appendHighlightedText(node, value, $('search').value);
        return node;
    };
    function message(value, error = false, verifying = false) {
        const status = $('message');
        status.classList.toggle('error', error);
        status.classList.toggle('is-verifying', verifying);
        window.reccieStatus.render(status, value, verifying);
    }
    function reportWithWriterTimings(report) {
        if (!report) return null;
        const selection = report.selection;
        const writerOperations = recentWriterTimings.filter(operation =>
            operation.mode === selection?.mode && operation.month === selection?.reportMonth);
        const performanceSummary = report.performanceSummary || (report.campaignsDetail ? summarizeVerification([report]) : undefined);
        return {
            ...report,
            ...(performanceSummary ? { performanceSummary } : {}),
            ...(writerOperations.length ? { recentWriterOperations: writerOperations } : {})
        };
    }
    function showTiming(report) {
        latestTiming = report || null;
        const details = $('timing-details');
        details.hidden = !report;
        if (report && isDisclosureOpen($('debug'))) setDisclosureOpen(details, true, true);
        else if (!report) setDisclosureOpen(details, false, true);
        $('download-timings').disabled = !report;
        $('copy-timings').disabled = !report;
        $('copy-timings-status').textContent = '';
        $('timing-report').textContent = report ? JSON.stringify(report, null, 2) : '';
    }
    let recentWriterTimings = [];
    chrome.storage.local.get('reccieWriterTimings').then(({reccieWriterTimings}) => {
        if (Array.isArray(reccieWriterTimings)) recentWriterTimings = reccieWriterTimings;
    }).catch(() => {});
    function summarizeVerification(batches) {
        const campaigns = batches.flatMap(batch => batch.campaignsDetail);
        const requests = campaigns.flatMap(campaign => campaign.requests);
        const sample = (items, field) => {
            const values = items.map(item => item[field]).filter(Number.isFinite).sort((a,b) => a-b);
            if (!values.length) return null;
            return {samples:values.length, p50:values[Math.ceil(values.length*.5)-1],
                p95:values[Math.ceil(values.length*.95)-1], max:values.at(-1)};
        };
        const byPhase = Object.fromEntries(['lookup','grid'].map(phase => {
            const calls = requests.filter(request => request.phase === phase);
            return [phase, {requests:calls.length, failed:calls.filter(call => !call.ok).length,
                awaitingHeadersTimeouts:calls.filter(call => call.timeoutPhase === 'awaiting-headers').length,
                readingBodyTimeouts:calls.filter(call => call.timeoutPhase === 'reading-body').length,
                browserTimingSamples:calls.filter(call => call.browserTiming).length,
                peakActiveRequests:calls.reduce((peak,call) => Math.max(peak,call.activeRequestsAtStart || 0),0),
                peakActiveGrids:calls.reduce((peak,call) => Math.max(peak,call.activeGridsAtStart || 0),0),
                headersMs:sample(calls,'headersMs'), afterHeadersMs:sample(calls,'afterHeadersMs')}];
        }));
        return {campaignMonths:campaigns.length, queueMs:sample(campaigns,'queueMs'),
            returnedRecords:campaigns.reduce((sum,campaign) => sum+(campaign.returnedRecords || 0),0), byPhase};
    }
    function timingMarkdown() {
        const enriched = reportWithWriterTimings(latestTiming);
        const summary = enriched?.performanceSummary;
        const sync = enriched?.sheetSync;
        const batches = Array.isArray(enriched?.batches) ? enriched.batches : [];
        const writerOperations = enriched?.recentWriterOperations || [];
        const overviewLines = [];
        if (Number.isFinite(enriched?.totalMs)) {
            overviewLines.push(`- Total run: ${enriched.totalWithSheetSyncMs ?? enriched.totalMs} ms (${enriched.totalMs} ms check, outcome: ${enriched.outcome || 'unknown'}).`);
        }
        if (sync) {
            if (sync.attempted) {
                const bg = sync.background;
                const bgDetail = bg ? ` (fetch ${bg.fetchMs ?? 0} ms, parse ${bg.parseMs ?? 0} ms, store ${bg.storageMs ?? 0} ms)` : '';
                overviewLines.push(`- Google Sheet sync: ${sync.ok ? 'refreshed' : 'failed'} in ${sync.durationMs} ms${bgDetail}.`);
            } else {
                overviewLines.push(`- Google Sheet sync: skipped (${sync.skippedReason || 'none'}).`);
            }
        }
        if (summary) {
            for (const phase of ['lookup', 'grid']) {
                const item = summary.byPhase[phase];
                overviewLines.push(`- Prisma ${phase}: ${item.requests} requests, ${item.failed} failed, ${item.awaitingHeadersTimeouts} timed out awaiting headers${item.headersMs ? `, p50 ${item.headersMs.p50} ms / p95 ${item.headersMs.p95} ms to headers (${item.headersMs.samples} responses)` : ''}.`);
            }
        }
        if (batches.length) {
            const matchMs = batches.flatMap(b => b.campaignsDetail || []).reduce((sum, c) => sum + (c.extractAndMatchMs || 0), 0);
            const sharedHits = batches.reduce((sum, b) => sum + (b.sharedCacheHits || 0), 0);
            const storageMs = batches.reduce((sum, b) => sum + (b.storageMs || 0), 0);
            const autoMs = batches.reduce((sum, b) => sum + (b.automaticUpdatesMs || 0), 0);
            const sharedNote = sharedHits ? `, ${sharedHits} shared cache hits` : '';
            const deltaNote = enriched?.skippedFreshCampaigns ? `, ${enriched.skippedFreshCampaigns} skipped (already ready)` : '';
            overviewLines.push(`- Local processing: matching ${matchMs} ms, storage ${storageMs} ms, automatic saves ${autoMs} ms${sharedNote}${deltaNote}.`);
        }
        if (writerOperations.length) {
            const failedWrites = writerOperations.filter(op => op.outcome === 'error').length;
            const maxWriteMs = writerOperations.reduce((max, op) => Math.max(max, op.totalMs || 0), 0);
            overviewLines.push(`- Recent tracker writes: ${writerOperations.length} operations (${failedWrites} failed, max ${maxWriteMs} ms).`);
        }
        const overview = overviewLines.length ? overviewLines.join('\n') + '\n\n' : '';
        return '# Reccie verification timings\n\n' +
                `Method: ${latestTiming.method?.label || `${latestTiming.concurrency} concurrent campaign checks (legacy report)`}${latestTiming.methodConfirmed === false ? ' — NOT CONFIRMED by background worker' : ''}\n\n` +
                'Local diagnostics. Requests can overlap. Header latency is client-observed. Browser network phases and response IDs are included only when available. Percentiles exclude timeouts without a header response.\n\n' +
                overview + '```json\n' + JSON.stringify(enriched, null, 2) + '\n```\n';
    }
    $('copy-timings').addEventListener('click', async () => {
        const report = latestTiming;
        if (!report) return;
        const status = $('copy-timings-status');
        status.textContent = '';
        try {
            await navigator.clipboard.writeText(timingMarkdown());
            if (report === latestTiming) status.textContent = 'Timings copied.';
        } catch (_) {
            if (report === latestTiming) status.textContent = 'Could not copy timings. Select and copy the report below.';
        }
    });
    $('download-timings').addEventListener('click', () => {
        if (!latestTiming) return;
        try {
            const url = URL.createObjectURL(new Blob([timingMarkdown()], { type: 'text/markdown;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            const methodId = String(latestTiming.method?.id || `workers-${latestTiming.concurrency}`).replace(/[^a-z0-9-]/g, '');
            link.download = `reccie-timings-${methodId}-${String(latestTiming.startedAt || 'latest').replace(/[^0-9T-]/g, '') || 'latest'}.md`;
            try { document.body.append(link); link.click(); }
            finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
        } catch (_) { message('Could not download timings. You can still select and copy the report below.', true); }
    });
    function closeExportMenu(restoreFocus = false) {
        const menu = $('export-menu');
        const toggle = $('export-list');
        const wasOpen = Boolean(menu && !menu.hidden);
        if (menu) menu.hidden = true;
        if (toggle) {
            toggle.setAttribute('aria-expanded', 'false');
            if (restoreFocus && wasOpen) toggle.focus();
        }
    }
    function launchDoneConfetti() {
        if (celebrationBurstRunning || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
        if (typeof window.confetti?.create !== 'function') return;
        celebrationBurstRunning = true;
        const canvas = document.createElement('canvas');
        canvas.className = 'reccie-confetti-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        document.body.append(canvas);
        let fire;
        try {
            fire = window.confetti.create(canvas, { resize: true, useWorker: false });
        } catch {
            canvas.remove();
            celebrationBurstRunning = false;
            return;
        }
        const colors = ['#b8005c', '#e64980', '#16a34a', '#f59e0b', '#38bdf8'];
        Promise.allSettled([
            fire({ particleCount: 40, spread: 72, startVelocity: 32, ticks: 140, scalar: 0.9, origin: { x: 0.5, y: 0.32 }, colors }),
            fire({ particleCount: 24, angle: 60, spread: 52, startVelocity: 28, ticks: 130, scalar: 0.85, origin: { x: 0.15, y: 0.42 }, colors }),
            fire({ particleCount: 24, angle: 120, spread: 52, startVelocity: 28, ticks: 130, scalar: 0.85, origin: { x: 0.85, y: 0.42 }, colors })
        ]).finally(() => {
            canvas.remove();
            celebrationBurstRunning = false;
        });
    }
    function formatCampaignListText(rows) {
        return campaignGroups(rows).map(entry => {
            const first = entry[0] || {};
            const label = first.campaignName && first.campaignId
                ? `${first.campaignName} (${first.campaignId})`
                : first.campaignName || first.campaignId || 'No campaign';
            const numbers = [...new Set(entry.map(item => item.dNumber).filter(Boolean))];
            return `${label} - ${numbers.join(', ')}`;
        }).join('\n');
    }
    function csvEscape(value) {
        let str = String(value ?? '');
        if (/^[=+@]/.test(str)) str = `'${str}`;
        return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    }
    function buildShownCsv(rows) {
        const headers = ['D Number', 'Campaign Name', 'Campaign ID', 'Client', 'Supplier', 'Order', 'Report Month', 'Buyer', 'Ops Assigned', 'Group', 'Tracker Reccied', 'Prisma Status', 'Comments', 'Campaign URL'];
        const lines = [headers.map(csvEscape).join(',')];
        rows.forEach(row => {
            const result = tracker?.checks?.[row.sourceRow];
            const stateKey = row.issue ? 'review' : result?.state;
            const statusText = row.issue || labels[stateKey] || (stateKey === 'ready' ? 'Reconciled in Prisma' : '') || (result?.message || '');
            lines.push([
                row.dNumber,
                row.campaignName,
                row.campaignId,
                row.client,
                row.supplier,
                row.order,
                row.month || tracker?.month || '',
                row.buyer,
                row.ops,
                row.group,
                row.reccied,
                statusText,
                row.comments,
                core.campaignUrl(row) || ''
            ].map(csvEscape).join(','));
        });
        return lines.join('\r\n');
    }
    function downloadCsv(filename, csv) {
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function setBusy(value) {
        busy = value;
        if (value) closeExportMenu();
        $('open-all-campaigns').disabled = value || openingCampaigns;
        ['refresh-sheet', 'csv-file', 'report-month', 'sheet-url', 'forget-report', 'assignment', 'person', 'search', 'show-by', 'tracker-status', 'show-progress-bars', 'show-team-workload', 'background-sync', 'post-verify-mark', 'post-verify-dismiss', 'retry-failed-rows', 'reverify-all', 'toggle-multi-select', 'select-ready-rows', 'multi-select-clear', 'multi-select-note', 'export-list', 'export-copy-list', 'export-excel-file'].forEach(id => { if ($(id)) $(id).disabled = value; });
        if ($('multi-select-mark')) $('multi-select-mark').disabled = value || selectedSourceRows.size > 100;
        document.querySelectorAll('[name=mode]').forEach(input => { input.disabled = value; });
        if ($('refresh-tracker')) $('refresh-tracker').disabled = value;
        $('discover-campaigns').disabled = value;
        $('forget-report').disabled = value || !tracker;
        $('report-month').disabled = value || mode !== 'main';
        $('tracker-status').disabled = value || observed();
        $('check-rows').disabled = value || !shownRows().length || tracker?.month !== $('report-month').value;
        if ($('stop-verify')) {
            $('stop-verify').hidden = !verifying;
            $('stop-verify').disabled = !verifying || cancelRequested;
        }
        statusInputs().forEach(input => { input.disabled = value; });
        noteFilterInputs.forEach(input => { input.disabled = value; });
        $('clear-filters').disabled = value;
        $('debug-workers').disabled = value;
        $('debug-run').disabled = $('check-rows').disabled;
        document.querySelectorAll('.tracker-mark-yes,.tracker-note').forEach(button=>{button.disabled=value;});
        segmentBindings.forEach(sync=>sync());
        window.reccieUi?.updateFilters();
        if (!value && pendingTrackerSnapshot) {
            const next = pendingTrackerSnapshot;
            pendingTrackerSnapshot = null;
            if (next.month === $('report-month').value) {
                tracker = next;
                people();
                render();
            }
        }
        if(!value)void syncSavedTracker();
    }
    async function syncSavedTracker(){
        const selectedMode=mode,month=$('report-month').value,key=core.trackerKey(mode,month),expectedRevision=tracker?.revision;
        try{const saved=(await chrome.storage.local.get(key))[key];if(!busy&&mode===selectedMode&&$('report-month').value===month&&tracker?.revision===expectedRevision&&saved?.month===month&&saved.revision!==expectedRevision){tracker=saved;people();render();}}catch(_){/* Keep the current view if local storage is temporarily unavailable. */}
    }
    async function send(operation, args = {}, diagnostics) {
        const context = mode === 'main' ? {} : {mode, month:$('report-month').value};
        const response = await chrome.runtime.sendMessage({ action: 'reccies', operation, ...context, ...args });
        if (diagnostics && response?.readTiming) diagnostics.background = response.readTiming;
        if (response?.status !== 'success') throw new Error(response?.message || 'Could not reach Ops Toolshed. Reload the extension and try again.');
        tracker = response.tracker || null;
        return tracker;
    }
    function myRows() {
        if (observed()) return tracker?.rows || [];
        const person = $('person').value.toLowerCase(), role = $('assignment').value;
        if (!person) return [];
        return (tracker?.rows || []).filter(row => person === '__all__' ? !!row[role]?.trim() : row[role]?.toLowerCase() === person);
    }
    function campaignGroups(rows) {
        const groups = new Map();
        rows.forEach(row => {
            const key = row.campaignId ? `${row.campaignId}/${row.month}` : `no-campaign/${row.month}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
        });
        return [...groups.values()];
    }
    const statusInputs = () => [...document.querySelectorAll('[data-status]')];
    const selectedStatuses = () => statusInputs().filter(input => input.checked).map(input => input.dataset.status);
    const noteFilterInputs = [...document.querySelectorAll('[data-note-filter]')];
    const selectedNoteFilter = () => observed() ? '' : noteFilterInputs.find(input => input.checked)?.dataset.noteFilter || '';
    function matchesStatus(row, status) {
        const result = tracker.checks?.[row.sourceRow];
        if (status === 'mismatch') return !!trackerMismatch(row, result);
        if (status === 'ready') return result?.state === 'ready';
        if (status === 'review') return !!row.issue || ['review','error'].includes(result?.state);
        if (status === 'other_location') return result?.state === 'other_location';
        return false;
    }
    function shownRows() {
        const search = $('search').value.trim().toLowerCase(), statuses = selectedStatuses(), trackerStatus = $('tracker-status').value;
        const noteFilter = selectedNoteFilter();
        return myRows().filter(row => (trackerStatus === 'any' || (row.reccied.toLowerCase() === 'yes') === (trackerStatus === 'reconciled')) && (!statuses.length || statuses.some(status => matchesStatus(row, status))) &&
            (!noteFilter || Boolean(row.comments?.trim()) === (noteFilter === 'added')) &&
            (!search || [row.dNumber,row.campaignId,row.campaignName,row.client,row.supplier,row.order].some(value => value.toLowerCase().includes(search))));
    }
    function campaignUrls(rows) {
        return campaignGroups(rows).map(([row]) => core.campaignUrl(row)).filter(Boolean);
    }
    const counted = (number, singular, plural = `${singular}s`) => `${number} ${number === 1 ? singular : plural}`;
    function rowCount(rows, grouped = $('show-by').value === 'campaign') {
        return `${grouped ? `${counted(campaignGroups(rows).length, 'campaign')} · ` : ''}${counted(rows.length, 'D number')}`;
    }
    function elapsedWorkingDays(month, now = new Date()) {
        if (!core.validMonth(month)) return 0;
        const [reportYear, reportMonth] = month.split('-').map(Number);
        // Main reconciliation takes place in the month after the report.
        const period = new Date(reportYear, reportMonth - 1 + (mode === 'main' ? 1 : 0), 1);
        const year = period.getFullYear(), monthNumber = period.getMonth() + 1;
        const selectedMonth = year * 12 + monthNumber - 1;
        const currentMonth = now.getFullYear() * 12 + now.getMonth();
        if (selectedMonth < currentMonth) return 5;
        if (selectedMonth > currentMonth) return 0;

        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const fractionOfDay = (now.getHours() * 3600000 + now.getMinutes() * 60000 + now.getSeconds() * 1000 + now.getMilliseconds()) / 86400000;
        let elapsed = 0;
        for (let day = 1; day <= new Date(year, monthNumber, 0).getDate() && elapsed < 5; day++) {
            const date = new Date(year, monthNumber - 1, day);
            if (date.getDay() === 0 || date.getDay() === 6) continue;
            if (date < today) elapsed++;
            else if (date.getTime() === today.getTime()) return Math.min(5, elapsed + fractionOfDay);
            else return elapsed;
        }
        return Math.min(5, elapsed);
    }
    function renderTeamBreakdown(elapsedPct) {
        const container = $('reccie-team-breakdown');
        if (!container) return { visible: false, showingTeamTotal: false };
        const enabled = Boolean($('show-team-workload')?.checked);
        const role = $('assignment').value;
        const selected = $('person').value;
        if (!enabled || !tracker?.rows?.length) {
            container.hidden = true;
            container.classList.remove('is-minimised');
            container.replaceChildren();
            return { visible: false, showingTeamTotal: false };
        }
        const groupsMap = new Map();
        for (const row of tracker.rows) {
            if (row.issue) continue;
            const raw = row[role]?.trim() || 'Unassigned';
            const display = role === 'buyer' && raw !== 'Unassigned'
                ? raw.toLocaleLowerCase().replace(/(^|[\s'-])\p{L}/gu, letter => letter.toLocaleUpperCase())
                : raw;
            const key = display.toLocaleLowerCase();
            let entry = groupsMap.get(key);
            if (!entry) { entry = { name: display, no: 0, yes: 0, ready: 0, total: 0 }; groupsMap.set(key, entry); }
            entry.total++;
            if (row.reccied?.trim().toLowerCase() === 'yes') entry.yes++;
            else {
                entry.no++;
                if (tracker.checks?.[row.sourceRow]?.state === 'ready') entry.ready++;
            }
        }
        const groups = [...groupsMap.values()].sort((a, b) => (b.no - a.no) || a.name.localeCompare(b.name));
        if (!groups.length) {
            container.hidden = true;
            container.classList.remove('is-minimised');
            container.replaceChildren();
            return { visible: false, showingTeamTotal: false };
        }
        const teamYes = groups.reduce((s, g) => s + g.yes, 0);
        const teamTotal = groups.reduce((s, g) => s + g.total, 0);
        const teamNo = teamTotal - teamYes;
        const unitLabel = role === 'group' ? 'groups' : 'people';

        container.hidden = false;
        let head = container.querySelector(':scope > button.reccie-team-head');
        let body = container.querySelector(':scope > .reccie-team-body');
        let bodyInner = body?.querySelector(':scope > .reccie-team-body-inner');
        if (!head || !body || !bodyInner) {
            head = document.createElement('button');
            head.type = 'button';
            head.className = 'reccie-team-head';
            head.setAttribute('aria-label', 'Toggle team breakdown');
            head.addEventListener('click', () => { teamBreakdownMinimised = !teamBreakdownMinimised; renderProgressBars(); });
            body = document.createElement('div');
            body.className = 'reccie-team-body';
            bodyInner = document.createElement('div');
            bodyInner.className = 'reccie-team-body-inner';
            body.append(bodyInner);
            container.replaceChildren(head, body);
        }

        const titleWrap = document.createElement('span');
        const strong = document.createElement('span');
        strong.textContent = 'Team breakdown ';
        const meta = document.createElement('span');
        meta.className = 'reccie-team-head-meta';
        meta.textContent = teamNo === 0
            ? `· All done across ${groups.length} ${groups.length === 1 ? (role === 'group' ? 'group' : 'person') : unitLabel}`
            : `· ${teamNo} left across ${groups.length} ${groups.length === 1 ? (role === 'group' ? 'group' : 'person') : unitLabel}`;
        titleWrap.append(strong, meta);
        const chevron = document.createElement('span');
        chevron.className = 'reccie-team-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '14');
        svg.setAttribute('height', '14');
        svg.setAttribute('viewBox', '0 0 14 14');
        svg.setAttribute('fill', 'none');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M3.5 5.25L7 8.75L10.5 5.25');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '1.7');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        svg.append(path);
        chevron.append(svg);
        head.setAttribute('aria-expanded', String(!teamBreakdownMinimised));
        head.replaceChildren(titleWrap, chevron);

        let visible = teamBreakdownExpanded ? groups : groups.slice(0, 3);
        const selectedKey = selected?.toLocaleLowerCase();
        if (!teamBreakdownExpanded && selected && !['', '__all__'].includes(selected) && !visible.some(g => g.name.toLocaleLowerCase() === selectedKey)) {
            const match = groups.find(g => g.name.toLocaleLowerCase() === selectedKey);
            if (match) visible = [...visible, match];
        }
        const rowsWrap = document.createElement('div');
        rowsWrap.className = 'reccie-team-rows';
        visible.forEach(item => {
            const pct = item.total ? Math.round((item.yes / item.total) * 100) : 0;
            const gap = elapsedPct - pct;
            const paceClass = elapsedPct < 20 ? 'is-slate' : gap > 10 ? 'is-behind' : gap > 0 ? 'is-slate' : 'is-ahead';
            const paceTip = elapsedPct < 20
                ? `${pct}% marked Yes (${item.yes} of ${item.total})`
                : gap > 0
                    ? `${gap} ${gap === 1 ? 'point' : 'points'} behind pace (${pct}% vs ${elapsedPct}% elapsed)`
                    : gap === 0
                        ? `On pace (${pct}% vs ${elapsedPct}% elapsed)`
                        : `${Math.abs(gap)} ${Math.abs(gap) === 1 ? 'point' : 'points'} ahead of pace (${pct}% vs ${elapsedPct}% elapsed)`;
            const active = Boolean(selected && selected !== '__all__' && item.name.toLocaleLowerCase() === selectedKey);
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `reccie-team-row${active ? ' is-active' : ''}`;
            btn.disabled = teamBreakdownMinimised;
            const top = document.createElement('div');
            top.className = 'reccie-team-row-top';
            const lead = document.createElement('span');
            lead.className = 'reccie-team-lead';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'reccie-team-name';
            nameSpan.textContent = item.name;
            const fraction = document.createElement('span');
            fraction.className = 'reccie-team-fraction';
            fraction.textContent = `${item.yes}/${item.total}`;
            lead.append(nameSpan, fraction);
            if (active) {
                const pill = document.createElement('span');
                pill.className = 'reccie-team-viewing';
                pill.textContent = 'Viewing';
                lead.append(pill);
            }
            const stats = document.createElement('span');
            stats.className = 'reccie-team-stats';
            if (item.ready) {
                const readyPill = document.createElement('span');
                readyPill.className = 'reccie-team-ready';
                readyPill.textContent = `${item.ready} ready`;
                stats.append(readyPill);
            }
            const leftStrong = document.createElement('strong');
            if (item.no === 0 && item.total > 0) {
                leftStrong.className = 'reccie-team-done';
                const reportMonth = tracker?.month || $('report-month').value || '';
                const doneKey = reportMonth && role ? `${reportMonth}:${role}:${item.name.toLocaleLowerCase()}` : '';
                if (doneKey && !doneCelebrated[doneKey]) {
                    doneCelebrated[doneKey] = true;
                    chrome.storage.local.set({ reccieDoneCelebrated: doneCelebrated }).catch(() => {});
                    leftStrong.classList.add('is-celebrating');
                }
                const doneLabel = document.createElement('span');
                doneLabel.textContent = 'Done';
                const party = document.createElement('span');
                party.className = 'reccie-team-party';
                party.setAttribute('aria-hidden', 'true');
                party.textContent = '🎉';
                leftStrong.append(doneLabel, party);
            } else {
                leftStrong.textContent = `${item.no} left`;
            }
            stats.append(leftStrong);
            top.append(lead, stats);
            const barRow = document.createElement('div');
            barRow.className = 'reccie-team-bar-row';
            const bar = document.createElement('div');
            bar.className = 'reccie-team-bar';
            const fill = document.createElement('span');
            fill.className = paceClass;
            fill.style.width = `${pct}%`;
            bar.append(fill);
            const pctSpan = document.createElement('span');
            pctSpan.className = 'reccie-team-pct';
            pctSpan.textContent = `${pct}%`;
            barRow.append(bar, pctSpan);
            btn.append(top, barRow);
            attachStatusTooltip(btn, paceTip);
            btn.addEventListener('click', () => {
                const personSelect = $('person');
                if (active) personSelect.value = '__all__';
                else if ([...personSelect.options].some(o => o.value === item.name)) personSelect.value = item.name;
                else personSelect.value = '__all__';
                personSelect.dispatchEvent(new Event('change'));
            });
            rowsWrap.append(btn);
        });

        const innerNodes = [rowsWrap];
        if (groups.length > 3) {
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.className = 'reccie-team-expand';
            expand.disabled = teamBreakdownMinimised;
            expand.textContent = teamBreakdownExpanded ? 'Show top 3' : `Show all ${groups.length} ${unitLabel}`;
            expand.addEventListener('click', () => { teamBreakdownExpanded = !teamBreakdownExpanded; renderProgressBars(); });
            innerNodes.push(expand);
        }
        bodyInner.replaceChildren(...innerNodes);
        if (bodyInner.querySelector('.reccie-team-done.is-celebrating')) launchDoneConfetti();
        body.setAttribute('aria-hidden', String(teamBreakdownMinimised));
        container.classList.toggle('is-minimised', teamBreakdownMinimised);
        return teamBreakdownMinimised ? { visible: true, showingTeamTotal: false } : { visible: true, showingTeamTotal: true, yes: teamYes, total: teamTotal };
    }
    function renderProgressBars() {
        const panel = $('reccie-progress');
        const visible = $('show-progress-bars').checked && !!tracker && tracker.month === $('report-month').value && !observed() && !!$('person').value;
        panel.hidden = !visible;
        if (!visible) return;

        const elapsed = elapsedWorkingDays($('report-month').value);
        const elapsedPct = Math.round(elapsed / 5 * 100);
        const breakdown = renderTeamBreakdown(elapsedPct);
        const assigned = myRows();
        const marked = breakdown.showingTeamTotal ? breakdown.yes : assigned.filter(row => row.reccied.toLowerCase() === 'yes').length;
        const totalCount = breakdown.showingTeamTotal ? breakdown.total : assigned.length;
        const percent = totalCount ? Math.round(marked / totalCount * 100) : 0;
        $('reccie-time-progress').value = elapsed;
        $('reccie-time-progress-label').textContent = `${elapsed.toFixed(1).replace(/\.0$/, '')} / 5 working days · ${elapsedPct}%`;
        $('reccie-time-progress').setAttribute('aria-valuetext', `${elapsed.toFixed(1).replace(/\.0$/, '')} of 5 working days elapsed`);
        const progressMode = breakdown.showingTeamTotal ? 'team' : 'tracker';
        const modeChanged = Boolean(lastTrackerProgressMode && lastTrackerProgressMode !== progressMode);
        lastTrackerProgressMode = progressMode;
        const titleEl = $('reccie-tracker-progress-title');
        if (titleEl) {
            titleEl.textContent = breakdown.showingTeamTotal ? 'Team progress' : 'Tracker progress';
            const metric = titleEl.closest('.reccie-progress-metric');
            if (modeChanged && metric) {
                metric.classList.remove('is-swapping');
                void metric.offsetWidth;
                metric.classList.add('is-swapping');
            }
        }
        const trackerProgress = $('reccie-tracker-progress');
        trackerProgress.max = Math.max(1, totalCount);
        trackerProgress.value = marked;
        trackerProgress.setAttribute('aria-valuetext', totalCount ? `${marked} of ${totalCount} rows marked Yes` : 'No assigned rows');
        $('reccie-tracker-progress-label').textContent = totalCount ? `${marked} / ${totalCount} marked Yes · ${percent}%` : 'No assigned rows';
        $('reccie-progress-remaining').textContent = breakdown.visible ? '' : `${(totalCount - marked).toLocaleString()} remaining`;
    }
    function mismatchWarning(rows, grouped = false) {
        const mismatches = rows.filter(row => trackerMismatch(row, tracker.checks?.[row.sourceRow]));
        if (!mismatches.length) return null;
        const warning = text('div', '', 'mismatch-warning');
        warning.append(text('span', 'Prisma mismatch', 'badge mismatch'));
        mismatches.forEach(row => {
            const result = tracker.checks[row.sourceRow];
            const buy = result.buyStatus && result.buyStatus !== 'SUCCESSFUL' ? `Buy status: ${String(result.buyStatus).replace(/_/g, ' ').toLowerCase().replace(/(^|\s)\S/g, value => value.toUpperCase())}` : '';
            warning.append(text('p', `${grouped ? `${row.dNumber} · ` : ''}${result.reconciled === '0' ? 'Reconciled: No' : ''}${result.reconciled === '0' && buy ? ' · ' : ''}${buy}`, 'mismatch-detail'));
        });
        return warning;
    }
    function people(preferred = $('person').value) {
        const role = $('assignment').value;
        const namesByKey = new Map();
        for (const row of tracker?.rows || []) {
            const raw = row[role]?.trim();
            if (!raw) continue;
            const name = role === 'buyer' ? raw.toLocaleLowerCase().replace(/(^|[\s'-])\p{L}/gu, letter => letter.toLocaleUpperCase()) : raw;
            if (!namesByKey.has(raw.toLocaleLowerCase())) namesByKey.set(raw.toLocaleLowerCase(), name);
        }
        const names = [...namesByKey.values()].sort((a,b) => a.localeCompare(b));
        $('person').replaceChildren(new Option('Choose your name', ''), new Option('All', '__all__'), ...names.map(name => new Option(name, name)));
        const saved = names.find(name => name.toLocaleLowerCase() === preferred?.toLocaleLowerCase());
        if (preferred === '__all__' || saved) $('person').value = saved || preferred;
    }
    async function savePreferences() {
        await chrome.storage.local.set({ [storageKey('preferences')]: { person: $('person').value, assignment: $('assignment').value, showBy: $('show-by').value, trackerStatus: $('tracker-status').value, statuses: selectedStatuses(), noteFilter: selectedNoteFilter(), search: $('search').value } });
    }
    function render() {
        const key = JSON.stringify([mode, $('report-month').value, $('show-by').value, $('tracker-status').value, selectedStatuses(), selectedNoteFilter(), $('person').value, $('assignment').value]);
        if (window.reccieUi?.transitionContent(renderContent, key)) return;
        renderContent();
    }
    function renderContent() {
        renderMode();
        manualWrites?.refresh();
        const shown = shownRows();
        const campaignCount = campaignUrls(shown).length;
        const openAll = $('open-all-campaigns');
        openAll.hidden = campaignCount === 0;
        openAll.textContent = `Open Campaigns (${campaignCount})`;
        const exportControls = $('export-controls');
        if (exportControls) {
            exportControls.hidden = shown.length === 0;
            if (!shown.length) closeExportMenu();
        }
        const grouped = $('show-by').value === 'campaign';
        const entries = grouped ? campaignGroups(shown) : shown;
        const canWrite = Boolean(manualWrites?.available() && !observed());
        if (!canWrite) { exitMultiSelect(); postVerifyBannerVisible = false; }
        const eligibleSet = new Set(shown.filter(r => !r.issue && r.reccied.trim().toLowerCase() !== 'yes').map(r => r.sourceRow));
        for (const id of [...selectedSourceRows]) { if (!eligibleSet.has(id)) selectedSourceRows.delete(id); }
        const savingSet = inFlightAutoSaveSet();
        const ready = canWrite ? readyToMarkRows() : [];
        const autoSavingReady = ready.length > 0 && ready.every(row => savingSet.has(row.sourceRow));
        const showBanner = canWrite && postVerifyBannerVisible && ready.length > 0;
        if ($('post-verify-banner')) {
            $('post-verify-banner').hidden = !showBanner;
            $('post-verify-banner').classList.toggle('is-open', showBanner);
            if (showBanner) {
                const automatic = $('auto-mark-tracker').checked;
                $('post-verify-mark').hidden = pendingTrackerSave || autoSavingReady;
                $('post-verify-banner').querySelector('.post-verify-sub').textContent = pendingTrackerSave
                    ? 'Save still in progress. Refresh before trying again.'
                    : autoSavingReady
                        ? 'Auto-saving to the tracker...'
                        : automatic
                            ? 'Still marked No in the tracker. Click to review and update.'
                            : 'Ready to mark Yes in the tracker.';
                $('post-verify-title').textContent = `${ready.length} verified ready in Prisma`;
                $('post-verify-mark').textContent = ready.length > 100 ? 'Mark first 100 as Yes' : `Mark ${ready.length} as Yes`;
            }
        }
        renderAutoSaveBanner();
        const failedRows = !observed() ? shown.filter(r => !r.issue && tracker?.checks?.[r.sourceRow]?.state === 'error') : [];
        if ($('retry-failed-banner')) {
            $('retry-failed-banner').hidden = failedRows.length === 0;
            if (failedRows.length) {
                $('retry-failed-summary').textContent = `${failedRows.length} ${failedRows.length === 1 ? 'D number' : 'D numbers'} failed to verify`;
                $('retry-failed-rows').textContent = `Retry failed (${failedRows.length})`;
            }
        }
        if ($('reverify-all')) {
            const hasFresh = hasFreshReadySkipped && shown.some(r => !r.issue && tracker?.checks?.[r.sourceRow]?.state === 'ready');
            $('reverify-all').hidden = verifying || observed() || !hasFresh;
        }
        const hasEligible = canWrite && eligibleSet.size > 0;
        if (!hasEligible && multiSelectMode) exitMultiSelect();
        if ($('multi-select-controls')) {
            $('multi-select-controls').hidden = !hasEligible;
            $('toggle-multi-select').textContent = multiSelectMode ? 'Cancel' : 'Multi-select';
            $('toggle-multi-select').setAttribute('aria-pressed', String(multiSelectMode));
            $('select-ready-rows').hidden = !multiSelectMode || !ready.length;
            if (ready.length) $('select-ready-rows').textContent = `Select ready (${ready.length})`;
        }
        renderProgressBars();
        $('source-status').textContent = tracker ? `${tracker.rows.length.toLocaleString()} rows · Report ${tracker.month} · Read ${dateLabel(tracker.importedAt)} · ${tracker.source.type === 'google' ? 'Google Sheet' : 'CSV snapshot'}` : 'No tracker loaded. Tracker data and check results are stored locally in this Chrome profile.';
        if (observed() && tracker) $('source-status').textContent = `Visited campaigns · ${tracker.month} · ${tracker.rows.length} placements · Read ${dateLabel(tracker.importedAt)}${tracker.source.fallback ? ' · Early Recs fallback' : ''}. Open Campaign coverage for limitations and failures.`;
        $('summary').textContent = observed() || (tracker && $('person').value)
            ? `${counted(shown.length, 'D number')} shown`
            : tracker ? 'Filter by name, group or buyer to see reccies below' : 'Connect a tracker to get started.';
        const list = $('rows'); list.replaceChildren();
        $('clear-filters').hidden = $('tracker-status').value === 'any' && !selectedStatuses().length && !selectedNoteFilter() && !$('search').value.trim();
        [...statusInputs(), ...noteFilterInputs].forEach(input => input.closest('label').classList.toggle('is-selected', input.checked));
        if (!shown.length) list.append(text('p', !tracker ? (mode === 'automatic' ? 'Discover placements from your locally recorded campaign visits to start.' : 'Read a Google Sheet or import a CSV to start.') : !observed() && !$('person').value ? 'Select your assignment and name above.' : selectedStatuses().length === 1 && selectedStatuses()[0] === 'mismatch' ? 'No confirmed mismatches match these filters. Select Reconciled and verify to check tracker-Yes rows. Unchecked, failed and review items are not included here.' : 'No rows match these filters. Clear filters to see all your assignments.', 'empty'));
        entries.slice(0, limit).forEach(entry => {
            const row = grouped ? entry[0] : entry;
            if (grouped) {
                const card = text('article', '', 'reccie-card campaign-card');
                const numbers = [...new Set(entry.map(item => item.dNumber))];
                const top = text('div', '', 'card-top');
                const lead = text('div', '', 'card-top-lead');
                const eligible = canWrite ? entry.filter(r => !r.issue && r.reccied.trim().toLowerCase() !== 'yes') : [];
                if (eligible.length) {
                    card._eligibleRows = eligible;
                    const slot = text('span', '', 'multi-select-slot');
                    const cb = document.createElement('input');
                    cb.type = 'checkbox'; cb.className = 'multi-select-checkbox';
                    cb.setAttribute('aria-label', `Select ${row.campaignName || row.campaignId || 'campaign'}`);
                    const toggleCard = () => {
                        if (!multiSelectMode || busy) return;
                        const allSelected = eligible.every(r => selectedSourceRows.has(r.sourceRow));
                        eligible.forEach(r => { if (allSelected) selectedSourceRows.delete(r.sourceRow); else selectedSourceRows.add(r.sourceRow); });
                        syncMultiSelectUi();
                    };
                    cb.addEventListener('click', e => e.stopPropagation());
                    cb.addEventListener('change', toggleCard);
                    card.addEventListener('click', toggleCard);
                    slot.append(cb);
                    lead.append(slot);
                } else if (canWrite) {
                    card.dataset.ineligible = 'true';
                }
                lead.append(highlighted('h2', row.campaignId ? row.campaignName || row.campaignId : 'No campaign', 'campaign-title'));
                top.append(lead);
                const warning = mismatchWarning(entry, true);
                card.append(top, text('p', counted(numbers.length, 'D number'), 'supplier'),
                    highlighted('p', numbers.join(', '), 'campaign-d-numbers'));
                if (warning) card.append(warning);
                const attention = entry.filter(item => matchesStatus(item, 'review'));
                if (attention.length) {
                    const details = text('div', '', 'campaign-attention');
                    details.append(text('span', 'Needs attention', 'badge review'));
                    attention.forEach(item => {
                        const result = tracker.checks?.[item.sourceRow];
                        const reason = item.issue || result?.message || (result?.state === 'error' ? 'Prisma check failed. Verify again.' : 'Prisma result needs review.');
                        details.append(text('p', `${item.dNumber} · ${reason === 'D number not found for this month' ? core.missingDMessage : reason}`, 'mismatch-detail'));
                    });
                    card.append(details);
                }
                const bottom = text('div', '', 'card-bottom');
                bottom.append(highlighted('span', `${row.campaignId} · ${row.month}`));
                const url = core.campaignUrl(row);
                if (url) { const link = text('a', 'Open in Prisma ↗'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; bottom.append(link); }
                const mark=manualWrites?.button(entry,true);if(mark)bottom.append(mark); const note=manualWrites?.noteButton(entry,true);if(note)bottom.append(note);
                card.append(bottom); window.reccieUi?.decorateCard(card,entry,tracker.checks,observed(),true);
                list.append(card); return;
            }
            const result = tracker.checks?.[row.sourceRow];
            const state = row.issue ? 'review' : result?.state;
            const warning = mismatchWarning([row]);
            const card = text('article', '', 'reccie-card');
            const top = text('div', '', 'card-top');
            const lead = text('div', '', 'card-top-lead');
            const eligible = canWrite && !row.issue && row.reccied.trim().toLowerCase() !== 'yes';
            if (eligible) {
                card._eligibleRows = [row];
                const slot = text('span', '', 'multi-select-slot');
                const cb = document.createElement('input');
                cb.type = 'checkbox'; cb.className = 'multi-select-checkbox';
                cb.setAttribute('aria-label', `Select ${row.dNumber}`);
                const toggleCard = () => {
                    if (!multiSelectMode || busy) return;
                    if (selectedSourceRows.has(row.sourceRow)) selectedSourceRows.delete(row.sourceRow);
                    else selectedSourceRows.add(row.sourceRow);
                    syncMultiSelectUi();
                };
                cb.addEventListener('click', e => e.stopPropagation());
                cb.addEventListener('change', toggleCard);
                card.addEventListener('click', toggleCard);
                slot.append(cb);
                lead.append(slot);
            } else if (canWrite) {
                card.dataset.ineligible = 'true';
            }
            lead.append(highlighted('strong', row.dNumber));
            top.append(lead, warning || text('span', state ? labels[state] : 'Not checked', `badge ${state || ''}`));
            card.append(top, highlighted('p', row.client || row.campaignId, 'supplier'), highlighted('p', row.campaignName, 'campaign-name'), highlighted('p', row.supplier, 'supplier'));
            if (row.order) card.append(highlighted('p', row.order, 'campaign-name'));
            const statuses = text('div', '', 'status-lines');
            statuses.append(text('p', observed() ? 'Tracker status: unavailable for visited-campaign placements.' : `Tracker Reccied: ${row.reccied || 'Blank'}`, 'tracker-status-line'));
            if (result?.reconciled != null) statuses.append(text('p', `Prisma Reconciled: ${result.reconciled === '1' ? 'Yes' : result.reconciled === '0' ? 'No' : 'Unknown'} · Buy: ${result.buyStatus || 'Unknown'}`, 'prisma-status-line'));
            if (row.issue || result?.message) statuses.append(text('p', row.issue || (result.message === 'D number not found for this month' ? core.missingDMessage : result.message)));
            if (result?.state === 'ready') statuses.append(text('p', observed() ? 'Meets the Prisma rule. Tracker assignment is unknown.' : row.reccied.toLowerCase() === 'yes' ? 'Matches the tracker’s Yes.' : 'Reconciled in Prisma. Mark Yes in the tracker.', 'ready-guidance'));
            if (result?.state === 'outstanding' && row.reccied.toLowerCase() === 'yes') statuses.append(text('p', 'Tracker says Yes, but Prisma does not meet the rule. Review manually.'));
            card.append(statuses);
            if (row.comments) card.append(text('p', row.comments, 'comment'));
            const bottom = text('div', '', 'card-bottom');
            const sourceTag = result?.sharedCacheHit ? ' · Shared check' : result?.passive ? ' · Auto-synced' : '';
            bottom.append(highlighted('span', `${row.campaignId} · ${row.month}\nChecked: ${dateLabel(result?.checkedAt)}${sourceTag}`));
            const url = core.campaignUrl(row);
            if (url) { const link = text('a', 'Open in Prisma ↗'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; bottom.append(link); }
            const mark=manualWrites?.button([row],false);if(mark)bottom.append(mark); const note=manualWrites?.noteButton([row],false);if(note)bottom.append(note);
            card.append(bottom); window.reccieUi?.decorateCard(card,[row],tracker.checks,observed(),false);
            list.append(card);
        });
        if (entries.length > limit) { const more = text('button', grouped ? 'Show more campaigns' : 'Show more rows', 'more'); more.type = 'button'; more.onclick = () => { limit += 40; render(); }; list.append(more); }
        syncMultiSelectUi();
        setBusy(busy);
    }
    function syncMultiSelectUi() {
        const shown = shownRows();
        const canWrite = Boolean(manualWrites?.available() && !observed());
        if (!canWrite) { exitMultiSelect(); postVerifyBannerVisible = false; }
        const eligibleSet = new Set(shown.filter(r => !r.issue && r.reccied.trim().toLowerCase() !== 'yes').map(r => r.sourceRow));
        for (const id of [...selectedSourceRows]) { if (!eligibleSet.has(id)) selectedSourceRows.delete(id); }
        const ready = canWrite ? readyToMarkRows() : [];
        const hasEligible = canWrite && eligibleSet.size > 0;
        if (!hasEligible && multiSelectMode) exitMultiSelect();
        if ($('multi-select-controls')) {
            $('multi-select-controls').hidden = !hasEligible;
            $('toggle-multi-select').textContent = multiSelectMode ? 'Cancel' : 'Multi-select';
            $('toggle-multi-select').setAttribute('aria-pressed', String(multiSelectMode));
            $('select-ready-rows').hidden = !multiSelectMode || !ready.length;
            if (ready.length) $('select-ready-rows').textContent = `Select ready (${ready.length})`;
        }
        const list = $('rows');
        if (list) {
            list.classList.toggle('is-multi-select', multiSelectMode);
            for (const card of list.querySelectorAll(':scope > .reccie-card')) {
                const bottom = card.querySelector(':scope > .card-bottom');
                if (bottom) bottom.hidden = multiSelectMode;
                const slot = card.querySelector('.multi-select-slot');
                const cb = card.querySelector('.multi-select-checkbox');
                if (card._eligibleRows?.length) {
                    const isSelected = multiSelectMode && card._eligibleRows.every(r => selectedSourceRows.has(r.sourceRow));
                    card.classList.toggle('is-selectable', multiSelectMode);
                    card.classList.toggle('is-selected', isSelected);
                    if (slot) slot.setAttribute('aria-hidden', String(!multiSelectMode));
                    if (cb) { cb.checked = isSelected; cb.tabIndex = multiSelectMode ? 0 : -1; }
                } else if (card.dataset.ineligible === 'true') {
                    card.classList.toggle('is-not-selectable', multiSelectMode);
                }
            }
        }
        const selectedRows = shown.filter(r => selectedSourceRows.has(r.sourceRow));
        const showBar = multiSelectMode && selectedRows.length > 0;
        if ($('multi-select-bar')) {
            $('multi-select-bar').hidden = !showBar;
            $('multi-select-bar').classList.toggle('is-open', showBar);
            if (showBar) {
                const unverified = selectedRows.filter(r => tracker?.checks?.[r.sourceRow]?.state !== 'ready').length;
                $('multi-select-count').textContent = unverified === 0
                    ? `${selectedRows.length} selected · all verified`
                    : `${selectedRows.length} selected · ${unverified} not verified`;
                $('multi-select-mark').textContent = selectedRows.length > 100 ? 'Max 100 per save' : `Mark ${selectedRows.length} as Yes`;
                $('multi-select-mark').disabled = busy || selectedRows.length > 100;
                document.querySelectorAll('.multi-select-preset').forEach(btn => { btn.disabled = busy || selectedRows.length > 100; });
            } else {
                $('multi-select-mark').textContent = '';
                document.querySelectorAll('.multi-select-preset').forEach(btn => { btn.disabled = true; });
            }
        }
    }
    async function loadReport(operation, args) {
        if (!core.validMonth($('report-month').value)) { message('Choose the report month first.', true); $('report-month').focus(); return; }
        setBusy(true); message('Reading report', false, true);
        $('message').scrollIntoView?.({behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});
        try {
            await send(operation, { ...args, month: $('report-month').value });
            await chrome.storage.local.set({reccieMonthConfirmed:true});
            $('first-use-guide').hidden = true;
            showTiming(null); hasFreshReadySkipped = false;
            people(); render(); setDisclosureOpen($('source-details'), false);
            message(observed() ? 'Visited-campaign discovery finished. Review the coverage and results below.' : '');
            if (observed()) showTiming(tracker.lastCheckTiming);
        } catch (error) { message(error.message, true); }
        finally { setBusy(false); }
    }
    if ($('refresh-tracker')) $('refresh-tracker').addEventListener('click',()=>{if(busy)return;$('sheet-url').value=tracker?.source?.url||$('sheet-url').value;$('refresh-sheet').click();});
    $('refresh-sheet').addEventListener('click', async () => {
        try {
            core.sheetSource($('sheet-url').value);
            if (!core.validMonth($('report-month').value)) throw new Error('Choose the report month first.');
            const allowed = await chrome.permissions.request({ origins: ['https://docs.google.com/*'] });
            if (!allowed) throw new Error('Google access was not granted. You can import a CSV instead.');
            await loadReport('refresh', { url: $('sheet-url').value });
        } catch (error) { message(error.message, true); }
    });
    async function processCsvFile(file) {
        try {
            if (!file || busy) return;
            if (!file.name.toLowerCase().endsWith('.csv')) {
                message('Choose a CSV file to import.', true);
                return;
            }
            if (file.size > 5000000) { message('Choose a CSV smaller than 5 MB.', true); return; }
            setBusy(true);
            try { await loadReport('import', { csv: await file.text(), name: file.name }); }
            finally { setBusy(false); }
        } catch (error) { message(error.message, true); }
        finally { $('csv-file').value = ''; }
    }
    $('csv-file').addEventListener('change', async () => {
        await processCsvFile($('csv-file').files[0]);
    });
    const dropZone = $('csv-drop-zone');
    if (dropZone) {
        ['dragenter', 'dragover'].forEach(name => {
            dropZone.addEventListener(name, (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!busy) dropZone.classList.add('is-dragover');
            });
        });
        ['dragleave', 'drop'].forEach(name => {
            dropZone.addEventListener(name, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropZone.classList.remove('is-dragover');
            });
        });
        dropZone.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.remove('is-dragover');
            const file = e.dataTransfer?.files?.[0];
            if (file) await processCsvFile(file);
        });
    }
    window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); }, false);
    window.addEventListener('drop', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); }, false);
    $('tracker-mode-badge')?.addEventListener('click', () => {
        const checkbox = $('auto-mark-tracker');
        if (!checkbox || checkbox.disabled) return;
        if (!checkbox.checked && !manualWrites?.available()) { message('Connect the live Ops Reccie Tracker to enable Automatic Updates.'); return; }
        checkbox.checked = !checkbox.checked;
        checkbox.dispatchEvent(new Event('change'));
    });
    if ($('tracker-mode-badge')) attachStatusTooltip($('tracker-mode-badge'), 'Click to toggle Automatic Updates (automatically marks Yes in Google Sheet upon verification).');
    if ($('open-activity-log')) attachStatusTooltip($('open-activity-log'), 'Auto-save activity log');
    $('assignment').addEventListener('change', () => { people(); limit = 40; render(); savePreferences().catch(error => message(error.message, true)); });
    ['person','show-by','tracker-status'].forEach(id => $(id).addEventListener('change', () => { limit = 40; render(); savePreferences().catch(error => message(error.message, true)); }));
    $('search').addEventListener('input', () => { limit = 40; render(); savePreferences().catch(error => message(error.message, true)); });
    const prismaTooltips = {
        mismatch: 'Marked Yes in the Google Sheet, but not reconciled or buy unsuccessful in Prisma.',
        ready: 'Reconciled = Yes and Buy status = Successful in Prisma for the report month.',
        review: 'Requires review (e.g. buy not successful, unmapped placements, or check errors).',
        other_location: 'Prisma HTTP 403 because this row’s agency uses a different Prisma location login.'
    };
    statusInputs().forEach(input => {
        const label = input.closest('label');
        if (label && prismaTooltips[input.dataset.status]) {
            attachStatusTooltip(label, prismaTooltips[input.dataset.status]);
        }
        input.addEventListener('change', () => { limit = 40; render(); savePreferences().catch(error => message(error.message, true)); });
    });
    noteFilterInputs.forEach(input => {
        input.addEventListener('change', () => {
            if (input.checked) noteFilterInputs.forEach(other => { if (other !== input) other.checked = false; });
            limit = 40;
            render();
            savePreferences().catch(error => message(error.message, true));
        });
    });
    $('clear-filters').addEventListener('click', () => {
        [...statusInputs(), ...noteFilterInputs].forEach(input => { input.checked = false; });
        $('tracker-status').value = 'any'; $('search').value = ''; limit = 40; render(); savePreferences().catch(error => message(error.message, true));
    });
    $('report-month').addEventListener('change', () => { render(); if (tracker && tracker.month !== $('report-month').value) message('Read or import the report again to use this month.'); });
    $('forget-report').addEventListener('click', async () => {
        setBusy(true);
        try { await send('clear'); postVerifyBannerVisible = false; hasFreshReadySkipped = false; exitMultiSelect(); showTiming(null); people(); $('sheet-url').value = ''; render(); setDisclosureOpen($('source-details'), true); message('Local tracker data forgotten.'); }
        catch (error) { message(error.message, true); }
        finally { setBusy(false); }
    });
    async function isViewingOthers() {
        if (observed() || tracker?.source?.type !== 'google') return false;
        const assignment = $('assignment')?.value;
        const person = $('person')?.value?.trim().toLowerCase() || '';
        if (!person) return false;
        if (assignment === 'group' || person === '__all__') return true;
        try {
            const { reccieConfirmedWriterIdentity: email = '' } = await chrome.storage.local.get('reccieConfirmedWriterIdentity');
            if (!email) return false;
            const lowerEmail = email.trim().toLowerCase();
            const match = /^([a-z-]+)\.([a-z-]+)@/i.exec(lowerEmail);
            const selfNames = new Set([lowerEmail]);
            if (match) {
                selfNames.add(`${match[1]} ${match[2]}`.toLowerCase());
                selfNames.add(match[1].toLowerCase());
            }
            return !selfNames.has(person);
        } catch (_) { return false; }
    }
    async function verifyRows(methodId, explicitRows, options = {}) {
        if (busy || verifying || $('check-rows').disabled) return;
        verifying = true;
        cancelRequested = false;
        hasFreshReadySkipped = false;
        if ($('reverify-all')) $('reverify-all').hidden = true;
        setBusy(true);
        hideVerificationTooltip();
        hideStatusTooltip();
        const clickStarted = performance.now();
        const sheetSync = { attempted: false, skippedReason: null, ok: null, durationMs: 0, error: null };
        function syncReverifyAll() {
            if ($('reverify-all')) {
                const hasFresh = hasFreshReadySkipped && shownRows().some(r => !r.issue && tracker?.checks?.[r.sourceRow]?.state === 'ready');
                $('reverify-all').hidden = verifying || observed() || !hasFresh;
            }
        }
        function resetVerifyButton() {
            verifying = false;
            cancelRequested = false;
            $('check-rows').classList.remove('is-verifying', 'is-cancelling');
            $('check-rows').textContent = 'Verify Reccie Status';
            $('check-rows').setAttribute('aria-busy', 'false');
            if ($('stop-verify')) {
                $('stop-verify').hidden = true;
                $('stop-verify').disabled = true;
            }
            syncReverifyAll();
        }
        try {
            const key = core.trackerKey(mode, $('report-month').value);
            const saved = (await chrome.storage.local.get(key))[key];
            if (saved?.month === $('report-month').value && saved.revision !== tracker?.revision) {
                tracker = saved;
                people();
                render();
            }
            if (tracker?.source?.type === 'google' && tracker?.source?.url) {
                const importedAtMs = Math.max(Date.parse(tracker.importedAt || '') || 0, lastSheetCheckAt);
                if (importedAtMs) sheetSync.reportAgeMs = Math.max(0, Date.now() - importedAtMs);
                const sheetStale = !importedAtMs || (Date.now() - importedAtMs) >= SHEET_AUTO_SYNC_STALE_MS;
                if (sheetStale) {
                    sheetSync.attempted = true;
                    const syncStarted = performance.now();
                    $('check-rows').setAttribute('aria-busy', 'true');
                    $('check-rows').classList.add('is-verifying');
                    $('check-rows').innerHTML = '<span class="button-spinner" aria-hidden="true"></span><span>Syncing sheet</span>';
                    try {
                        await send('refresh', { url: tracker.source.url, month: $('report-month').value, preserveChecks: true, skipIfUnchanged: true }, sheetSync);
                        lastSheetCheckAt = Date.now();
                        sheetSync.ok = true;
                        sheetSync.durationMs = Math.round(performance.now() - syncStarted);
                        people();
                        render();
                    } catch (refreshError) {
                        sheetSync.ok = false;
                        sheetSync.durationMs = Math.round(performance.now() - syncStarted);
                        sheetSync.error = refreshError.message;
                        if (!cancelRequested) message(`Google Sheet sync failed: ${refreshError.message}. Checking cached rows…`, true);
                    }
                    if (cancelRequested) {
                        resetVerifyButton();
                        setBusy(false);
                        message('Verification stopped.');
                        return;
                    }
                } else {
                    sheetSync.skippedReason = 'fresh';
                }
            } else {
                sheetSync.skippedReason = tracker?.source?.type || 'none';
            }
        } catch(error) {
            resetVerifyButton();
            setBusy(false);
            message(error.message, true);
            return;
        }
        const selected = Array.isArray(explicitRows) && explicitRows.length ? explicitRows : shownRows();
        if(!selected.length){
            resetVerifyButton();
            setBusy(false);
            message('The saved report is up to date. No rows currently match these filters. Clear filters to see your assignments.');
            return;
        }
        let rowsToVerify = selected, skippedFreshCount = 0, skippedFreshCampaigns = 0;
        if (!options?.forceAll && !explicitRows && !methodId) {
            const nowMs = Date.now();
            const campaignMap = new Map();
            selected.forEach(row => {
                const k = `${row.campaignId}/${row.month}`;
                if (!campaignMap.has(k)) campaignMap.set(k, []);
                campaignMap.get(k).push(row);
            });
            const remaining = [];
            for (const group of campaignMap.values()) {
                const allFreshReady = group.every(row => {
                    if (row.issue) return false;
                    const check = tracker?.checks?.[row.sourceRow];
                    const age = nowMs - Date.parse(check?.checkedAt || '');
                    return check?.state === 'ready' && Number.isFinite(age) && age >= 0 && age < FRESH_READY_MS;
                });
                if (allFreshReady) {
                    skippedFreshCampaigns++;
                    skippedFreshCount += group.length;
                } else {
                    remaining.push(...group);
                }
            }
            rowsToVerify = remaining;
            if (skippedFreshCount > 0) hasFreshReadySkipped = true;
            if (!rowsToVerify.length) {
                resetVerifyButton();
                setBusy(false);
                renderContent();
                message(`All ${counted(skippedFreshCampaigns, 'campaign')} verified ready within the last 10 minutes.`);
                return;
            }
        }
        const useSharedCache = !options?.forceAll && await isViewingOthers();
        const method = core.verificationMethod(methodId);
        const revision = tracker?.revision;
        const selectedCount = rowCount(rowsToVerify);
        const batches = [];
        const groups = new Map();
        rowsToVerify.forEach(row=>{const key=`${row.campaignId}/${row.month}`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row.sourceRow);});
        let batch=[],campaigns=0;
        function finishBatch(){if(!batch.length)return;batches.push(batch);batch=[];campaigns=0;}
        for (const ids of groups.values()) {
            for (let offset=0;offset<ids.length;offset+=method.maxRows) {
                const part=ids.slice(offset,offset+method.maxRows);
                if(batch.length&&(campaigns>=method.maxCampaigns||batch.length+part.length>method.maxRows))finishBatch();
                batch.push(...part);campaigns++;
            }
        }
        finishBatch();
        const started = performance.now();
        const timing = { diagnosticsVersion:2, extensionVersion:chrome.runtime.getManifest?.()?.version, build:window.buildInfo,
            chromeMajor:navigator.userAgent.match(/\bChrome\/(\d+)/)?.[1], method, methodConfirmed: false, selection: { mode, source: tracker?.source?.type, trackerRevision: revision, reportMonth: tracker?.month,
            person: $('person').value, assignment: $('assignment').value, showBy: $('show-by').value, trackerStatus: $('tracker-status').value, statuses: selectedStatuses(), noteFilter: selectedNoteFilter(), search: $('search').value,
            rowIds: rowsToVerify.map(row => row.sourceRow).sort((a,b) => a-b) },
            startedAt: new Date().toISOString(), sheetSync, selectedRows: rowsToVerify.length, ...(skippedFreshCampaigns ? { skippedFreshCampaigns, skippedFreshRows: skippedFreshCount } : {}),
            plannedBatches: batches.length, completedBatches: 0, totalMs: 0, totalWithSheetSyncMs: 0, requests: 0,
            concurrency: method.concurrency, cacheHits: 0, retries: 0, outcome: 'running', batches: [], batchRoundTrips:[], trackerUpdates: [] };
        showTiming(null);
        setBusy(true);
        $('check-rows').setAttribute('aria-busy', 'true');
        $('rows').setAttribute('aria-busy', 'true');
        $('check-rows').classList.add('is-verifying');
        try {
            for (let i = 0; i < batches.length; i++) {
                if (cancelRequested) break;
                const batchLabel = batches.length > 1
                    ? `Verifying batch ${i + 1} of ${batches.length} (${batches[i].length} rows)`
                    : `Verifying ${batches[i].length} ${batches[i].length === 1 ? 'row' : 'rows'}`;
                $('check-rows').innerHTML = `<span class="button-spinner" aria-hidden="true"></span><span>${batchLabel}</span>`;
                message(`Verifying filtered rows · ${batches[i].length} ${batches[i].length === 1 ? 'row' : 'rows'} · ${method.concurrency} campaigns at once${batches.length > 1 ? ` · batch ${i + 1} of ${batches.length}` : ''}`, false, true);
                const sentAt = performance.now();
                const batchTiming = {batch:i+1, rows:batches[i].length};
                timing.batchRoundTrips.push(batchTiming);
                try { await send('check', {revision:tracker.revision, rowIds:batches[i], method:method.id, ...(useSharedCache ? {useSharedCache:true} : {})}); }
                finally { batchTiming.messageMs = Math.round(performance.now() - sentAt); }
                const renderStarted = performance.now();
                render();
                batchTiming.renderCallMs = Math.round(performance.now() - renderStarted);
                if(tracker.lastAutoUpdate)timing.trackerUpdates.push(tracker.lastAutoUpdate);
                timing.completedBatches++;
                if (tracker.lastCheckTiming) {
                    timing.batches.push(tracker.lastCheckTiming);
                    timing.requests += tracker.lastCheckTiming.campaignsDetail.reduce((sum, item) => sum + item.requests.length, 0);
                    timing.retries += tracker.lastCheckTiming.retries || 0;
                    timing.cacheHits += tracker.lastCheckTiming.cacheHits || 0;
                }
                timing.methodConfirmed = tracker.lastCheckTiming?.method?.id === method.id && tracker.lastCheckTiming?.concurrency === method.concurrency;
                if (!timing.methodConfirmed) throw new Error('The background did not confirm this method. Reload Ops Toolshed and reopen Reccies before comparing timings.');
                if (cancelRequested) break;
            }
            if (cancelRequested) {
                timing.outcome = 'cancelled';
                const checkedRows = batches.slice(0, timing.completedBatches).reduce((sum, item) => sum + item.length, 0);
                message(timing.completedBatches
                    ? `Verification stopped after ${timing.completedBatches} of ${batches.length} batches (${checkedRows} ${checkedRows === 1 ? 'row' : 'rows'} checked).`
                    : 'Verification stopped.');
            } else {
                timing.outcome = 'completed';
                const automaticSaved=timing.trackerUpdates.reduce((sum,item)=>sum+item.saved,0);
                const automaticPending=timing.trackerUpdates.some(item=>item.pending);
                const automaticError=timing.trackerUpdates.find(item=>item.error)?.error;
                pendingTrackerSave = automaticPending;
                postVerifyBannerVisible = true;
                renderContent();
                const failed = timing.batches.flatMap(item => item.campaignsDetail).filter(item => item.outcome === 'error').length;
                timing.failedCampaigns = failed;
                const duration = `${((performance.now() - started) / 1000).toFixed(1)}s`;
                const checkedSummary = `${selectedCount} checked${skippedFreshCount ? ` · ${skippedFreshCount} already verified` : ''}`;
                const updatesSummary = timing.trackerUpdates.length && automaticSaved ? ` · ${automaticSaved} marked Yes` : '';
                const failSummary = failed ? ` · ${failed} failed` : '';
                const saveError = automaticError ? ` Automatic update failed: ${automaticError}` : '';
                const pending = automaticPending ? ' Tracker save pending. Refresh before retrying.' : '';
                message(`Check finished in ${duration} · ${checkedSummary}${updatesSummary}${failSummary}.${saveError}${pending}`, Boolean(automaticError));
            }
        } catch (error) { timing.outcome = 'interrupted'; message(error.message, true); }
        finally {
            resetVerifyButton();
            $('rows').setAttribute('aria-busy', 'false');
            timing.totalMs = Math.round(performance.now() - started);
            timing.totalWithSheetSyncMs = Math.round(performance.now() - clickStarted);
            timing.performanceSummary = summarizeVerification(timing.batches);
            showTiming(timing);
            setBusy(false);
            try { await chrome.storage.local.set({ [storageKey('timing')]: { revision: tracker?.revision, report: timing } }); }
            catch (_) { /* A diagnostics persistence failure must not hide check results. */ }
        }
    }
    function restorePreferences(prefs = {}) {
            $('search').value=typeof prefs.search==='string'?prefs.search:'';
            $('assignment').value = ['ops','buyer','group'].includes(prefs.assignment) ? prefs.assignment : 'ops';
            const legacyStatuses = ['outstanding','reconciled','mismatch','ready','review'];
            $('show-by').value = ['dnumber','campaign'].includes(prefs.showBy) ? prefs.showBy : prefs.view === 'campaigns' ? 'campaign' : 'dnumber';
            const previousStatuses = Array.isArray(prefs.statuses) ? prefs.statuses : legacyStatuses.includes(prefs.view) ? [prefs.view] : [];
            const bothTrackerStatuses = previousStatuses.includes('outstanding') && previousStatuses.includes('reconciled');
            const legacyTracker = bothTrackerStatuses ? 'any' : previousStatuses.includes('outstanding') ? 'outstanding' : previousStatuses.includes('reconciled') ? 'reconciled' : 'any';
            $('tracker-status').value = ['any','outstanding','reconciled'].includes(prefs.trackerStatus) ? prefs.trackerStatus : legacyTracker;
            const statuses = !prefs.trackerStatus && bothTrackerStatuses ? [] : previousStatuses;
            statusInputs().forEach(input => { input.checked = statuses.includes(input.dataset.status); });
            noteFilterInputs.forEach(input => { input.checked = input.dataset.noteFilter === prefs.noteFilter; });
        if (observed()) { $('tracker-status').value='any'; statusInputs().find(input=>input.dataset.status==='mismatch').checked=false; }
    }
    function updateModeBadge() {
        const badge = $('tracker-mode-badge');
        if (!badge) return;
        const available = manualWrites?.available();
        const autoUpdates = $('auto-mark-tracker')?.checked === true;
        if (!available) {
            badge.textContent = 'Read only';
            badge.classList.remove('is-automatic');
        } else if (autoUpdates) {
            badge.textContent = 'Automatic Updates';
            badge.classList.add('is-automatic');
        } else {
            badge.textContent = 'Manual Mode';
            badge.classList.remove('is-automatic');
        }
    }
    function renderMode() {
        hideVerificationTooltip();
        const noticeContext = `${mode}/${tracker?.source?.type}/${tracker?.month}`;
        if (noticeContext !== automationNoticeContext) {
            automationNoticeContext = noticeContext;
            if (currentAutomationResult?.kind === 'missing-main-booking') showAutomationResult(currentAutomationResult);
        }
        const automatic = observed();
        const person=$('person').value;
        $('all-names-hint').hidden=automatic || person!=='__all__';
        $('reccies-title').textContent=person==='__all__'&&!automatic?'All Reccies':person&&!automatic?`${person}’s ${$('assignment').value==='group'?'Group ':''}Reccies`:'My Reccies';
        const asOf=tracker?.importedAt?`Tracker as of ${new Date(tracker.importedAt).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`:'';
        $('reccie-progress-asof').textContent=asOf;
        $('reccie-results-asof').textContent=asOf;
        $('reccie-results-asof').hidden=!asOf;
        $('reccie-progress-month').textContent=tracker?.month?new Date(tracker.month+'-01T12:00:00').toLocaleDateString('en-GB',{month:'long',year:'numeric'}):'';
        document.querySelector('header .intro').textContent = automatic ? 'Placements from visited campaigns, checked against Prisma. The spreadsheet stays unchanged.' : 'Your Reccie Tracker rows, checked against Prisma. Preview and confirm any tracker updates.';
        updateModeBadge();
        $('mode-description').textContent = mode === 'main' ? 'Monthly tracker assignments.' : mode === 'early' ? `Early Reccie report for ${core.currentMonth()}. Current-month dates determine whether the tab can be used.` : `Uses the same saved visits as Campaign History. Refresh queries Prisma for current-month D numbers in campaigns visited this month, even if you have not opened each placement. Keep campaign visit logging enabled. A visit does not establish who booked the placements.`;
        if ($('refresh-tracker')) $('refresh-tracker').hidden = tracker?.source?.type!=='google'||automatic;
        if ($('progress-scope')) $('progress-scope').hidden=automatic;
        $('sheet-connection').hidden = mode === 'automatic';
        $('source-details').hidden = mode === 'automatic';
        $('report-loaded-badge').hidden = !tracker || automatic;
        const textSpan = $('report-loaded-text') || $('report-loaded-badge');
        if (tracker && textSpan) {
            if (tracker.source?.type === 'google' && tracker.importedAt) {
                textSpan.textContent = formatSyncTimestamp(tracker.importedAt);
            } else if (tracker.source?.type === 'csv') {
                textSpan.textContent = 'Report loaded · CSV snapshot';
            } else {
                textSpan.textContent = 'Report loaded';
            }
        }
        $('forget-report').disabled = busy || !tracker;
        $('discover-campaigns').hidden = mode === 'main';
        $('discover-campaigns').textContent = mode === 'early' ? 'Use visited campaigns fallback' : 'Refresh placements from visited campaigns';
        const hasLoaded = Boolean(tracker);
        $('month-default-hint').hidden = hasLoaded || mode !== 'main';
        $('first-use-guide').hidden = hasLoaded || mode !== 'main';
        if ($('sheet-hint')) {
            $('sheet-hint').hidden = hasLoaded;
            $('sheet-hint').textContent = mode === 'early' ? 'Open the Early Reccie report tab before copying its URL.' : 'Open the Reccie report tab before copying its URL.';
        }
        $('verification-scope').textContent = `Checks Prisma for ${$('report-month').value || 'the report month you choose'} on rows matching your current filters, including rows below “Show more”.`;
        $('month-hint').textContent = mode === 'main' ? 'Applies to every row' : 'Current month only';
        $('assignment-fields').hidden = automatic;
        $('tracker-status-control').hidden = automatic;
        statusInputs().find(input=>input.dataset.status==='mismatch').closest('label').hidden=automatic;
        noteFilterInputs.forEach(input => { input.closest('label').hidden = automatic; });
        if (automatic) { $('tracker-status').value='any'; statusInputs().find(input=>input.dataset.status==='mismatch').checked=false; }
        $('filter-hint').textContent = automatic ? 'Any selected Prisma status matches. Nothing ticked shows all discovered placements, including failed checks.' : 'The note filter combines with tracker status and any selected Prisma status. With no Prisma status selected, unchecked rows are included.';
        const source=tracker?.source;
        $('coverage-details').hidden = !source || (!automatic && mode !== 'early');
        const coverage=$('coverage-issues'); coverage.replaceChildren();
        if (source?.issues?.length || source?.limited || source?.fallback) setDisclosureOpen($('coverage-details'), true);
        if (source && automatic) {
            if (source.fallback) coverage.append(text('p', `Early Recs fallback: ${source.fallbackReason}`));
            coverage.append(text('p', `${tracker.rows.length} current-month placements found.`));
            if (!tracker.rows.length && source.successfulCampaigns) coverage.append(text('p', 'Prisma returned no eligible current-month D numbers from the successfully checked campaigns. Use Main Tracker for the previous month’s reconciliation report.'));
            coverage.append(text('p', `${source.successfulCampaigns || 0} campaigns checked of ${source.attemptedCampaigns || 0} attempted; ${source.eligibleCampaigns || 0} eligible visited campaigns.${source.limited ? ' Limited to the 50 most recently visited campaigns.' : ''}`));
            (source.issues || []).forEach(issue=>coverage.append(text('p', `${issue.campaignId}: ${issue.message}`)));
            if (!source.eligibleCampaigns) coverage.append(text('p','No eligible visits recorded this month. Enable campaign visit logging in Settings, open a campaign in Prisma, then select Refresh placements from visited campaigns.'));
        } else if (source && mode === 'early') coverage.append(text('p', `${source.excludedRows || 0} rows excluded from other months; ${source.ambiguousRows || 0} dates need attention. Blank dates inherit the month only when dated rows consistently establish it.`));
    }
    document.querySelectorAll('[name=mode]').forEach(input=>input.addEventListener('change', async()=>{
        if (!input.checked || busy) return;
        const previousMode=mode;
        setBusy(true);
        try {
            await savePreferences();
            if (previousMode === 'main') mainMonth=$('report-month').value;
            const mainSource=tracker?.source?.url || $('sheet-url').value;
            mode=input.value;
            await chrome.storage.local.set({reccieViewMode:mode});
            $('report-month').value=mode === 'main' ? mainMonth : core.currentMonth();
            await send('load',{mode,month:$('report-month').value});
            const stored=await chrome.storage.local.get([storageKey('preferences'),storageKey('timing')]);
            restorePreferences(stored[storageKey('preferences')]);
            people(stored[storageKey('preferences')]?.person);
            $('sheet-url').value=tracker?.source?.url || mainSource;
            limit=40; postVerifyBannerVisible = false; hasFreshReadySkipped = false; exitMultiSelect(); showTiming(stored[storageKey('timing')]?.revision === tracker?.revision ? stored[storageKey('timing')]?.report : tracker?.lastCheckTiming);
            render(); message('');
        } catch(error) { tracker=null; showTiming(null); render(); message(error.message,true); }
        finally { setBusy(false); }
    }));
    $('discover-campaigns').addEventListener('click', async()=>{
        setBusy(true); message('Discovering current-month placements from visited campaigns',false,true);
        try { await send('discover'); showTiming(tracker.lastCheckTiming); people(); render(); message('Discovery finished. Review campaign coverage and individual results. The spreadsheet was not changed.'); }
        catch(error) {message(error.message,true);}
        finally {setBusy(false);}
    });
    $('check-rows').addEventListener('click', () => verifyRows());
    $('reverify-all')?.addEventListener('click', () => verifyRows(undefined, null, { forceAll: true }));
    chrome.runtime?.onMessage?.addListener?.(msg => {
        if (msg?.action !== 'reccieVerifyProgress' || !verifying || !tracker || msg.revision !== tracker.revision) return;
        if (msg.partialResults && typeof msg.partialResults === 'object') {
            tracker.checks = { ...(tracker.checks || {}), ...msg.partialResults };
            renderContent();
        }
        if (Number.isInteger(msg.completedCampaigns) && Number.isInteger(msg.totalCampaigns)) {
            const label = $('check-rows')?.querySelector('span:last-child');
            if (label) label.textContent = `Verifying ${msg.completedCampaigns} of ${msg.totalCampaigns} campaigns`;
        }
    });
    $('stop-verify')?.addEventListener('click', () => {
        if (!verifying || cancelRequested) return;
        cancelRequested = true;
        $('stop-verify').disabled = true;
        $('check-rows').innerHTML = '<span class="button-spinner" aria-hidden="true"></span><span>Stopping</span>';
        message('Stopping verification after current step…', false, true);
    });
    $('retry-failed-rows')?.addEventListener('click', () => {
        const failed = shownRows().filter(r => !r.issue && tracker?.checks?.[r.sourceRow]?.state === 'error');
        if (failed.length) void verifyRows(undefined, failed, { forceAll: true });
    });
    $('post-verify-mark')?.addEventListener('click', () => manualWrites?.markYes(readyToMarkRows().slice(0, 100)));
    $('post-verify-dismiss')?.addEventListener('click', () => { postVerifyBannerVisible = false; renderContent(); });
    $('open-all-campaigns').addEventListener('click', async () => {
        const urls = campaignUrls(shownRows());
        openingCampaigns = true;
        $('open-all-campaigns').disabled = true;
        try {
            const results = await Promise.allSettled(urls.map(async url => chrome.tabs.create({ url, active: false })));
            const failed = results.filter(result => result.status === 'rejected').length;
            if (failed) message(`Could not open ${failed} of ${counted(urls.length, 'campaign')} in Prisma.`, true);
        } finally {
            openingCampaigns = false;
            $('open-all-campaigns').disabled = busy;
        }
    });
    $('toggle-multi-select')?.addEventListener('click', () => {
        if (multiSelectMode) exitMultiSelect();
        else multiSelectMode = true;
        syncMultiSelectUi();
    });
    $('select-ready-rows')?.addEventListener('click', () => {
        readyToMarkRows().slice(0, 100).forEach(r => selectedSourceRows.add(r.sourceRow));
        syncMultiSelectUi();
    });
    $('multi-select-clear')?.addEventListener('click', () => { selectedSourceRows.clear(); syncMultiSelectUi(); });
    $('multi-select-mark')?.addEventListener('click', () => manualWrites?.markYes(shownRows().filter(r => selectedSourceRows.has(r.sourceRow))));
    $('multi-select-note')?.addEventListener('click', () => manualWrites?.editNotes(shownRows().filter(r => selectedSourceRows.has(r.sourceRow))));
    document.querySelectorAll('.multi-select-preset').forEach(btn => {
        btn.addEventListener('click', () => manualWrites?.quickNote(shownRows().filter(r => selectedSourceRows.has(r.sourceRow)), btn.dataset.preset));
    });
    $('export-list')?.addEventListener('click', event => {
        event.stopPropagation();
        if (busy) return;
        const menu = $('export-menu');
        const toggle = $('export-list');
        if (!menu || !toggle) return;
        const open = menu.hidden;
        menu.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
    });
    $('export-copy-list')?.addEventListener('click', async () => {
        const rows = shownRows();
        closeExportMenu();
        if (!rows.length) return;
        const copyText = formatCampaignListText(rows);
        try {
            await navigator.clipboard.writeText(copyText);
            showToast(`Copied campaign list (${counted(campaignGroups(rows).length, 'campaign')})`);
        } catch (error) {
            showToast(error?.message || 'Unable to copy campaign list.', true);
        }
    });
    $('export-excel-file')?.addEventListener('click', () => {
        const rows = shownRows();
        closeExportMenu();
        if (!rows.length) return;
        const monthSlug = tracker?.month || $('report-month')?.value || 'export';
        downloadCsv(`reccies-${monthSlug}.csv`, buildShownCsv(rows));
        showToast(`Exported ${counted(rows.length, 'D number')}`);
    });
    document.addEventListener('click', event => {
        const controls = $('export-controls');
        const menu = $('export-menu');
        if (controls && menu && !menu.hidden && !controls.contains(event.target)) closeExportMenu();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && $('export-menu') && !$('export-menu').hidden) {
            closeExportMenu(true);
            return;
        }
        if (event.key === 'Escape' && multiSelectMode && !document.querySelector('dialog[open]')) {
            exitMultiSelect();
            syncMultiSelectUi();
        }
    });
    $('test-google-connection').addEventListener('click', async () => {
        const button = $('test-google-connection'), output = $('google-connection-result');
        button.disabled = true;
        output.textContent = 'Testing Google connection…';
        try {
            const allowed = await chrome.permissions.request({origins:['https://script.google.com/*','https://script.googleusercontent.com/*']});
            if (!allowed) throw new Error('Google script access was not granted.');
            const response = await chrome.runtime.sendMessage({action:'reccies',operation:'testGoogleConnection'});
            if (response?.status !== 'success' || !response.connection) throw new Error(response?.message || 'Reload Ops Toolshed before running this test.');
            output.textContent = JSON.stringify(response.connection, null, 2);
        } catch (error) { output.textContent = error.message; }
        finally { button.disabled = false; }
    });
    let toastTimer = null, toastHideTimer = null;
    function showToast(text, isError = false) {
        let toast = $('reccies-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'reccies-toast';
            toast.className = 'reccies-toast';
            toast.setAttribute('role', 'status');
            toast.setAttribute('aria-live', 'polite');
            document.body.appendChild(toast);
        }
        clearTimeout(toastTimer);
        clearTimeout(toastHideTimer);
        toast.textContent = text;
        toast.classList.toggle('is-error', isError);
        toast.hidden = false;
        void toast.offsetWidth;
        toast.classList.remove('is-hiding');
        toast.classList.add('is-visible');

        toastTimer = setTimeout(() => {
            toast.classList.remove('is-visible');
            toast.classList.add('is-hiding');
            toastHideTimer = setTimeout(() => {
                toast.classList.remove('is-hiding');
                toast.hidden = true;
            }, 300);
        }, 3000);
    }
    function syncAutomationInputs(value = {}) {
        for (const [id, key] of [['auto-mark-tracker','autoMark'],['verify-after-financial','afterFinancial'],['auto-clear-comments','clearCommentsOnMarkYes'],['auto-cover','autoCover'],['auto-cover-assign','assignCover']]) {
            if ($(id)) $(id).checked = value?.[key] === true;
        }
        if ($('background-sync')) $('background-sync').checked = value?.backgroundSync !== false;
    }
    for(const [id,key] of [['auto-mark-tracker','autoMark'],['verify-after-financial','afterFinancial'],['auto-clear-comments','clearCommentsOnMarkYes'],['auto-cover','autoCover'],['auto-cover-assign','assignCover'],['background-sync','backgroundSync']]){
        $(id).addEventListener('change',async()=>{
            const enabled=$(id).checked;$(id).disabled=true;
            updateModeBadge();
            try{
                if(enabled&&key==='autoMark'&&!await chrome.permissions.request({origins:['https://script.google.com/*','https://script.googleusercontent.com/*']})){ $(id).checked=false; updateModeBadge(); throw Error('Google script access was not granted.'); }
                const settings=(await chrome.storage.local.get('reccieAutomation')).reccieAutomation||{};
                settings[key]=enabled;await chrome.storage.local.set({reccieAutomation:settings});
                const msg = enabled ? 'Enabled for this Chrome profile.' : 'Setting switched off.';
                $('automation-status').textContent = msg;
                showToast(msg);
                setTimeout(() => {
                    const el = $('automation-status');
                    if (el && (el.textContent.includes('Chrome profile') || el.textContent.includes('switched off'))) el.textContent = '';
                }, 4000);
            }catch(error){$(id).checked=!enabled;$('automation-status').textContent=error.message;showToast(error.message, true);}
            finally{$(id).disabled=false;updateModeBadge();}
        });
    }
    $('show-progress-bars').addEventListener('change', async()=>{
        const enabled=$('show-progress-bars').checked;
        try { await chrome.storage.local.set({reccieProgressBarsEnabled:enabled}); renderProgressBars(); showToast(enabled ? 'Progress bars enabled.' : 'Progress bars hidden.'); }
        catch(error) { $('show-progress-bars').checked=!enabled; renderProgressBars(); message(error.message,true); showToast(error.message, true); }
    });
    $('show-team-workload')?.addEventListener('change', async()=>{
        const enabled=$('show-team-workload').checked;
        try { await chrome.storage.local.set({reccieTeamWorkloadEnabled:enabled}); renderProgressBars(); showToast(enabled ? 'Team workload summary enabled.' : 'Team workload summary hidden.'); }
        catch(error) { $('show-team-workload').checked=!enabled; renderProgressBars(); message(error.message,true); showToast(error.message, true); }
    });
    let dismissedAutomationResult = null, currentAutomationResult = null, automationResultVersion = 0, noticeTimer = null;
    let automationNoticeContext, scheduledNoticeTimer;
    let financialJobs = {}, financialJobsChanged = false;
    const automationResultKey = result => JSON.stringify(result);
    const isQueueNotice = result => result?.state === 'scheduled' || result?.state === 'waiting';
    function hasQueuedJob(result) {
        return Number.isFinite(result.due) && Object.values(financialJobs).some(job =>
            job.campaignId === result.campaignId && job.due === result.due &&
            (!result.months || result.months.includes(job.month)));
    }
    function isAutoSavingNow() {
        if (currentAutomationResult?.state !== 'saving') return false;
        const lastAutoAt = tracker?.lastAutoUpdate?.at || '';
        return !lastAutoAt || lastAutoAt < (currentAutomationResult.at || '');
    }
    function inFlightAutoSaveSet() {
        if (!isAutoSavingNow()) return new Set();
        if (currentAutomationResult.mode && currentAutomationResult.mode !== mode) return new Set();
        if (currentAutomationResult.month && currentAutomationResult.month !== $('report-month').value) return new Set();
        return new Set(Array.isArray(currentAutomationResult.rowIds) ? currentAutomationResult.rowIds : []);
    }
    function createAutoIcon(kind) {
        const icon = document.createElement('span');
        icon.className = 'reccies-auto-icon';
        icon.setAttribute('aria-hidden', 'true');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('fill', 'none');
        const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        ring.setAttribute('cx', '8');
        ring.setAttribute('cy', '8');
        ring.setAttribute('r', '6.2');
        ring.setAttribute('stroke', 'currentColor');
        ring.setAttribute('stroke-opacity', '0.28');
        ring.setAttribute('stroke-width', '1.8');
        svg.append(ring);
        if (kind === 'check') {
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', 'M5.1 8.2L7.1 10.2L11 5.9');
            path.setAttribute('stroke', 'currentColor');
            path.setAttribute('stroke-width', '1.8');
            path.setAttribute('stroke-linecap', 'round');
            path.setAttribute('stroke-linejoin', 'round');
            svg.append(path);
        } else {
            const stem = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            stem.setAttribute('d', 'M8 4.8v3.7');
            stem.setAttribute('stroke', 'currentColor');
            stem.setAttribute('stroke-width', '1.8');
            stem.setAttribute('stroke-linecap', 'round');
            const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            dot.setAttribute('cx', '8');
            dot.setAttribute('cy', '11.1');
            dot.setAttribute('r', '0.95');
            dot.setAttribute('fill', 'currentColor');
            svg.append(stem, dot);
        }
        icon.append(svg);
        return icon;
    }
    function resolveAutoBannerNotice() {
        const instantSaving = instantBannerOverride?.state === 'saving';
        if (isAutoSavingNow() || instantSaving) {
            const rowCount = !instantSaving && Array.isArray(currentAutomationResult?.rowIds) ? currentAutomationResult.rowIds.length : (Number(instantBannerOverride?.count) || 0);
            const fullText = instantSaving
                ? (instantBannerOverride.text || 'Saving to the tracker...')
                : (rowCount ? `Auto-saving ${rowCount} ${rowCount === 1 ? 'D number' : 'D numbers'}...` : (currentAutomationResult.message || 'Auto-saving to the tracker...'));
            const dockText = rowCount ? `Saving ${rowCount} ${rowCount === 1 ? 'D number' : 'D numbers'}...` : 'Saving...';
            const rowsMap = new Map((tracker?.rows || []).map(r => [r.sourceRow, r.dNumber]));
            const dNumbers = instantSaving
                ? (Array.isArray(instantBannerOverride?.dNumbers) ? instantBannerOverride.dNumbers : [])
                : (Array.isArray(currentAutomationResult?.rowIds) ? currentAutomationResult.rowIds.map(id => rowsMap.get(id)).filter(Boolean).slice(0, 20) : []);
            return {
                at: (instantSaving ? instantBannerOverride.at : currentAutomationResult?.at) || new Date().toISOString(),
                kind: 'saving',
                tone: 'pink',
                fullText,
                dockText,
                dismissible: false,
                trigger: instantSaving ? 'Manual Mark Yes' : 'Automatic save',
                campaignId: currentAutomationResult?.campaignId || '',
                dNumbers,
                status: 'Saving...',
                detail: fullText
            };
        }
        const candidates = [];
        const lastAuto = tracker?.lastAutoUpdate;
        if (lastAuto?.at && (lastAuto.saved > 0 || lastAuto.confirmed > 0 || lastAuto.pending > 0 || lastAuto.error)) {
            const isErr = Boolean(lastAuto.error || lastAuto.pending > 0);
            const confirmedCount = lastAuto.saved > 0 ? lastAuto.saved : (Number(lastAuto.confirmed) || 0);
            const fullText = lastAuto.error
                || (lastAuto.pending > 0
                    ? 'Auto-save is still pending confirmation.'
                    : lastAuto.saved > 0
                        ? `Auto-saved ${lastAuto.saved} ${lastAuto.saved === 1 ? 'D number' : 'D numbers'} to Yes`
                        : `Confirmed ${confirmedCount} ${confirmedCount === 1 ? 'D number' : 'D numbers'} Yes in tracker`);
            const dockText = lastAuto.error
                ? 'Needs attention'
                : lastAuto.pending > 0
                    ? 'Pending confirmation'
                    : (confirmedCount ? `${confirmedCount} ${confirmedCount === 1 ? 'D#' : 'D#s'} Saved` : 'Confirmed Yes');
            candidates.push({
                at: lastAuto.at,
                kind: isErr ? 'error' : 'complete',
                tone: isErr ? 'amber' : 'green',
                fullText,
                dockText,
                dismissible: true,
                trigger: 'Automatic update',
                campaignId: lastAuto.campaignId || '',
                dNumbers: Array.isArray(lastAuto.dNumbers) ? lastAuto.dNumbers : [],
                status: lastAuto.error ? 'Update failed' : lastAuto.pending > 0 ? 'Pending confirmation' : (lastAuto.saved > 0 ? `Saved ${lastAuto.saved} Yes` : 'Confirmed Yes'),
                detail: fullText
            });
        }
        if (currentAutomationResult?.at && currentAutomationResult.state === 'error') {
            const msg = currentAutomationResult.message || 'Auto-save encountered an error.';
            candidates.push({
                at: currentAutomationResult.at,
                kind: 'error',
                tone: 'amber',
                fullText: msg,
                dockText: 'Needs attention',
                dismissible: true,
                trigger: 'Background check',
                campaignId: currentAutomationResult.campaignId || '',
                dNumbers: [],
                status: 'Needs attention',
                detail: msg
            });
        }
        if (instantBannerOverride?.at && ['complete', 'error'].includes(instantBannerOverride.state)) {
            const isErr = instantBannerOverride.state === 'error';
            const savedCount = Number(instantBannerOverride.saved) || 0;
            candidates.push({
                at: instantBannerOverride.at,
                kind: isErr ? 'error' : 'complete',
                tone: isErr ? 'amber' : 'green',
                fullText: instantBannerOverride.text,
                dockText: isErr ? 'Needs attention' : (savedCount ? `${savedCount} ${savedCount === 1 ? 'D#' : 'D#s'} Saved` : 'Confirmed Yes'),
                dismissible: true,
                trigger: 'Manual Mark Yes',
                campaignId: instantBannerOverride.campaignId || '',
                dNumbers: Array.isArray(instantBannerOverride.dNumbers) ? instantBannerOverride.dNumbers : [],
                status: isErr ? 'Needs review' : 'Saved Yes',
                detail: instantBannerOverride.text
            });
        }
        candidates.sort((a, b) => String(b.at).localeCompare(String(a.at)));
        const notice = candidates[0] || null;
        if (!notice || notice.at === dismissedAutoBannerAt) return null;
        return notice;
    }
    function applyAutoBannerNodes(banner, notice, merged) {
        const content = document.createElement('span');
        content.className = 'reccies-auto-content';
        if (notice.kind === 'saving') {
            const spinner = document.createElement('span');
            spinner.className = 'reccies-auto-spinner';
            spinner.setAttribute('aria-hidden', 'true');
            content.append(spinner);
        } else {
            content.append(createAutoIcon(notice.kind === 'error' ? 'alert' : 'check'));
        }
        const textEl = document.createElement('span');
        textEl.className = 'reccies-auto-text';
        textEl.textContent = merged ? notice.dockText : notice.fullText;
        content.append(textEl);
        if (notice.dismissible) {
            const dismiss = document.createElement('button');
            dismiss.type = 'button';
            dismiss.className = 'reccies-auto-dismiss';
            dismiss.setAttribute('aria-label', 'Dismiss auto-save notice');
            dismiss.textContent = '×';
            dismiss.addEventListener('click', event => {
                event.stopPropagation();
                dismissedAutoBannerAt = notice.at;
                autoBannerNotice = null;
                cancelAutoDockFlight();
                autoBannerMerged = false;
                $('reccies-auto-dock')?.closest('.checkbar-verify-row')?.classList.remove('is-merged');
                if ($('reccies-auto-dock')) { $('reccies-auto-dock').hidden = true; $('reccies-auto-dock').style.width = ''; }
                document.body.append(banner);
                banner.hidden = true;
                banner.className = 'reccies-auto-banner is-floating';
                banner.replaceChildren();
                closeActivityLog();
            });
            banner.replaceChildren(content, dismiss);
        } else {
            banner.replaceChildren(content);
        }
        const cls = notice.kind === 'saving' ? 'is-saving' : notice.kind === 'error' ? 'is-error' : 'is-complete';
        banner.className = `reccies-auto-banner ${merged ? 'is-merged' : 'is-floating'} ${cls}`;
        banner.style.left = banner.style.top = banner.style.width = banner.style.height = banner.style.borderRadius = banner.style.borderLeftWidth = banner.style.boxShadow = '';
    }
    function cancelAutoDockFlight() {
        if (autoDockRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(autoDockRafId);
        }
        autoDockRafId = null;
    }
    function shouldAutoBannerMerge() {
        const banner = $('reccies-auto-banner');
        const checkBtn = $('check-rows');
        const verifyRow = checkBtn?.closest('.checkbar-verify-row');
        const dock = $('reccies-auto-dock');
        const stopBtn = $('stop-verify');
        if (!banner || banner.hidden || !verifyRow || !dock || (stopBtn && !stopBtn.hidden)) return false;
        const rect = verifyRow.getBoundingClientRect();
        if (!rect || rect.height <= 0 || !window.innerHeight) return false;
        const topThreshold = autoBannerMerged ? 4 : 16;
        const bottomThreshold = autoBannerMerged ? window.innerHeight - 10 : window.innerHeight - 54;
        return rect.top >= topThreshold && rect.bottom <= bottomThreshold;
    }
    function syncAutoBannerDock(animate = false) {
        const banner = $('reccies-auto-banner');
        const dock = $('reccies-auto-dock');
        const verifyRow = $('check-rows')?.closest('.checkbar-verify-row');
        if (!banner || !dock || !verifyRow || !autoBannerNotice || banner.hidden) return;
        const nextMerged = shouldAutoBannerMerge();
        if (nextMerged === autoBannerMerged && !autoDockRafId) return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        const canAnimate = animate && !reduceMotion && typeof requestAnimationFrame === 'function';
        const firstRect = banner.getBoundingClientRect();
        cancelAutoDockFlight();
        autoBannerMerged = nextMerged;

        if (!canAnimate || !firstRect || firstRect.height <= 0) {
            if (autoBannerMerged) {
                verifyRow.classList.add('is-merged');
                dock.hidden = false;
                dock.style.width = '';
                applyAutoBannerNodes(banner, autoBannerNotice, true);
                dock.append(banner);
            } else {
                verifyRow.classList.remove('is-merged');
                dock.hidden = true;
                dock.style.width = '';
                applyAutoBannerNodes(banner, autoBannerNotice, false);
                document.body.append(banner);
            }
            if (!$('reccies-activity-log')?.hidden) positionActivityLog();
            return;
        }

        const duration = 240;
        const lerp = (a, b, t) => a + (b - a) * t;
        const ease = t => 1 - Math.pow(1 - t, 4);
        const startLeft = firstRect.left, startTop = firstRect.top, startWidth = firstRect.width, startHeight = firstRect.height;

        if (autoBannerMerged) {
            verifyRow.classList.add('is-merged');
            dock.hidden = false;
            dock.style.width = '';
            applyAutoBannerNodes(banner, autoBannerNotice, true);
            dock.append(banner);
            const targetWidth = banner.getBoundingClientRect().width;
            banner.className = `reccies-auto-banner is-flying ${autoBannerNotice.kind === 'saving' ? 'is-saving' : autoBannerNotice.kind === 'error' ? 'is-error' : 'is-complete'}`;
            document.body.append(banner);
            dock.style.width = '0px';

            const startTime = performance.now();
            const step = now => {
                const raw = Math.min(1, (now - startTime) / duration);
                const e = ease(raw);
                dock.style.width = `${e * targetWidth}px`;
                const curRow = verifyRow.getBoundingClientRect();
                const rLeft = lerp(6, 0, e);
                banner.style.left = `${lerp(startLeft, curRow.right - targetWidth, e)}px`;
                banner.style.top = `${lerp(startTop, curRow.top, e)}px`;
                banner.style.width = `${lerp(startWidth, targetWidth, e)}px`;
                banner.style.height = `${lerp(startHeight, curRow.height, e)}px`;
                banner.style.borderRadius = `${rLeft}px 6px 6px ${rLeft}px`;
                banner.style.borderLeftWidth = `${lerp(1, 0, e)}px`;
                if (raw < 1) {
                    autoDockRafId = requestAnimationFrame(step);
                } else {
                    autoDockRafId = null;
                    if (autoBannerMerged && autoBannerNotice) {
                        dock.style.width = '';
                        applyAutoBannerNodes(banner, autoBannerNotice, true);
                        dock.append(banner);
                        if (!$('reccies-activity-log')?.hidden) positionActivityLog();
                    }
                }
            };
            autoDockRafId = requestAnimationFrame(step);
        } else {
            verifyRow.classList.remove('is-merged');
            dock.hidden = true;
            dock.style.width = '';
            applyAutoBannerNodes(banner, autoBannerNotice, false);
            document.body.append(banner);
            const endRect = banner.getBoundingClientRect();
            const initialRowTop = verifyRow.getBoundingClientRect().top;
            dock.hidden = false;
            dock.style.width = `${startWidth}px`;
            banner.className = `reccies-auto-banner is-flying ${autoBannerNotice.kind === 'saving' ? 'is-saving' : autoBannerNotice.kind === 'error' ? 'is-error' : 'is-complete'}`;

            const startTime = performance.now();
            const step = now => {
                const raw = Math.min(1, (now - startTime) / duration);
                const e = ease(raw);
                dock.style.width = `${(1 - e) * startWidth}px`;
                const trackedStartTop = startTop + (verifyRow.getBoundingClientRect().top - initialRowTop);
                const rLeft = lerp(0, 6, e);
                banner.style.left = `${lerp(startLeft, endRect.left, e)}px`;
                banner.style.top = `${lerp(trackedStartTop, endRect.top, e)}px`;
                banner.style.width = `${lerp(startWidth, endRect.width, e)}px`;
                banner.style.height = `${lerp(startHeight, endRect.height, e)}px`;
                banner.style.borderRadius = `${rLeft}px 6px 6px ${rLeft}px`;
                banner.style.borderLeftWidth = `${lerp(0, 1, e)}px`;
                if (raw < 1) {
                    autoDockRafId = requestAnimationFrame(step);
                } else {
                    autoDockRafId = null;
                    if (!autoBannerMerged && autoBannerNotice) {
                        dock.hidden = true;
                        dock.style.width = '';
                        applyAutoBannerNodes(banner, autoBannerNotice, false);
                        document.body.append(banner);
                        if (!$('reccies-activity-log')?.hidden) positionActivityLog();
                    }
                }
            };
            autoDockRafId = requestAnimationFrame(step);
        }
    }
    function buildActivityItem(item, highlight) {
        const card = document.createElement('div');
        const tone = ['pink', 'green', 'amber'].includes(item.tone) ? item.tone : 'pink';
        card.className = `reccies-activity-item${highlight ? ` is-${tone}` : ''}`;
        const top = document.createElement('div');
        top.className = 'reccies-activity-top';
        const dList = Array.isArray(item.dNumbers) ? item.dNumbers.filter(Boolean) : [];
        const title = document.createElement('span');
        title.className = 'reccies-activity-title';
        title.textContent = dList.length ? dList.join(', ') : (item.campaignId || item.trigger || 'Tracker update');
        const badge = document.createElement('span');
        badge.className = `reccies-activity-badge is-${tone}`;
        badge.textContent = item.status || 'Updated';
        top.append(title, badge);

        const timeText = item.at ? new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        const meta = document.createElement('div');
        meta.className = 'reccies-activity-meta';
        meta.textContent = [timeText, item.trigger, item.campaignId].filter(Boolean).join(' · ');
        card.append(top, meta);
        if (item.detail) {
            const detail = document.createElement('div');
            detail.className = 'reccies-activity-meta';
            detail.textContent = item.detail;
            card.append(detail);
        }
        if (dList.length) {
            const actions = document.createElement('div');
            actions.className = 'reccies-activity-actions';
            dList.slice(0, 5).forEach(d => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'reccies-activity-filter';
                btn.textContent = `Filter to ${d}`;
                btn.addEventListener('click', () => {
                    $('search').value = d;
                    limit = 40;
                    closeActivityLog();
                    render();
                    savePreferences().catch(() => {});
                });
                actions.append(btn);
            });
            card.append(actions);
        }
        return card;
    }
    function positionActivityLog() {
        const panel = $('reccies-activity-log');
        const banner = $('reccies-auto-banner');
        const verifyRow = $('check-rows')?.closest('.checkbar-verify-row');
        if (!panel || panel.hidden) return;
        if (autoBannerMerged && verifyRow) {
            const rect = verifyRow.getBoundingClientRect();
            const top = Math.max(8, Math.min(window.innerHeight - 160, (rect?.bottom || 180) + 6));
            panel.style.top = `${top}px`;
            panel.style.bottom = '';
        } else if (!banner || banner.hidden) {
            const headerBottom = document.querySelector('header')?.getBoundingClientRect()?.bottom;
            panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 160, (headerBottom || 56) + 6))}px`;
            panel.style.bottom = '';
        } else {
            panel.style.top = '';
            panel.style.bottom = '56px';
        }
    }
    function renderActivityLog() {
        const panel = $('reccies-activity-log');
        if (!panel) return;
        const head = document.createElement('div');
        head.className = 'reccies-activity-head';
        const title = document.createElement('span');
        title.textContent = 'Auto-Save Activity Log';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'reccies-activity-close';
        close.setAttribute('aria-label', 'Close activity log');
        close.textContent = '×';
        close.addEventListener('click', closeActivityLog);
        head.append(title, close);

        const body = document.createElement('div');
        body.className = 'reccies-activity-body';
        if (autoBannerNotice) {
            const sec = document.createElement('div');
            const label = document.createElement('div');
            label.className = 'reccies-activity-section';
            label.textContent = 'Against This Notice';
            sec.append(label, buildActivityItem(autoBannerNotice, true));
            body.append(sec);
        }
        const recentSec = document.createElement('div');
        const recentLabel = document.createElement('div');
        recentLabel.className = 'reccies-activity-section';
        recentLabel.textContent = 'Recent Activity';
        const list = document.createElement('div');
        list.className = 'reccies-activity-list';
        const items = activityLog.length ? activityLog : [];
        if (items.length) {
            items.forEach(entry => list.append(buildActivityItem(entry, false)));
        } else {
            const empty = document.createElement('div');
            empty.className = 'reccies-activity-meta';
            empty.textContent = 'No recent automatic updates recorded yet.';
            list.append(empty);
        }
        recentSec.append(recentLabel, list);
        body.append(recentSec);
        panel.replaceChildren(head, body);
    }
    function openActivityLog() {
        const panel = $('reccies-activity-log');
        const banner = $('reccies-auto-banner');
        if (!panel) return;
        renderActivityLog();
        panel.hidden = false;
        positionActivityLog();
        banner?.setAttribute('aria-expanded', 'true');
    }
    function closeActivityLog() {
        const panel = $('reccies-activity-log');
        const banner = $('reccies-auto-banner');
        if (!panel || panel.hidden) return;
        panel.hidden = true;
        banner?.setAttribute('aria-expanded', 'false');
    }
    function renderAutoSaveBanner() {
        const banner = $('reccies-auto-banner');
        const dock = $('reccies-auto-dock');
        const verifyRow = $('check-rows')?.closest('.checkbar-verify-row');
        if (!banner) return;
        const notice = resolveAutoBannerNotice();
        autoBannerNotice = notice;
        if (!notice) {
            cancelAutoDockFlight();
            autoBannerMerged = false;
            verifyRow?.classList.remove('is-merged');
            if (dock) { dock.hidden = true; dock.style.width = ''; }
            document.body.append(banner);
            banner.hidden = true;
            banner.className = 'reccies-auto-banner is-floating';
            banner.replaceChildren();
            return;
        }
        banner.hidden = false;
        const merged = shouldAutoBannerMerge();
        autoBannerMerged = merged;
        if (merged && verifyRow && dock) {
            verifyRow.classList.add('is-merged');
            dock.hidden = false;
            dock.style.width = '';
            applyAutoBannerNodes(banner, notice, true);
            dock.append(banner);
        } else {
            verifyRow?.classList.remove('is-merged');
            if (dock) { dock.hidden = true; dock.style.width = ''; }
            applyAutoBannerNodes(banner, notice, false);
            document.body.append(banner);
        }
        if (!$('reccies-activity-log')?.hidden) {
            renderActivityLog();
            positionActivityLog();
        }
    }
    function showAutomationResult(result){
        clearTimeout(noticeTimer);
        clearTimeout(scheduledNoticeTimer);
        currentAutomationResult = result;
        renderAutoSaveBanner();
        const missingBooking = result?.kind === 'missing-main-booking';
        const autoSaveBannerHandled = !result?.campaignId && !missingBooking && ['saving', 'complete', 'error', 'recovering'].includes(result?.state);
        if (!result || result.state === 'skipped' || autoSaveBannerHandled || result.message === 'No matching assigned rows in a connected tracker report.' ||
            (isQueueNotice(result) && !hasQueuedJob(result)) ||
            (missingBooking && (mode !== 'main' || tracker?.source?.type !== 'google' || tracker.month !== result.month))) {
            $('background-progress').hidden = true;
            return;
        }
        const resultKey = automationResultKey(result);
        if (resultKey === dismissedAutomationResult) { $('background-progress').hidden = true; return; }
        const active=['checking','saving','recovering'].includes(result.state);
        const dueIn = result.state === 'scheduled' && Number.isFinite(result.due) ? result.due - Date.now() : null;
        const overdue = dueIn !== null && dueIn <= 0;
        const status = overdue || result.state === 'waiting' ? 'Waiting to start' : result.state;
        const header=`Background Reccies · ${result.campaignId||'tracker update'}${missingBooking ? '' : ` · ${status}`}`;
        const detail=[
            overdue ? 'The background check is still queued.' : result.message || '',
            dueIn > 0 ? `due ${new Date(result.due).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}` : ''
        ].filter(Boolean).join(' · ');
        if (dueIn > 0) scheduledNoticeTimer = setTimeout(() => showAutomationResult(result), dueIn);
        const text=detail?`${header}\n${detail}`:header;
        const progress=$('background-progress');
        if (progress) {
            progress.classList.remove('is-reminder-prompt', 'is-fading');
            progress.onmouseenter = progress.onmouseleave = progress.onfocusin = progress.onfocusout = null;
            progress.hidden=false;
            progress.dataset.state = result.state || '';
            window.reccieStatus.render(progress,text,active);
            if (!active && !progress.querySelector('.background-progress-dismiss')) {
                const dismiss = document.createElement('button');
                dismiss.type = 'button';
                dismiss.className = 'background-progress-dismiss';
                dismiss.setAttribute('aria-label', 'Dismiss notice');
                dismiss.textContent = '×';
                dismiss.addEventListener('click', () => {
                    clearTimeout(scheduledNoticeTimer);
                    progress.classList.add('is-reminder-prompt');
                    const label = document.createElement('span');
                    label.textContent = "We'll remind you next time.";
                    const forget = document.createElement('button');
                    forget.type = 'button';
                    forget.className = 'background-progress-forget';
                    forget.textContent = "Don't Remind Me";
                    const scheduleHide = () => {
                        clearTimeout(noticeTimer);
                        noticeTimer = setTimeout(() => {
                            progress.classList.add('is-fading');
                            noticeTimer = setTimeout(() => { progress.hidden = true; }, 250);
                        }, 6000);
                    };
                    progress.onmouseenter = progress.onfocusin = () => clearTimeout(noticeTimer);
                    progress.onmouseleave = progress.onfocusout = () => {
                        if (!progress.matches(':hover') && !progress.contains(document.activeElement)) scheduleHide();
                    };
                    forget.addEventListener('click', async () => {
                        clearTimeout(noticeTimer);
                        forget.disabled = true;
                        try {
                            await chrome.storage.local.set({reccieDismissedAutomationResult: resultKey});
                            dismissedAutomationResult = resultKey;
                            if (automationResultKey(currentAutomationResult) === resultKey) progress.hidden = true;
                        } catch (_) {
                            forget.disabled = false;
                            message('Could not save the reminder preference. Please try again.', true);
                        }
                    });
                    progress.replaceChildren(label, forget);
                    scheduleHide();
                });
                progress.append(dismiss);
            }
        }
    }
    chrome.storage.local.get(['reccieAutomationLastRun','reccieDismissedAutomationResult','reccieFinancialJobs','reccieActivityLog']).then(data=>{
        dismissedAutomationResult=data.reccieDismissedAutomationResult || null;
        if (!financialJobsChanged) financialJobs = data.reccieFinancialJobs || {};
        if (Array.isArray(data.reccieActivityLog)) activityLog = data.reccieActivityLog;
        showAutomationResult(automationResultVersion ? currentAutomationResult : data.reccieAutomationLastRun);
    }).catch(()=>{});
    chrome.storage.onChanged?.addListener?.((changes,area)=>{
        if(area!=='local')return;
        if (changes.reccieWriterTimings) recentWriterTimings = changes.reccieWriterTimings.newValue || [];
        if (changes.reccieActivityLog) {
            activityLog = Array.isArray(changes.reccieActivityLog.newValue) ? changes.reccieActivityLog.newValue : [];
            if (!$('reccies-activity-log')?.hidden) renderActivityLog();
        }
        const wasQueued = isQueueNotice(currentAutomationResult) && hasQueuedJob(currentAutomationResult);
        if (changes.reccieFinancialJobs) {
            financialJobsChanged = true;
            financialJobs = changes.reccieFinancialJobs.newValue || {};
        }
        if(changes.reccieAutomationLastRun){
            automationResultVersion++;
            showAutomationResult(changes.reccieAutomationLastRun.newValue);
            if(changes.reccieAutomationLastRun.newValue?.state==='saving')render();
        }
        else if (changes.reccieFinancialJobs && isQueueNotice(currentAutomationResult) && wasQueued !== hasQueuedJob(currentAutomationResult)) {
            showAutomationResult(currentAutomationResult);
        }
        if(changes.reccieAutomation){syncAutomationInputs(changes.reccieAutomation.newValue||{});updateModeBadge();}
        const key=core.trackerKey(mode,$('report-month').value);
        if(changes[key]?.newValue?.month===$('report-month').value){
            if(!busy){pendingTrackerSnapshot=null;tracker=changes[key].newValue;people();render();}
            else{pendingTrackerSnapshot=changes[key].newValue;}
        }
    });
    chrome.storage.local.get('reccieAutomation').then(data=>{ syncAutomationInputs(data.reccieAutomation||{});updateModeBadge(); }).catch(()=>{});
    $('debug-workers').addEventListener('input', () => { $('debug-worker-count').value = $('debug-workers').value; });
    $('debug-run').addEventListener('click', () => verifyRows(`workers-${$('debug-workers').value}`));
    $('reccies-auto-banner')?.addEventListener('click', event => {
        if (event.target?.closest?.('.reccies-auto-dismiss')) return;
        const panel = $('reccies-activity-log');
        if (panel?.hidden) openActivityLog(); else closeActivityLog();
    });
    $('reccies-auto-banner')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        const panel = $('reccies-activity-log');
        if (panel?.hidden) openActivityLog(); else closeActivityLog();
    });
    $('open-activity-log')?.addEventListener('click', () => {
        const panel = $('reccies-activity-log');
        if (panel?.hidden) openActivityLog(); else closeActivityLog();
    });
    document.addEventListener('click', event => {
        const panel = $('reccies-activity-log');
        if (!panel || panel.hidden) return;
        if (panel.contains(event.target) || $('reccies-auto-banner')?.contains(event.target) || $('open-activity-log')?.contains(event.target)) return;
        closeActivityLog();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') closeActivityLog();
    });
    window.addEventListener('scroll', () => {
        syncAutoBannerDock(true);
        if (!$('reccies-activity-log')?.hidden) positionActivityLog();
    }, { passive: true });
    window.addEventListener('resize', () => {
        syncAutoBannerDock(false);
        if (!$('reccies-activity-log')?.hidden) positionActivityLog();
    });
    document.addEventListener('reccies-ui-change', () => render());
    function workingDayOfMonth(now = new Date()) {
        const year = now.getFullYear(), month = now.getMonth(), day = now.getDate();
        let count = 0;
        for (let d = 1; d <= day; d++) {
            const dow = new Date(year, month, d).getDay();
            if (dow !== 0 && dow !== 6) count++;
        }
        return count;
    }
    (async () => {
        try {
            const stored = await chrome.storage.local.get(['reccieTracker','recciePreferences','reccieLastRunTiming','reccieProgressBarsEnabled','reccieTeamWorkloadEnabled','reccieDoneCelebrated','reccieMonthConfirmed','reccieViewMode','reccieAutomation','reccieSetupTipMonth']);
            syncAutomationInputs(stored.reccieAutomation || {});
            tracker = stored.reccieTracker || null;
            if (stored.reccieDoneCelebrated && typeof stored.reccieDoneCelebrated === 'object') doneCelebrated = { ...stored.reccieDoneCelebrated };
            $('show-progress-bars').checked = stored.reccieProgressBarsEnabled !== false;
            if ($('show-team-workload')) $('show-team-workload').checked = stored.reccieTeamWorkloadEnabled === true;

            const previous = new Date(); previous.setDate(1); previous.setMonth(previous.getMonth() - 1);
            mainMonth=tracker?.month || (stored.reccieMonthConfirmed?`${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`:'');
            let prefs = stored.recciePreferences || {};
            if (['early','automatic'].includes(stored.reccieViewMode)) {
                mode=stored.reccieViewMode;
                document.querySelector(`input[name=mode][value=${mode}]`).checked=true;
                $('report-month').value=core.currentMonth();
                await send('load',{mode,month:core.currentMonth()});
                const saved=await chrome.storage.local.get(storageKey('preferences'));
                prefs=saved[storageKey('preferences')]||{};
            }
            restorePreferences(prefs);
            $('report-month').value = mode==='main'?mainMonth:core.currentMonth();
            $('sheet-url').value = tracker?.source.url || '';
            if (mode==='main' && !tracker && !stored.reccieMonthConfirmed) $('report-month').value = '';
            $('first-use-guide').hidden = !!tracker;
            people(prefs.person); setDisclosureOpen($('source-details'), !tracker); render();
            const now = new Date();
            const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const workday = workingDayOfMonth(now);
            const autoOpenForDate = workday === 1 || workday > 5;
            const needsSetup = !tracker || (!observed() && !$('person').value);
            window.reccieUi?.setSetupOpen?.(needsSetup || autoOpenForDate);
            if (autoOpenForDate && !needsSetup && stored.reccieSetupTipMonth !== currentMonthKey) {
                showToast('Setup & Person is open for month-start/early recs. You can hide it anytime.');
                chrome.storage.local.set({ reccieSetupTipMonth: currentMonthKey }).catch(() => {});
            }
            if (typeof prefs.view === 'string' || !prefs.trackerStatus) {
                await savePreferences();
                if ($('tracker-status').value !== 'any' && selectedStatuses().length) message('Your filters now match both the tracker status and a selected Prisma status. Clear filters to see everything.');
            }
            if (tracker && stored.reccieLastRunTiming?.revision === tracker.revision) showTiming(stored.reccieLastRunTiming.report);
            if (tracker?.source?.type === 'google' && tracker.source.url && stored.reccieAutomation?.backgroundSync !== false) {
                const age = Date.now() - Date.parse(tracker.importedAt || '');
                if (!Number.isFinite(age) || age > 60000) {
                    chrome.runtime?.sendMessage?.({ action: 'reccies', operation: 'syncIfStale', url: tracker.source.url, month: $('report-month').value, ...(mode !== 'main' ? { mode } : {}) })?.catch?.(() => {});
                }
            }
        } catch (error) { message(error.message, true); }
    })();
    window.setInterval(renderProgressBars, 60000);
})();
