import '../reccie-core.js';
import '../reccie-writer-mode.js';
import {dispatchTrackerWrite} from './reccie-writes.js';
const core=globalThis.reccieCore;
export const RECCIE_ALARM='ops-reccie-financial:';
export async function appendReccieActivity(entry){
    try{
        const data=await chrome.storage.local.get('reccieActivityLog');
        const existing=Array.isArray(data.reccieActivityLog)?data.reccieActivityLog:[];
        const clean={
            at:entry?.at||new Date().toISOString(),
            trigger:String(entry?.trigger||'Automatic update').slice(0,60),
            mode:String(entry?.mode||'main').slice(0,20),
            month:String(entry?.month||'').slice(0,10),
            campaignId:String(entry?.campaignId||'').slice(0,30),
            dNumbers:Array.isArray(entry?.dNumbers)?entry.dNumbers.filter(d=>typeof d==='string'&&d.trim()&&!d.includes('@')).map(d=>d.trim().slice(0,30)).slice(0,20):[],
            status:String(entry?.status||'Updated').slice(0,60),
            tone:['pink','green','amber'].includes(entry?.tone)?entry.tone:'pink',
            detail:String(entry?.detail||'').slice(0,240)
        };
        await chrome.storage.local.set({reccieActivityLog:[clean,...existing].slice(0,30)});
    }catch{}
}
export function assigned(row,prefs){const role=prefs?.assignment==='any'?'ops':prefs?.assignment;return !!prefs?.person&&prefs.person!=='__all__'&&['ops','buyer','group'].includes(role)&&row[role]?.toLowerCase()===prefs.person.toLowerCase();}
// All is a display filter. Only a verified writer can supply the missing assignment.
export async function verifiedCoverAccount(){
    if(!globalThis.opsReccieWriterMode?.perUser)return null;
    const confirmed=(await chrome.storage.local.get('reccieConfirmedWriterIdentity')).reccieConfirmedWriterIdentity;
    if(!confirmed)return null;
    let email=(await chrome.storage.session.get('recciePerUserWriterIdentity')).recciePerUserWriterIdentity;
    if(!email){
        try{
            await dispatchTrackerWrite({operation:'trackerWriteConnection',mode:'main',passive:true},{queueWrite:fn=>fn(),assertActive:()=>{}});
            email=(await chrome.storage.session.get('recciePerUserWriterIdentity')).recciePerUserWriterIdentity;
        }catch{}
    }
    return email&&email===confirmed?email:null;
}
export async function assignmentPrefs(prefs,tracker){
    if(prefs?.person!=='__all__'||!globalThis.opsReccieWriterMode?.perUser)return prefs;
    const role=prefs.assignment==='any'?'ops':prefs.assignment;
    if(!['ops','buyer','group'].includes(role))return prefs;
    try{
        const session=await chrome.storage.session.get('recciePerUserWriterIdentity');
        const email=session.recciePerUserWriterIdentity?.trim().toLowerCase();
        const confirmed=await chrome.storage.local.get('reccieConfirmedWriterIdentity');
        if(!email||email!==confirmed.reccieConfirmedWriterIdentity?.trim().toLowerCase())return prefs;
        const match=/^([a-z-]+)\.([a-z-]+)@wppmedia\.com$/.exec(email);
        const labels=new Set(tracker.rows.map(row=>row[role]?.trim().toLowerCase()).filter(Boolean));
        let person;
        if(labels.has(email))person=email;
        else if(match){
            const first=match[1],full=first+' '+match[2];
            if(labels.has(full))person=full;
            else if(labels.has(first)&&![...labels].some(label=>label.startsWith(first+' ')||label.startsWith(first+'.')))person=first;
        }
        return person?{...prefs,person,writerEmail:email}:prefs;
    }catch{return prefs;}
}
export async function autoMarkVerified(tracker,request,context){
    if(!request.month && (!request.mode||request.mode==='main'))request={...request,month:tracker.month};
    const mode=request.mode||'main',key=core.trackerKey(mode,request.month);
    const stored=await chrome.storage.local.get(['reccieAutomation',mode==='main'?'recciePreferences':`${key}:preferences`]);
    const rawPrefs=stored[mode==='main'?'recciePreferences':`${key}:preferences`];
    if((request.financial&&!stored.reccieAutomation?.afterFinancial)||!stored.reccieAutomation?.autoMark||tracker.source?.type!=='google'||!['main','early'].includes(mode))return tracker;
    const prefs=await assignmentPrefs(rawPrefs,tracker);
    // Only the internal Actualise job supplies cover context. A sidebar check cannot opt itself in.
    const cover=request.financial&&context.cover&&stored.reccieAutomation.autoCover?context.cover:null;
    const assignToMe=!!(cover?.assign&&stored.reccieAutomation.assignCover);
    const clearComments=stored.reccieAutomation?.clearCommentsOnMarkYes===true;
    const ids=new Set(request.rowIds),now=Date.now();
    // Index every tracker row, including rows outside this request/assignment.
    // Separate Map levels preserve exact field equality without delimiter collisions.
    const duplicateCounts = new Map();
    for (const row of tracker.rows) {
        const { dNumber, campaignId, month } = row;
        // NaN never matched itself in the original strict-equality predicate.
        if ([dNumber, campaignId, month].some(value => value !== value)) continue;
        if (!duplicateCounts.has(dNumber)) duplicateCounts.set(dNumber, new Map());
        const campaigns = duplicateCounts.get(dNumber);
        if (!campaigns.has(campaignId)) campaigns.set(campaignId, new Map());
        const months = campaigns.get(campaignId);
        months.set(month, (months.get(month) || 0) + 1);
    }
    const eligible=tracker.rows.filter(row=>{
        const check=tracker.checks?.[row.sourceRow],age=now-Date.parse(check?.checkedAt);
        return ids.has(row.sourceRow)&&(cover||assigned(row,prefs))&&!row.issue&&row.reccied.trim().toLowerCase()!=='yes'&&check?.state==='ready'&&check.reconciled==='1'&&check.buyStatus==='SUCCESSFUL'&&age>=0&&age<300000&&duplicateCounts.get(row.dNumber)?.get(row.campaignId)?.get(row.month)===1;
    });
    const assertOptIn=async()=>{context.assertActive();const settings=(await chrome.storage.local.get('reccieAutomation')).reccieAutomation;if(!settings?.autoMark||(request.financial&&!settings.afterFinancial))throw Error('Automatic tracker updates were switched off.');if(cover&&(!settings.autoCover||(assignToMe&&!settings.assignCover)||await verifiedCoverAccount()!==cover.email))throw Error('Cover settings or Google account changed. Check the tracker manually.');
        if(clearComments&&!settings.clearCommentsOnMarkYes)throw Error('Automatic comment removal was switched off. Verify again.');};
    let current=tracker,saved=0,pending=0,error='';
    const triggerLabel=request.financial?'Actualise confirm':'Verify Reccie Status';
    const dNumbers=eligible.slice(0,20).map(r=>r.dNumber);
    const campaigns=[...new Set(eligible.map(r=>r.campaignId).filter(Boolean))];
    const singleCampaignId=campaigns.length===1?campaigns[0]:'';
    for(let offset=0;offset<eligible.length;offset+=100){
        const rows=eligible.slice(offset,offset+100);let requestId;
        try{
            await assertOptIn();
            const latest=(await chrome.storage.local.get([key,mode==='main'?'recciePreferences':`${key}:preferences`]));
            const latestPrefs=await assignmentPrefs(latest[mode==='main'?'recciePreferences':`${key}:preferences`],latest[key]);
            if(prefs?.writerEmail!==latestPrefs?.writerEmail)throw Error('Google account changed. Verify again.');
            if(latest[key]?.revision!==current.revision)throw Error('The report changed before saving. Verify again.');
            if(rows.some(row=>(!cover&&!assigned(row,latestPrefs))||Date.now()-Date.parse(latest[key]?.checks?.[row.sourceRow]?.checkedAt)>=300000))throw Error('Assignment or verification freshness changed before saving. Verify again.');
            const beforeCommit=async()=>{
                await assertOptIn();
                if(prefs?.writerEmail){
                    const live=await assignmentPrefs(rawPrefs,current);
                    if(live.writerEmail!==prefs.writerEmail)throw Error('Google account changed. Verify again.');
                }
            };
            const remaining=eligible.slice(offset+100).map(({dNumber,campaignId,month})=>({dNumber,campaignId,month}));
            const writeMeta={financial:!!request.financial,...(cover?{cover}:{}),remaining};
            let result;
            for(let busyAttempt=0;;busyAttempt++){
                requestId=crypto.randomUUID();
                await saveAutoReceipt(requestId,mode,request.month,writeMeta);
                await chrome.storage.local.set({reccieAutomationLastRun:{at:new Date().toISOString(),state:'saving',mode,month:request.month,rowIds:rows.map(r=>r.sourceRow),message:`Saving ${rows.length} D numbers; ${eligible.length-offset-rows.length} remaining.`}});
                try{
                    result=await dispatchTrackerWrite({operation:'autoCommitTrackerWrite',requestId,mode,month:request.month,revision:current.revision,rowIds:rows.map(r=>r.sourceRow),...(assignToMe?{assignToMe:true}:{}),...(clearComments?{clearComments:true}:{})},{...context,automatic:true,beforeCommit});
                    break;
                }catch(failure){
                    if(failure.code==='BUSY_TRY_AGAIN'){
                        await clearAutoReceipt(requestId);
                        requestId=undefined;
                        if(busyAttempt<2){
                            await appendReccieActivity({trigger:triggerLabel,mode,month:request.month,campaignId:singleCampaignId||rows[0]?.campaignId||'',dNumbers:rows.slice(0,20).map(r=>r.dNumber),status:`Lock busy (retry ${busyAttempt+1}/2)`,tone:'amber',detail:failure.message||'Another tracker save held the sheet lock.'});
                            await new Promise(resolve=>setTimeout(resolve,2000));
                            await assertOptIn();
                            continue;
                        }
                        throw failure;
                    }
                    if(failure.code==='INVALID_REQUEST'||failure.message==='INVALID_REQUEST'){
                        await clearAutoReceipt(requestId);
                        requestId=undefined;
                        const preview=await dispatchTrackerWrite({operation:'previewTrackerWrite',mode,month:request.month,revision:current.revision,rowIds:rows.map(r=>r.sourceRow),...(assignToMe?{assignToMe:true}:{}),...(clearComments?{clearComments:true}:{})},{...context,automatic:true});
                        requestId=preview.write.requestId;await assertOptIn();
                        await saveAutoReceipt(requestId,mode,request.month,writeMeta);
                        try{result=await dispatchTrackerWrite({operation:'commitTrackerWrite',mode,month:request.month,revision:current.revision,requestId},{...context,automatic:true,beforeCommit});}
                        catch(commitFailure){
                            if(commitFailure.code!=='TRANSPORT_UNCERTAIN')throw commitFailure;
                            result=await dispatchTrackerWrite({operation:'trackerWriteStatus',mode,month:request.month,requestId},context);
                        }
                        break;
                    }else if(failure.code==='TRANSPORT_UNCERTAIN'){
                        result=await dispatchTrackerWrite({operation:'trackerWriteStatus',mode,month:request.month,requestId},context);
                        if(result.write?.state==='pending'){
                            await new Promise(resolve=>setTimeout(resolve,8000));
                            result=await dispatchTrackerWrite({operation:'trackerWriteStatus',mode,month:request.month,requestId},context);
                        }
                        break;
                    }else{throw failure;}
                }
            }
            if(result.tracker)current=result.tracker;
            if(result.write.state!=='complete'){pending++;break;}
            await clearAutoReceipt(requestId);
            const unsuccessful=result.write.results.find(r=>!r.confirmed);
            if(unsuccessful)error=unsuccessful.reason||'Some tracker rows were not saved. Review them manually.';
            saved+=result.write.results.filter(r=>r.confirmed&&r.state==='updated').length;
        }catch(failure){error=failure.message;if(requestId){pending++;}break;}
    }
    current.lastAutoUpdate={at:new Date().toISOString(),saved,pending,error,eligible:eligible.length,dNumbers,...(singleCampaignId?{campaignId:singleCampaignId}:{})};
    if(eligible.length){
        const tone=(error||pending>0)?'amber':saved>0?'green':'amber';
        const status=error?'Update failed':pending>0?'Pending confirmation':`Saved ${saved} Yes`;
        const detail=error||(pending>0?'Write pending confirmation from Google Apps Script.':`Marked ${saved} ${saved===1?'D number':'D numbers'} Yes in tracker.`);
        await appendReccieActivity({at:current.lastAutoUpdate.at,trigger:triggerLabel,mode,month:request.month,campaignId:singleCampaignId,dNumbers,status,tone,detail});
    }
    await context.queueWrite(async()=>{const latest=(await chrome.storage.local.get(key))[key];if(latest?.revision===current.revision){latest.lastAutoUpdate=current.lastAutoUpdate;await chrome.storage.local.set({[key]:latest,[`${key}:${request.month}`]:latest});}});
    return current;
}

// One record per request prevents another manual save replacing recovery state.
export async function saveAutoReceipt(requestId,mode,month,continuation={}){
    const key='reccieAutoReceipt:'+requestId;
    await chrome.storage.local.set({[key]:{requestId,mode,month,attempts:0,due:Date.now()+60000,...continuation}});
    await chrome.alarms.create(RECCIE_ALARM+'receipt:'+requestId,{when:Date.now()+60000});
}
export async function clearAutoReceipt(requestId){await chrome.storage.local.remove('reccieAutoReceipt:'+requestId);await chrome.alarms.clear(RECCIE_ALARM+'receipt:'+requestId);}
