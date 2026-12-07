import '../reccie-writer-mode.js';
import '../reccie-core.js';
const core=globalThis.reccieCore;
const ownerEndpoint='https://script.google.com/a/macros/wppmedia.com/s/AKfycbyqGzdZ98RDsGm3ONfkhB4VL9cINGAqkxIhZ9KepPYdc7DdQPiEAw2g9Y4wu4k2xiqE/exec';
const writerMode=globalThis.opsReccieWriterMode;
const endpoint=writerMode.perUser?writerMode.endpoint:ownerEndpoint;
const trackerId='1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU';
const origins=['https://script.google.com/*','https://script.googleusercontent.com/*'];
const previewPrefix='reccieWritePreview:';
const receiptKey=(mode,month)=>`reccieManualSave:${mode}:${month}`;
const sessionIdentityKey = 'recciePerUserWriterIdentity';
const confirmedIdentityKey = 'reccieConfirmedWriterIdentity';
function writerError(code, message) {
    return Object.assign(new Error(message), { code });
}
async function api(operation,body,beforeSend,timings,timeoutMs=35000){
    if(!endpoint||!endpoint.startsWith('https://script.google.com/'))throw Error('The per-user writer service is not configured.');
    if(!await chrome.permissions.contains({origins}))throw writerError('WRITER_PERMISSION_REQUIRED','Allow Google script access to update the tracker.');
    if(beforeSend)await beforeSend();
    let expectedEmail;
    if(writerMode.perUser&&operation!=='connection'){
        expectedEmail=(await chrome.storage.session.get(sessionIdentityKey))[sessionIdentityKey];
        if(!expectedEmail)throw writerError('WRITER_ACCESS_CHECK_REQUIRED','Open Reccies and use Check access to verify your Google account before continuing.');
    }
    const timing = {operation, ok:false};
    timings?.push(timing);
    const started = performance.now();
    const payload = JSON.stringify({operation,...body,...(writerMode.perUser?{requirePerUser:true,...(expectedEmail?{expectedEmail}:{})}:{})});
    if (timings) timing.requestBytes = new TextEncoder().encode(payload).length;
    let response;
    try {
        response=await fetch(endpoint,{method:'POST',credentials:'include',redirect:'follow',cache:'no-store',signal:AbortSignal.timeout(timeoutMs),headers:{'Content-Type':'text/plain;charset=UTF-8'},body:payload});
        timing.headersMs = Math.round(performance.now() - started);
        timing.totalMs = timing.headersMs;
        timing.httpStatus = response.status ?? null;
    } catch (cause) {
        timing.transportError = cause.name;
        timing.totalMs = Math.round(performance.now() - started);
        const error = new Error('Could not confirm the tracker request. Check the save receipt before retrying.', { cause });
        error.code = 'TRANSPORT_UNCERTAIN';
        throw error;
    }
    if(!response.ok||!['https://script.google.com','https://script.googleusercontent.com'].includes(new URL(response.url).origin)||!(response.headers.get('content-type')||'').includes('application/json'))throw writerError('WRITER_SIGN_IN_REQUIRED','Google returned a sign-in or access page. Connect your work Google account in Reccies, then choose Check access.');
    let data;
    try { data=await response.json(); }
    finally {
        timing.totalMs = Math.round(performance.now() - started);
        timing.afterHeadersMs = timing.totalMs - timing.headersMs;
    }
    if(data.service!=='ops-toolshed-reccies-writer'||data.protocol!==1)throw Error('The tracker update service is not ready. No confirmed update is available.');
    if(!data.ok){
        const messages={ACCOUNT_CHANGED:'Google is now using a different account. Choose Check access again before saving.',PER_USER_REQUIRED:'Your account now requires the per-user writer. Update Ops Toolshed and reconnect using your own Google account.',PER_USER_SETUP_REQUIRED:'Connect your Google account and enable per-user updates before saving.',PER_USER_ACCESS_REQUIRED:'Check your account and access to both spreadsheets before enabling per-user updates.',BUSY_TRY_AGAIN:'Another tracker save is running. Wait a moment, then try again.',NOTES_TOO_LARGE_NARROW_SELECTION:'These notes are too large for one save. Narrow your filters and update fewer D numbers.',ACCESS_DENIED:'Your Google account is not enabled for tracker updates.',MANUAL_WRITES_DISABLED:'Manual tracker updates are disabled by the owner.',PREVIEW_EXPIRED_OR_WRONG_USER:'The preview expired. Refresh the preview before saving.'};
        const error=Error(messages[data.error]||data.error||'Tracker update failed.');
        error.code=data.error;
        throw error;
    }
    if(writerMode.perUser&&data.effectiveEmail&&data.effectiveEmail!==data.email)throw writerError('PER_USER_REQUIRED','The writer is not executing as the connected user.');
    timing.ok = true;
    return data;
}
async function checkConnection(mode, confirmAccount) {
    const connection = await api('connection', { mode });
    if (connection.perUser !== true || !connection.email || connection.email !== connection.effectiveEmail) {
        throw writerError('PER_USER_REQUIRED', 'Connect your own work Google account to update the tracker.');
    }
    const confirmed = (await chrome.storage.local.get(confirmedIdentityKey))[confirmedIdentityKey];
    if (!confirmAccount && connection.email !== confirmed) {
        throw writerError('WRITER_ACCESS_CHECK_REQUIRED', "1. Click 'Connect my Google account' and sign in with your work account. 2. Return here and click 'Check access'.");
    }
    if (confirmAccount) await chrome.storage.local.set({ [confirmedIdentityKey]: connection.email });
    await chrome.storage.session.set({ [sessionIdentityKey]: connection.email });
    return connection;
}
function liveTracker(tracker,month){
    if(!tracker||tracker.month!==month||tracker.source?.type!=='google')return false;
    try{return core.sheetSource(tracker.source.url).spreadsheetId===trackerId;}catch(_){return false;}
}
async function applyReceipt(result,key,mode,month,queueWrite){
    let tracker;
    await queueWrite(async()=>{
        const stored=await chrome.storage.local.get([key,`${key}:${month}`]);
        const active=stored[key];tracker=active?.month===month?active:stored[`${key}:${month}`];
        if(!liveTracker(tracker,month))return;
        if(result.mode!==mode||result.month!==month||result.state!=='complete'||!Array.isArray(result.results))return;
        let changed=false;
        for(const row of tracker.rows){
            if(tracker.rows.filter(other=>other.dNumber===row.dNumber&&other.campaignId===row.campaignId&&other.month===row.month).length!==1)continue;
            const matches=result.results.filter(item=>item.dNumber===row.dNumber&&item.campaignId===row.campaignId&&item.month===row.month);
            if(matches.length===1&&matches[0].confirmed===true&&['Yes','No'].includes(matches[0].after)&&['updated','already_yes','unchanged'].includes(matches[0].state)){
                if(matches[0].state==='updated'&&matches[0].opsAfter&&row.ops!==matches[0].opsAfter){row.ops=matches[0].opsAfter;changed=true;}
                if(row.reccied!==matches[0].after){row.reccied=matches[0].after;changed=true;}
                if(typeof matches[0].commentsAfter==='string'&&row.comments!==matches[0].commentsAfter){row.comments=matches[0].commentsAfter;changed=true;}
            }
        }
        const hadPendingAuto=Number(tracker.lastAutoUpdate?.pending)>0;
        if(hadPendingAuto){
            const savedCount=result.results.filter(item=>item.confirmed===true&&item.state==='updated').length;
            const confirmedCount=result.results.filter(item=>item.confirmed===true&&['updated','already_yes'].includes(item.state)).length;
            const unsuccessful=result.results.find(item=>!item.confirmed);
            tracker.lastAutoUpdate={
                at:new Date().toISOString(),
                saved:savedCount,
                confirmed:confirmedCount,
                pending:0,
                error:unsuccessful?(unsuccessful.reason||'Some tracker rows were not saved. Review them manually.'):'',
                eligible:tracker.lastAutoUpdate.eligible??result.results.length
            };
        }
        if(changed||hadPendingAuto){
            if(changed){tracker.revision=crypto.randomUUID();tracker.lastManualSave={requestId:result.requestId,at:new Date().toISOString()};}
            const values={[`${key}:${month}`]:tracker};
            if(active?.month===month)values[key]=tracker;
            await chrome.storage.local.set(values);
        }
    });
    return tracker;
}
export async function dispatchTrackerWrite(request, context) {
    if (['trackerWriteConnection','activatePerUserWriter'].includes(request.operation)) return runTrackerWrite(request, context);
    const started = performance.now();
    const timing = {at:new Date().toISOString(), operation:request.operation, automatic:context.automatic === true,
        mode:request.mode || 'main', month:request.month, requests:[]};
    try {
        const result = await runTrackerWrite(request, context, timing.requests);
        timing.rows = result.write?.results?.length ?? request.rowIds?.length;
        timing.outcome = result.write?.state || 'success';
        return result;
    } catch (error) {
        timing.outcome = 'error';
        timing.errorCode = error.code || error.name;
        throw error;
    } finally {
        timing.totalMs = Math.round(performance.now() - started);
        await context.queueWrite(async () => {
            const key = 'reccieWriterTimings';
            const stored = (await chrome.storage.local.get(key))[key];
            const previous = Array.isArray(stored) ? stored : [];
            await chrome.storage.local.set({[key]:[...previous.slice(-19), timing]});
        }).catch(() => {});
    }
}
async function runTrackerWrite(request,{queueWrite,assertActive,automatic=false,beforeCommit,cover},timings){
    if(['trackerWriteConnection','activatePerUserWriter'].includes(request.operation)){
        if(!writerMode.perUser||automatic)throw Error('Google account setup is unavailable.');
        const mode=request.mode==='early'?'early':'main';
        const connection=request.operation==='trackerWriteConnection'
            ? await checkConnection(mode,request.confirmAccount===true)
            : await api('activatePerUser',{mode});
        return {connection};
    }
    const mode=request.mode||'main',month=request.month,key=core.trackerKey(mode,month);
    if(!['main','early'].includes(mode)||!core.validMonth(month))throw Error('Manual updates need a Main Tracker or Early Recs report month.');
    if(request.operation==='trackerWriteStatus'){
        if(typeof request.requestId!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(request.requestId))throw Error('Invalid save request.');
        const result=await api('status',{requestId:request.requestId,mode},undefined,timings);
        if(result.requestId!==request.requestId)throw Error('Unexpected save receipt. Refresh the tracker before retrying.');
        const tracker=await applyReceipt(result,key,mode,month,queueWrite);
        return {write:result,tracker};
    }
    const stored=await chrome.storage.local.get(key),tracker=stored[key];
    if(!liveTracker(tracker,month))throw Error('Connect the live Ops Reccie Tracker before updating it. CSV and visited-campaign reports cannot be written.');
    if(tracker.revision!==request.revision)throw Error('The report changed. Open a new write preview.');
    assertActive();
    if(['previewTrackerWrite','previewTrackerEdit'].includes(request.operation)){
        const editing=request.operation==='previewTrackerEdit';
        if(editing&&(automatic||!Array.isArray(request.edits)||request.edits.length!==request.rowIds?.length))throw Error('Invalid manual note update.');
        if(!Array.isArray(request.rowIds)||!request.rowIds.length||request.rowIds.length>100||new Set(request.rowIds).size!==request.rowIds.length)throw Error('Select between 1 and 100 D numbers for one update.');
        const rows=request.rowIds.map(id=>{
            const matches=tracker.rows.filter(row=>row.sourceRow===id);
            if(matches.length!==1||matches[0].issue||matches[0].month!==month)throw Error('Selection contains a missing, duplicate or invalid placement.');
            const row=matches[0];
            if(!editing)return {dNumber:row.dNumber,campaignId:row.campaignId};
            const changes=request.edits.filter(edit=>edit.sourceRow===id);
            if(changes.length!==1||!['Yes','No'].includes(changes[0].reccied)||typeof changes[0].comments!=='string'||changes[0].comments.length>2000||/^\s*=/.test(changes[0].comments))throw Error('Use Yes or No and a note of up to 2,000 characters, without a leading equals sign.');
            return {dNumber:row.dNumber,campaignId:row.campaignId,after:changes[0].reccied,commentsAfter:changes[0].comments,before:row.reccied,commentsBefore:row.comments||''};
        });
        const clearComments=!editing&&request.clearComments===true;
        const assignToMe=!editing&&request.assignToMe===true&&(!automatic||cover?.assign===true);
        const payload={mode,month,rows,...(assignToMe?{assignToMe:true}:{}),cause:automatic?'verified':'manual',...(clearComments?{clearComments:true}:{})};
        let result;
        try{result=await api(editing?'previewEdit':'preview',payload,undefined,timings);}catch(error){if(editing&&error.message==='INVALID_REQUEST')throw Error('The tracker service needs the notes update. No save was started.');throw error;}
        // Google can redirect the first authenticated POST to the service's GET
        // connection response. Only retry this known read-only response shape.
        if(typeof result.manualEnabled==='boolean'&&typeof result.email==='string'&&!result.requestId&&!result.results){
            result=await api(editing?'previewEdit':'preview',payload,undefined,timings);
        }
        if(typeof result.requestId!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(result.requestId)||typeof result.token!=='string'||!Array.isArray(result.results))throw Error('Google returned an incomplete tracker preview. No save was started. Close and try the preview again.');
        if(result.mode!==mode||result.month!==month||result.results.length!==rows.length||result.results.some(item=>item.month!==month)||rows.some(row=>rows.filter(other=>row.dNumber===other.dNumber&&row.campaignId===other.campaignId).length!==1||result.results.filter(item=>row.dNumber===item.dNumber&&row.campaignId===item.campaignId).length!==1))throw Error('Tracker preview does not match the selected placements.');
        if(editing&&(result.kind!=='edit'||result.results.some(item=>!rows.some(row=>row.dNumber===item.dNumber&&row.campaignId===item.campaignId&&row.after===item.after&&row.commentsAfter===item.commentsAfter))))throw Error('The tracker service needs the notes update. No save was started.');
        if(assignToMe&&(result.assignToMe!==true||result.results.some(item=>item.state==='eligible'&&(!item.opsAfter||typeof item.opsBefore!=='string'))))throw Error('The Google tracker service needs the assignment update. No changes saved. Turn off reassignment to mark Yes only.');
        if(clearComments&&(result.clearComments!==true||result.kind!=='edit'||result.results.some(item=>item.state==='eligible'&&(item.after!=='Yes'||item.commentsAfter!==''))))throw Error('The tracker service needs the comment-removal update. No save was started.');
        const current=(await chrome.storage.local.get(key))[key];
        if(current?.revision!==request.revision)throw Error('The report changed while loading the preview. Preview again.');
        const previews=Object.entries(await chrome.storage.session.get(null)).filter(([key])=>key.startsWith(previewPrefix));
        const expired=previews.filter(([,item])=>item.expires<Date.now()).map(([key])=>key);
        if(expired.length)await chrome.storage.session.remove(expired);
        if(previews.length-expired.length>=20)throw Error('Too many open previews. Wait for older previews to expire, then try again.');
        await chrome.storage.session.set({[previewPrefix+result.requestId]:{token:result.token,revision:request.revision,mode,month,expires:Date.now()+Math.max(1,Math.min(Number(result.expiresInSeconds)||120,600)-10)*1000}});
        delete result.token;return {write:result};
    }
    if(request.operation==='autoCommitTrackerWrite'){
        if(automatic&&typeof beforeCommit!=='function')throw Error('Automatic tracker updates need a current opt-in check.');
        if(typeof request.requestId!=='string'||!/^[a-zA-Z0-9-]{20,80}$/.test(request.requestId))throw Error('Invalid save request.');
        if(!Array.isArray(request.rowIds)||!request.rowIds.length||request.rowIds.length>100||new Set(request.rowIds).size!==request.rowIds.length)throw Error('Select between 1 and 100 D numbers for one update.');
        const rows=request.rowIds.map(id=>{
            const matches=tracker.rows.filter(row=>row.sourceRow===id);
            if(matches.length!==1||matches[0].issue||matches[0].month!==month)throw Error('Selection contains a missing, duplicate or invalid placement.');
            return {dNumber:matches[0].dNumber,campaignId:matches[0].campaignId};
        });
        const clearComments=request.clearComments===true;
        const assignToMe=request.assignToMe===true&&(!automatic||cover?.assign===true);
        const cause=!automatic&&request.cause==='manual'?'manual':'verified';
        const payload={requestId:request.requestId,mode,month,rows,...(assignToMe?{assignToMe:true}:{}),cause,...(clearComments?{clearComments:true}:{})};
        await chrome.storage.local.set({[receiptKey(mode,month)]:{requestId:request.requestId,mode,month}});
        let result=await api('autoCommit',payload,automatic?beforeCommit:undefined,timings);
        if(typeof result.manualEnabled==='boolean'&&typeof result.email==='string'&&!result.requestId&&!result.results){
            result=await api('autoCommit',payload,automatic?beforeCommit:undefined,timings);
        }
        if(result.requestId!==request.requestId||!Array.isArray(result.results))throw Error('Unexpected save receipt. Use Check save result before retrying.');
        if(assignToMe&&result.assignToMe!==true)throw Error('The Google tracker service needs the assignment update. No changes saved.');
        if(clearComments&&(result.clearComments!==true||result.kind!=='edit'))throw Error('The tracker service needs the comment-removal update. No save was started.');
        return {write:result,tracker:await applyReceipt(result,key,mode,month,queueWrite)};
    }
    if(request.operation!=='commitTrackerWrite')throw Error('Unknown tracker update action.');
    if(automatic&&typeof beforeCommit!=='function')throw Error('Automatic tracker updates need a current opt-in check.');
    const previewKey=previewPrefix+request.requestId;
    const prepared=(await chrome.storage.session.get(previewKey))[previewKey];
    if(!prepared||prepared.expires<Date.now()||prepared.revision!==request.revision||prepared.mode!==mode||prepared.month!==month)throw Error('The preview expired. Preview again before saving.');
    await chrome.storage.session.remove(previewKey);
    await chrome.storage.local.set({[receiptKey(mode,month)]:{requestId:request.requestId,mode,month}});
    const result=await api('commit',{requestId:request.requestId,token:prepared.token},automatic?beforeCommit:undefined,timings);
    if(result.requestId!==request.requestId)throw Error('Unexpected save receipt. Use Check save result before retrying.');
    return {write:result,tracker:await applyReceipt(result,key,mode,month,queueWrite)};
}

async function sharedCacheReady() {
    if (!endpoint || !endpoint.startsWith('https://script.google.com/')) return null;
    if (!await chrome.permissions?.contains?.({ origins })) return null;
    if (writerMode.perUser) {
        const expectedEmail = (await chrome.storage.session?.get?.(sessionIdentityKey))?.[sessionIdentityKey];
        if (!expectedEmail) return null;
        return expectedEmail;
    }
    return '';
}

export async function getSharedChecks(keys) {
    try {
        if (!Array.isArray(keys) || !keys.length) return {};
        const ready = await sharedCacheReady();
        if (ready === null) return {};
        const valid = keys.filter(item => item && /^CP[A-Z0-9]{3,20}$/.test(item.campaignId || '') && core.validMonth(item.month)).slice(0, 50);
        if (!valid.length) return {};
        const payload = {
            operation: 'getSharedChecks',
            keys: valid,
            ...(writerMode.perUser ? { requirePerUser: true, ...(ready ? { expectedEmail: ready } : {}) } : {})
        };
        const response = await fetch(endpoint, {
            method: 'POST', credentials: 'include', redirect: 'follow', cache: 'no-store',
            signal: AbortSignal.timeout(3500),
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(payload)
        });
        if (!response.ok || !['https://script.google.com', 'https://script.googleusercontent.com'].includes(new URL(response.url).origin) ||
            !(response.headers.get('content-type') || '').includes('application/json')) return {};
        const data = await response.json();
        return data?.service === 'ops-toolshed-reccies-writer' && data.ok && data.hits && typeof data.hits === 'object' ? data.hits : {};
    } catch (_) { return {}; }
}

export async function putSharedChecks(entries) {
    try {
        if (!Array.isArray(entries) || !entries.length) return 0;
        const ready = await sharedCacheReady();
        if (ready === null) return 0;
        const valid = entries.filter(item => item && /^CP[A-Z0-9]{3,20}$/.test(item.campaignId || '') && core.validMonth(item.month) && Array.isArray(item.records)).slice(0, 50);
        if (!valid.length) return 0;
        const payload = {
            operation: 'putSharedChecks',
            entries: valid,
            ...(writerMode.perUser ? { requirePerUser: true, ...(ready ? { expectedEmail: ready } : {}) } : {})
        };
        const response = await fetch(endpoint, {
            method: 'POST', credentials: 'include', redirect: 'follow', cache: 'no-store',
            signal: AbortSignal.timeout(5000),
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: JSON.stringify(payload)
        });
        if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) return 0;
        const data = await response.json();
        return data?.service === 'ops-toolshed-reccies-writer' && data.ok ? (Number(data.stored) || 0) : 0;
    } catch (_) { return 0; }
}
