jest.mock('../background/reccie-writes',()=>({dispatchTrackerWrite:jest.fn()}));
const {dispatchTrackerWrite}=require('../background/reccie-writes');
const {autoMarkVerified,assigned}=require('../background/reccie-automation');
describe('automatic tracker updates',()=>{
    let state,tracker,context;
    beforeEach(()=>{
        tracker={revision:'r1',month:'2026-09',source:{type:'google'},rows:[{sourceRow:2,dNumber:'D03120200',campaignId:'CP3G9KS',month:'2026-09',ops:'Harry',reccied:'No'}],checks:{2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:new Date().toISOString()}}};
        state={reccieAutomation:{autoMark:true},recciePreferences:{person:'Harry',assignment:'ops'},reccieTracker:tracker};
        chrome.storage.local.get=jest.fn(async()=>structuredClone(state));chrome.storage.local.set=jest.fn(async data=>Object.assign(state,structuredClone(data)));chrome.storage.local.remove=jest.fn(async key=>{delete state[key];});
        chrome.alarms.create=jest.fn(async()=>{});chrome.alarms.clear=jest.fn(async()=>{});
        context={queueWrite:fn=>fn(),assertActive:()=>{}};
        dispatchTrackerWrite.mockReset().mockImplementation(async request=>request.operation==='previewTrackerWrite'?{write:{requestId:'01234567-89ab-cdef-0123-456789abcdef'}}:{tracker,write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
    });
    const run=()=>autoMarkVerified(tracker,{mode:'main',month:'2026-09',rowIds:[2]},context);
    test('Main Tracker uses single-call autoCommit with the verified report month',async()=>{
        await autoMarkVerified(tracker,{rowIds:[2]},context);
        expect(dispatchTrackerWrite.mock.calls.map(([r])=>[r.operation,r.month])).toEqual([
            ['autoCommitTrackerWrite','2026-09']
        ]);
        expect(state['reccieTracker:2026-09'].lastAutoUpdate.saved).toBe(1);
    });
    describe('All assignments',()=>{
        const original=chrome.storage.session;
        beforeEach(()=>{
            state.recciePreferences.person='__all__';
            state.reccieConfirmedWriterIdentity='harry.barnes@wppmedia.com';
            chrome.storage.session={get:jest.fn(async()=>({recciePerUserWriterIdentity:'harry.barnes@wppmedia.com'}))};
        });
        afterEach(()=>{chrome.storage.session=original;});
        test.each(['ops','buyer','group'])('only marks the verified writer in the %s column',async role=>{
            state.recciePreferences.assignment=role;
            tracker.rows[0][role]='Harry';
            tracker.rows.push({...tracker.rows[0],sourceRow:3,dNumber:'D03120201',[role]:'Other'});
            tracker.checks[3]={...tracker.checks[2]};
            await autoMarkVerified(tracker,{rowIds:[2,3]},context);
            expect(dispatchTrackerWrite.mock.calls[0][0].rowIds).toEqual([2]);
            expect(tracker.lastAutoUpdate.saved).toBe(1);
        });
        test('skips missing and mismatched sessions and ambiguous labels',async()=>{
            chrome.storage.session.get.mockResolvedValueOnce({}).mockResolvedValueOnce({recciePerUserWriterIdentity:'other.user@wppmedia.com'});
            await run();await run();
            tracker.rows.push({...tracker.rows[0],sourceRow:3,dNumber:'D03120202',ops:'Harry Jones'});
            await run();
            expect(dispatchTrackerWrite).not.toHaveBeenCalled();
        });
    });
    test('comment clearing is requested only with its separate opt-in',async()=>{
        state.reccieAutomation.clearCommentsOnMarkYes=true;
        await run();
        expect(dispatchTrackerWrite).toHaveBeenCalledWith(expect.objectContaining({operation:'autoCommitTrackerWrite',clearComments:true}),expect.anything());
    });
    test('turning comment removal off before commit prevents the clearing save',async()=>{
        state.reccieAutomation.clearCommentsOnMarkYes=true;
        chrome.storage.local.set.mockImplementation(async data=>{Object.assign(state,structuredClone(data));if(data.reccieAutomationLastRun)state.reccieAutomation.clearCommentsOnMarkYes=false;});
        dispatchTrackerWrite.mockImplementation(async(request,options)=>{
            await options.beforeCommit();throw Error('Commit should be cancelled');
        });
        const result=await run();expect(result.lastAutoUpdate.saved).toBe(0);expect(result.lastAutoUpdate.error).toContain('comment removal was switched off');
    });
    test('late opt-out during progress persistence is rejected by the final commit guard',async()=>{
        chrome.storage.local.set.mockImplementation(async data=>{Object.assign(state,structuredClone(data));if(data.reccieAutomationLastRun)state.reccieAutomation.autoMark=false;});
        dispatchTrackerWrite.mockImplementation(async(request,options)=>{
            await options.beforeCommit();throw Error('Commit should be cancelled');
        });
        const result=await run();expect(result.lastAutoUpdate.saved).toBe(0);expect(result.lastAutoUpdate.error).toContain('switched off');
    });
    test('pending batch preserves remaining stable identities without repeating commit',async()=>{
        const seed=tracker.rows[0];
        tracker.rows=Array.from({length:101},(_,index)=>({...seed,sourceRow:index+2,dNumber:`D${3100000+index}`}));
        tracker.checks=Object.fromEntries(tracker.rows.map(row=>[row.sourceRow,{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:new Date().toISOString()}]));
        dispatchTrackerWrite.mockResolvedValue({write:{state:'pending',results:[]}});
        await autoMarkVerified(tracker,{mode:'main',month:'2026-09',rowIds:tracker.rows.map(row=>row.sourceRow)},context);
        const receiptKey=Object.keys(state).find(k=>k.startsWith('reccieAutoReceipt:'));
        expect(state[receiptKey].remaining).toEqual([{dNumber:'D3100100',campaignId:seed.campaignId,month:seed.month}]);
        expect(dispatchTrackerWrite.mock.calls.filter(([request])=>request.operation==='autoCommitTrackerWrite')).toHaveLength(1);
    });
    test.each(['dNumber', 'campaignId', 'month'])('different %s values do not count as duplicate tracker rows', async field => {
        tracker.rows.push({ ...tracker.rows[0], sourceRow: 3, [field]: 'different' });
        await run();
        expect(dispatchTrackerWrite.mock.calls[0][0].rowIds).toEqual([2]);
    });
    test('duplicate keys include unselected and unassigned rows', async () => {
        tracker.rows.push({ ...tracker.rows[0], sourceRow: 3, ops: 'Other' });
        await run();
        expect(dispatchTrackerWrite).not.toHaveBeenCalled();
    });
    test('key fields are compared separately, without delimiter collisions', async () => {
        tracker.rows[0].dNumber = 'D/a'; tracker.rows[0].campaignId = 'b';
        tracker.rows.push({ ...tracker.rows[0], sourceRow: 3, dNumber: 'D', campaignId: 'a/b' });
        await run();
        expect(dispatchTrackerWrite.mock.calls[0][0].rowIds).toEqual([2]);
    });
    test('preserves strict field equality for missing and non-matching values', async () => {
        tracker.rows[0].month = undefined;
        tracker.rows.push({ ...tracker.rows[0], sourceRow: 3, month: null });
        await run();
        expect(dispatchTrackerWrite.mock.calls[0][0].rowIds).toEqual([2]);
        dispatchTrackerWrite.mockClear();
        tracker.rows[0].month = NaN;
        await run();
        expect(dispatchTrackerWrite).not.toHaveBeenCalled();
    });
    test('requires opt-in and uses single-call autoCommit with a durable receipt',async()=>{
        state.reccieAutomation.autoMark=false;await run();expect(dispatchTrackerWrite).not.toHaveBeenCalled();
        state.reccieAutomation.autoMark=true;const result=await run();expect(result.lastAutoUpdate.saved).toBe(1);
        expect(dispatchTrackerWrite.mock.calls.map(([r])=>r.operation)).toEqual(['autoCommitTrackerWrite']);
        expect(dispatchTrackerWrite.mock.calls[0][1].automatic).toBe(true);
        expect(chrome.storage.local.set.mock.calls.some(([data])=>Object.keys(data).some(key=>key.startsWith('reccieAutoReceipt:')))).toBe(true);
    });
    test.each(['failed','unreconciled','stale','other-person','duplicate','csv','already-yes'])('does not write %s rows',async reason=>{
        if(reason==='failed')tracker.checks[2].state='error';if(reason==='unreconciled')tracker.checks[2].reconciled='0';if(reason==='stale')tracker.checks[2].checkedAt='2020-01-01T00:00:00Z';if(reason==='other-person')tracker.rows[0].ops='Other';if(reason==='duplicate')tracker.rows.push({...tracker.rows[0],sourceRow:3});if(reason==='csv')tracker.source.type='csv';if(reason==='already-yes')tracker.rows[0].reccied='Yes';
        state.reccieTracker=tracker;await run();expect(dispatchTrackerWrite).not.toHaveBeenCalled();
    });
    test('falls back to preview/commit on older service INVALID_REQUEST and blocks commit if turned off during preview',async()=>{
        dispatchTrackerWrite.mockImplementation(async request=>{
            if(request.operation==='autoCommitTrackerWrite')throw Object.assign(Error('INVALID_REQUEST'),{code:'INVALID_REQUEST'});
            if(request.operation==='previewTrackerWrite'){state.reccieAutomation.autoMark=false;return {write:{requestId:'01234567-89ab-cdef-0123-456789abcdef'}};}
            return {tracker,write:{state:'complete',results:[{state:'updated',confirmed:true}]}};
        });
        const result=await run();
        expect(dispatchTrackerWrite.mock.calls.map(([r])=>r.operation)).toEqual(['autoCommitTrackerWrite','previewTrackerWrite']);
        expect(result.lastAutoUpdate.error).toContain('switched off');
    });
    test('a timed-out autoCommit reads status, rechecks once after 8s, and never repeats a write',async()=>{
        jest.useFakeTimers({now:new Date('2026-09-15T10:00:00Z')});
        try{
            tracker.checks[2].checkedAt=new Date().toISOString();
            dispatchTrackerWrite.mockImplementation(async request=>{if(request.operation==='autoCommitTrackerWrite')throw Object.assign(Error('Transport failed with arbitrary wording'), {code:'TRANSPORT_UNCERTAIN'});return {write:{state:'pending',results:[]}};});
            const pendingPromise=run();
            await jest.runAllTimersAsync();
            const result=await pendingPromise;
            expect(result.lastAutoUpdate.pending).toBe(1);
            expect(dispatchTrackerWrite.mock.calls.map(([r])=>r.operation)).toEqual(['autoCommitTrackerWrite','trackerWriteStatus','trackerWriteStatus']);

            dispatchTrackerWrite.mockReset()
                .mockRejectedValueOnce(Object.assign(Error('Transport failed'),{code:'TRANSPORT_UNCERTAIN'}))
                .mockResolvedValueOnce({write:{state:'pending',results:[]}})
                .mockResolvedValueOnce({tracker,write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
            const recoverPromise=run();
            await jest.runAllTimersAsync();
            const recovered=await recoverPromise;
            expect(recovered.lastAutoUpdate).toMatchObject({saved:1,pending:0,error:''});
        }finally{jest.useRealTimers();}
    });
    test('assignment matching requires a selected person and supported role',()=>{expect(assigned({ops:'Harry'},{person:'harry',assignment:'any'})).toBe(true);expect(assigned({ops:'Harry'},{assignment:'ops'})).toBe(false);expect(assigned({ops:'Harry'},{person:'__all__',assignment:'ops'})).toBe(false);});
    test('retries BUSY_TRY_AGAIN and clears unused receipts without marking pending',async()=>{
        jest.useFakeTimers({now:new Date('2026-09-15T10:00:00Z')});
        try{
            tracker.checks[2].checkedAt=new Date().toISOString();
            const busyError=Object.assign(Error('Another tracker save is running. Wait a moment, then try again.'),{code:'BUSY_TRY_AGAIN'});
            dispatchTrackerWrite
                .mockRejectedValueOnce(busyError)
                .mockResolvedValueOnce({tracker,write:{state:'complete',results:[{state:'updated',confirmed:true}]}});
            const retryPromise=run();
            await jest.runAllTimersAsync();
            const recovered=await retryPromise;
            expect(dispatchTrackerWrite).toHaveBeenCalledTimes(2);
            expect(recovered.lastAutoUpdate).toMatchObject({saved:1,pending:0,error:''});
            expect(Object.keys(state).filter(k=>k.startsWith('reccieAutoReceipt:'))).toEqual([]);

            dispatchTrackerWrite.mockReset().mockRejectedValue(busyError);
            const exhaustedPromise=run();
            await jest.runAllTimersAsync();
            const exhausted=await exhaustedPromise;
            expect(dispatchTrackerWrite).toHaveBeenCalledTimes(3);
            expect(exhausted.lastAutoUpdate).toMatchObject({saved:0,pending:0,error:busyError.message});
            expect(Object.keys(state).filter(k=>k.startsWith('reccieAutoReceipt:'))).toEqual([]);
        }finally{jest.useRealTimers();}
    });
    test('verifiedCoverAccount restores missing session identity via passive connection check',async()=>{
        const {verifiedCoverAccount}=require('../background/reccie-automation');
        chrome.storage.local.get=jest.fn(async()=>({reccieConfirmedWriterIdentity:'harry@example.com'}));
        let sessionEmail=null;
        chrome.storage.session.get=jest.fn(async()=>({recciePerUserWriterIdentity:sessionEmail}));
        dispatchTrackerWrite.mockImplementationOnce(async req=>{
            if(req.operation==='trackerWriteConnection'&&req.passive){sessionEmail='harry@example.com';}
            return {connection:{email:'harry@example.com'}};
        });
        await expect(verifiedCoverAccount()).resolves.toBe('harry@example.com');
        expect(dispatchTrackerWrite).toHaveBeenCalledWith(expect.objectContaining({operation:'trackerWriteConnection',passive:true}),expect.any(Object));
    });
    test('records dNumbers on lastAutoUpdate and caps reccieActivityLog without sensitive fields',async()=>{
        state.reccieAutomation.afterFinancial=true;
        state.reccieActivityLog=Array.from({length:30},(_,i)=>({at:`2026-09-01T00:00:${String(i).padStart(2,'0')}Z`,trigger:'Verify',mode:'main',month:'2026-09',campaignId:'CPOLD',dNumbers:[`D030000${i}`],status:'Saved 1 Yes',tone:'green',detail:'Old'}));
        const result=await autoMarkVerified(tracker,{rowIds:[2],financial:true},context);
        expect(result.lastAutoUpdate).toMatchObject({saved:1,dNumbers:['D03120200'],campaignId:'CP3G9KS'});
        expect(state.reccieActivityLog).toHaveLength(30);
        expect(state.reccieActivityLog[0]).toMatchObject({trigger:'Actualise confirm',campaignId:'CP3G9KS',dNumbers:['D03120200'],tone:'green',status:'Saved 1 Yes'});
    });
});
