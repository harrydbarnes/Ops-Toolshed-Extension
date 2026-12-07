jest.mock('../background/feature-mode',()=>({isFeatureModeActive:()=>true}));
jest.mock('../background/reccie-writes',()=>({dispatchTrackerWrite:jest.fn(),getSharedChecks:jest.fn(async()=>({})),putSharedChecks:jest.fn(async()=>0)}));
const {dispatchTrackerWrite,putSharedChecks}=require('../background/reccie-writes');
const {scheduleFinancialVerification,runReccieAlarm,restoreReccieAlarms,handlePassiveActualise}=require('../background/reccies');
const {RECCIE_ALARM}=require('../background/reccie-automation');
describe('financial verification jobs',()=>{
    let state,sender;
    beforeEach(()=>{
        state={reccieAutomation:{afterFinancial:true}};sender={id:chrome.runtime.id,tab:{id:42},frameId:0,url:'https://go.mediaocean.com/campaign-management/#campaign-id=CP3G9KS&ptb-ctx=actualize&mos=2026-09-01'};
        chrome.storage.local.get=jest.fn(async()=>structuredClone(state));chrome.storage.local.set=jest.fn(async value=>Object.assign(state,structuredClone(value)));
        chrome.storage.sync.get=jest.fn(async()=>({allFeaturesDisabled:false,onboardingAudience:'prisma'}));chrome.alarms.create=jest.fn(async()=>{});
        chrome.storage.local.remove=jest.fn(async key=>{delete state[key];});chrome.alarms.clear=jest.fn(async()=>{});dispatchTrackerWrite.mockReset();putSharedChecks.mockClear();
    });
    afterEach(()=>{delete global.fetch;});
    const schedule=async(request={changes:[{month:'2026-09',placementIds:['P3FLH1P']}]},from=sender)=>{const response=jest.fn();await scheduleFinancialVerification(request,from,response);return response.mock.calls[0][0];};
    test('stores a campaign/month job 6 seconds ahead and repeated requests replace it',async()=>{
        const before=Date.now(),result=await schedule();expect(result).toMatchObject({status:'success',scheduled:true});expect(result.due-before).toBeGreaterThanOrEqual(6000);
        await schedule();expect(Object.keys(state.reccieFinancialJobs)).toEqual(['CP3G9KS:2026-09']);expect(chrome.alarms.create).toHaveBeenCalledWith(RECCIE_ALARM+'CP3G9KS:2026-09',expect.objectContaining({when:expect.any(Number)}));
    });
    test('multi-month confirmed changes remain campaign scoped and opt-out schedules nothing',async()=>{
        await schedule({changes:[{month:'2026-09',placementIds:['P3FLH1P']},{month:'2026-10',placementIds:['P3FLH1T']}]});expect(state.reccieFinancialJobs['CP3G9KS:2026-10'].placementIds).toEqual(['P3FLH1T']);
        state.reccieAutomation.afterFinancial=false;chrome.alarms.create.mockClear();expect(await schedule()).toMatchObject({scheduled:false});expect(chrome.alarms.create).not.toHaveBeenCalled();
    });
    test.each(['https://evil.test/#campaign-id=CP3G9KS&ptb-ctx=actualize','https://go.mediaocean.com/campaign-management/#campaign-id=CP3G9KS&ptb-ctx=digital'])('rejects untrusted context %s',async url=>{expect(await schedule({}, {...sender,url})).toMatchObject({status:'error'});expect(chrome.alarms.create).not.toHaveBeenCalled();});
    test('an early alarm defers until due; disabling the setting discards the due job',async()=>{
        const result=await schedule();await runReccieAlarm({name:RECCIE_ALARM+'CP3G9KS:2026-09'});expect(state.reccieFinancialJobs['CP3G9KS:2026-09']).toBeDefined();
        state.reccieFinancialJobs['CP3G9KS:2026-09'].due=Date.now()-1;state.reccieAutomation.afterFinancial=false;await runReccieAlarm({name:RECCIE_ALARM+'CP3G9KS:2026-09'});expect(state.reccieFinancialJobs).toEqual({});
    });
    test('restores durable pending alarms on browser startup',async()=>{await schedule();chrome.alarms.create.mockClear();await restoreReccieAlarms();expect(chrome.alarms.create).toHaveBeenCalledWith(RECCIE_ALARM+'CP3G9KS:2026-09',expect.any(Object));});
    const record=(placementNumber,dNumber,status='SUCCESSFUL',reconciled='1')=>({fields:Object.entries({placementNumber,buySerialNumber:dNumber,month:'2026-09',okToPay:reconciled,buyStatus:status}).map(([id,value])=>({id,value}))});
    const setupCheck=(nodes, status=200)=>{
        state.reccieTracker={revision:'r1',month:'2026-09',source:{type:'google'},checks:{},rows:[
            {sourceRow:2,dNumber:'D03120200',campaignId:'CP3G9KS',month:'2026-09',ops:'Harry',reccied:'No'},
            {sourceRow:3,dNumber:'D03120201',campaignId:'CP3G9KS',month:'2026-09',ops:'Harry',reccied:'No'}]};
        state.recciePreferences={person:'Harry',assignment:'ops'};
        global.fetch=jest.fn(async url=>url.includes('publicforui')
            ? {ok:true,json:async()=>({publicId:'CP3G9KS',id:123})}
            : {ok:status===200,status,json:async()=>({status:0,nodes,total:nodes.length})});
    };
    const runDue=async()=>{state.reccieFinancialJobs['CP3G9KS:2026-09'].due=Date.now()-1;await runReccieAlarm({name:RECCIE_ALARM+'CP3G9KS:2026-09'});};
    test.each([false, true])('checks the live sheet before flagging a late booking (present: %s)', async present => {
        setupCheck([record('P3FLH1P','D03155229')]);
        state.reccieTracker.rows.forEach(row => { row.campaignId = 'CPOTHER'; });
        state.reccieTracker.source.url = 'https://docs.google.com/spreadsheets/d/test_report_123456789012345/edit?gid=12';
        chrome.permissions = {contains: jest.fn(async () => true)};
        const prismaFetch = global.fetch.getMockImplementation();
        const csv = [
            'Serial Number,Campaign ID Mediaocean,Buyer Name,Ops Assigned,Group,Reccied',
            'D03120200,CPOTHER,Buyer,Harry,Group,No',
            ...(present ? ['D03155229,CP3G9KS,Buyer,Another person,Group,No'] : []),
        ].join('\n');
        global.fetch.mockImplementation(async url => url.startsWith('https://docs.google.com/')
            ? {ok:true, headers:{get:()=>'text/csv'}, text:async()=>csv}
            : prismaFetch(url));
        await schedule();
        await runDue();
        expect(global.fetch.mock.calls.filter(([url]) => url.startsWith('https://docs.google.com/'))).toHaveLength(1);
        if (present) {
            expect(state.reccieAutomationLastRun.state).toBe('skipped');
        } else {
            expect(state.reccieAutomationLastRun).toMatchObject({kind:'missing-main-booking', month:'2026-09', state:'attention'});
            expect(state.reccieAutomationLastRun.message).toMatch(/Sept? booking missing from the Reccie Tracker sheet: D03155229/);
        }
        expect(dispatchTrackerWrite).not.toHaveBeenCalled();
    });
    test('a booking already in the report under another person produces no missing-booking notice', async () => {
        setupCheck([record('P3FLH1P','D03120200')]);
        state.reccieTracker.source.url = 'https://docs.google.com/spreadsheets/d/test_report_123456789012345/edit?gid=12';
        state.reccieTracker.rows.forEach(row => { row.ops = 'Another person'; });
        await schedule();
        await runDue();
        expect(state.reccieAutomationLastRun.state).toBe('skipped');
        expect(global.fetch.mock.calls.every(([url]) => !url.startsWith('https://docs.google.com/'))).toBe(true);
        expect(dispatchTrackerWrite).not.toHaveBeenCalled();
    });
    test('an update outside the Main Tracker month does not show a notice or look up bookings', async () => {
        setupCheck([]);
        state.reccieTracker.month = '2026-10';
        const existing = {kind:'missing-main-booking', month:'2026-10', state:'attention'};
        state.reccieAutomationLastRun = existing;
        await schedule();
        await runDue();
        expect(state.reccieAutomationLastRun).toEqual(existing);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(state.reccieFinancialJobs).toEqual({});
    });
    test.each([false,true])('All covers only the placement confirmed in Actualise, reassign %s',async assign=>{
        setupCheck([record('P3FLH1P','D03120200'),record('P3FLH1Q','D03120201')]);
        state.recciePreferences.person='__all__';
        state.reccieAutomation={afterFinancial:true,autoMark:true,autoCover:true,assignCover:assign};
        state.reccieConfirmedWriterIdentity='jett.hudson@wppmedia.com';
        await chrome.storage.session.set({recciePerUserWriterIdentity:state.reccieConfirmedWriterIdentity});
        dispatchTrackerWrite.mockResolvedValue({write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
        await schedule();await runDue();
        expect(dispatchTrackerWrite.mock.calls.map(([r])=>r.operation)).toEqual(['autoCommitTrackerWrite']);
        const writeReq=dispatchTrackerWrite.mock.calls[0][0];
        expect(writeReq.rowIds).toEqual([2]);
        expect(!!writeReq.assignToMe).toBe(assign);
        expect(state.reccieTracker.checks[3]).toBeUndefined();
        await chrome.storage.session.remove('recciePerUserWriterIdentity');
    });
    test('passive Actualise load cancels pending financial alarm and triggers immediate autoMarkVerified',async()=>{
        setupCheck([]);
        state.reccieAutomation={afterFinancial:true,autoMark:true};
        dispatchTrackerWrite.mockResolvedValue({write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
        await schedule();
        expect(state.reccieFinancialJobs['CP3G9KS:2026-09']).toBeDefined();
        const response=jest.fn();
        await handlePassiveActualise({
            campaignId:'CP3G9KS',numericCampaignId:'123',requestMonth:'2026-09',total:1,
            records:[{buySerialNumber:'D03120200',month:'2026-09',okToPay:'1',buyStatus:'SUCCESSFUL',placementNumber:'P3FLH1P'}]
        },sender,response);
        expect(response).toHaveBeenCalledWith({status:'success',updated:2});
        expect(state.reccieFinancialJobs).toEqual({});
        expect(chrome.alarms.clear).toHaveBeenCalledWith(RECCIE_ALARM+'CP3G9KS:2026-09');
        expect(dispatchTrackerWrite.mock.calls.map(([r])=>r.operation)).toEqual(['autoCommitTrackerWrite']);
        expect(dispatchTrackerWrite.mock.calls[0][0].rowIds).toEqual([2]);
        expect(state.reccieCampaignIdCache).toEqual({CP3G9KS:'123'});
        expect(state.reccieAutomationLastRun).toMatchObject({state:'complete',campaignId:'CP3G9KS'});
    });
    test.each(['off','account changed','disabled after confirming'])('does not cover another person when %s',async condition=>{
        setupCheck([record('P3FLH1P','D03120200')]);
        state.recciePreferences.person='__all__';
        state.reccieAutomation={afterFinancial:true,autoMark:true,autoCover:condition!=='off'};
        state.reccieConfirmedWriterIdentity='jett.hudson@wppmedia.com';
        await chrome.storage.session.set({recciePerUserWriterIdentity:state.reccieConfirmedWriterIdentity});
        await schedule();
        if(condition==='account changed')await chrome.storage.session.set({recciePerUserWriterIdentity:'other@wppmedia.com'});
        if(condition==='disabled after confirming')state.reccieAutomation.autoCover=false;
        await runDue();expect(dispatchTrackerWrite).not.toHaveBeenCalled();
        await chrome.storage.session.remove('recciePerUserWriterIdentity');
    });
    test('retries a missing changed placement alongside a ready placement, then completes when it appears',async()=>{
        const nodes=[record('P3FLH1P','D03120200')];setupCheck(nodes);
        await schedule({changes:[{month:'2026-09',placementIds:['P3FLH1P','P3FLH1Q']}]});
        await runDue();expect(state.reccieFinancialJobs['CP3G9KS:2026-09'].attempts).toBe(1);
        expect(state.reccieAutomationLastRun.message).toContain('not found');
        nodes.push(record('P3FLH1Q','D03120201'));await runDue();
        expect(state.reccieFinancialJobs).toEqual({});expect(state.reccieAutomationLastRun.state).toBe('complete');
    });
    test('missing placements stop after three attempts and require attention',async()=>{
        setupCheck([]);await schedule();
        await runDue();await runDue();await runDue();
        expect(state.reccieFinancialJobs).toEqual({});expect(state.reccieAutomationLastRun.state).toBe('attention');
    });
    test('processing retries, but a failed placement and access errors do not',async()=>{
        setupCheck([record('P3FLH1P','D03120200','PENDING')]);await schedule();await runDue();
        expect(state.reccieFinancialJobs['CP3G9KS:2026-09'].attempts).toBe(1);
        setupCheck([record('P3FLH1P','D03120200','FAILED')]);await runDue();expect(state.reccieFinancialJobs).toEqual({});
        setupCheck([],403);await schedule();await runDue();expect(state.reccieFinancialJobs).toEqual({});expect(state.reccieAutomationLastRun.state).toBe('attention');
    });
    test('receipt polling is bounded and never repeats an uncertain commit',async()=>{
        state['reccieAutoReceipt:pending']={requestId:'pending',mode:'main',month:'2026-09',attempts:0};
        dispatchTrackerWrite.mockResolvedValue({write:{state:'pending'}});
        for(let attempt=0;attempt<4;attempt++)await runReccieAlarm({name:RECCIE_ALARM+'receipt:pending'});
        expect(dispatchTrackerWrite).toHaveBeenCalledTimes(3);
        expect(dispatchTrackerWrite.mock.calls.every(([request])=>request.operation==='trackerWriteStatus')).toBe(true);
        expect(state.reccieAutomationLastRun.state).toBe('attention');
    });
    test('completed receipt clears recovery safely when automatic updates were revoked',async()=>{
        state['reccieAutoReceipt:done']={requestId:'done',mode:'main',month:'2026-09',attempts:0,remaining:[{dNumber:'D03120200',campaignId:'CP3G9KS',month:'2026-09'}]};
        dispatchTrackerWrite.mockResolvedValue({write:{state:'complete'}});
        await runReccieAlarm({name:RECCIE_ALARM+'receipt:done'});
        expect(state['reccieAutoReceipt:done']).toBeUndefined();expect(dispatchTrackerWrite).toHaveBeenCalledTimes(1);
    });
    test('retries scheduled financial job when tracker lock returns BUSY_TRY_AGAIN',async()=>{
        jest.useFakeTimers({now:new Date('2026-09-15T10:00:00Z')});
        try{
            setupCheck([record('P3FLH1P','D03120200')]);
            state.reccieAutomation={afterFinancial:true,autoMark:true};
            const busyError=Object.assign(Error('Another tracker save is running. Wait a moment, then try again.'),{code:'BUSY_TRY_AGAIN'});
            dispatchTrackerWrite.mockRejectedValue(busyError);
            await schedule();
            const firstRun=runDue();
            await jest.runAllTimersAsync();
            await firstRun;
            expect(state.reccieFinancialJobs['CP3G9KS:2026-09'].attempts).toBe(1);
            expect(state.reccieAutomationLastRun).toMatchObject({state:'scheduled',campaignId:'CP3G9KS',months:['2026-09']});
            expect(Object.keys(state).filter(k=>k.startsWith('reccieAutoReceipt:'))).toEqual([]);

            dispatchTrackerWrite.mockResolvedValue({write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
            const secondRun=runDue();
            await jest.runAllTimersAsync();
            await secondRun;
            expect(state.reccieFinancialJobs).toEqual({});
            expect(state.reccieAutomationLastRun).toMatchObject({state:'complete',campaignId:'CP3G9KS'});
        }finally{jest.useRealTimers();}
    });
    test('receipt recovery clears pending lastAutoUpdate on complete, not_started, and exhausted checks',async()=>{
        setupCheck([]);
        state.reccieTracker.lastAutoUpdate={at:'2026-12-07T16:00:00Z',saved:0,pending:1,error:''};
        state['reccieAutoReceipt:done2']={requestId:'done2',mode:'main',month:'2026-09',attempts:0};
        dispatchTrackerWrite.mockResolvedValueOnce({write:{state:'complete'}});
        await runReccieAlarm({name:RECCIE_ALARM+'receipt:done2'});
        expect(state.reccieTracker.lastAutoUpdate.pending).toBe(0);
        expect(state['reccieAutoReceipt:done2']).toBeUndefined();

        state.reccieTracker.lastAutoUpdate.pending=1;
        state['reccieAutoReceipt:ns']={requestId:'ns',mode:'main',month:'2026-09',attempts:0};
        dispatchTrackerWrite.mockResolvedValueOnce({write:{state:'not_started'}});
        await runReccieAlarm({name:RECCIE_ALARM+'receipt:ns'});
        expect(state.reccieTracker.lastAutoUpdate.pending).toBe(0);
        expect(state['reccieAutoReceipt:ns']).toBeUndefined();

        state.reccieTracker.lastAutoUpdate.pending=1;
        state['reccieAutoReceipt:stuck']={requestId:'stuck',mode:'main',month:'2026-09',attempts:2};
        dispatchTrackerWrite.mockResolvedValueOnce({write:{state:'pending'}});
        await runReccieAlarm({name:RECCIE_ALARM+'receipt:stuck'});
        expect(state.reccieTracker.lastAutoUpdate.pending).toBe(0);
        expect(state.reccieTracker.lastAutoUpdate.error).toContain('three checks');
    });
});
test('retry policy distinguishes processing and temporary errors from access, mismatches and unreconciled lines',()=>{
    const {retryableReccieCheck}=require('../background/reccies');
    expect(retryableReccieCheck({state:'error',message:'Request timed out'})).toBe(true);
    expect(retryableReccieCheck({state:'outstanding',reconciled:'1',buyStatus:'PENDING'})).toBe(true);
    for(const check of [{state:'error',message:'Access denied (403)'},{state:'review',message:'Multiple Prisma matches'},{state:'outstanding',reconciled:'0',buyStatus:'PENDING'},{state:'outstanding',reconciled:'1',buyStatus:'FAILED'}])expect(retryableReccieCheck(check)).toBe(false);
});
