const core = require('../reccie-core');
const { buildReccieQuery } = require('../background/reccie-query');
const headers = 'Serial Number,Campaign ID Mediaocean,Buyer Name,Ops Assigned,Group,Reccied,Client Name,Campaign Description,Supplier Name,Booking End Date';
const csv = `${headers}\r\nD03120200,CP3G9KS,Buyer,Harry,Harry,No,Client,"Campaign, with a comma",Supplier,\r\n`;
const fieldNode = (d = 'D03120200', month = '2026-09', reconciled = '1', buy = 'SUCCESSFUL') => ({ fields: [
    ['buySerialNumber',d],['month',month],['okToPay',reconciled],['buyStatus',buy]
].map(([id,value]) => ({id,value})) });

describe('Read-only reconciliation rules', () => {
    test('isolates modes and validates booking dates',()=>{
        expect(core.trackerKey('main')).toBe('reccieTracker');
        expect(core.trackerKey('early','2026-10')).not.toBe(core.trackerKey('automatic','2026-10'));
        expect(()=>core.trackerKey('invalid','2026-10')).toThrow();
        expect(core.bookingMonth('31/10/2026')).toBe('2026-10');
        expect(core.bookingMonth('2026-10-31')).toBe('2026-10');
        expect(core.bookingMonth('31 October 2026')).toBe('2026-10');
        expect(core.bookingMonth('31/02/2026')).toBeNull();
        expect(core.bookingMonth('')).toBe('');
    });
    test('early dates establish current month; mixed months quarantine blanks',()=>{
        const month=core.currentMonth(), date=`${month}-15`;
        const row=(d,end)=>`${d},CP3G9KS,Buyer,Harry,Harry,No,Client,Campaign,Supplier,${end}\n`;
        const uniform=`${headers}\n${row('D03120200',date)}${row('D03120201','')}`;
        expect(core.earlyRows(uniform,month).rows[1]).toMatchObject({month,monthInferred:true,issue:''});
        const mixed=core.earlyRows(uniform+row('D03120202',month==='2020-01'?'2020-02-15':'2020-01-15'),month);
        expect(mixed.excludedRows).toBe(1);expect(mixed.ambiguousRows).toBe(1);
        expect(mixed.rows[1].issue).toContain('ambiguous');
        expect(core.earlyRows(csv,month).rows).toEqual([]);
        expect(core.earlyRows(uniform.replace('Campaign ID Mediaocean','Campaign ID'),month).rows).toHaveLength(2);
        expect(()=>core.earlyRows(uniform.replace('Booking End Date','Other'),month)).toThrow('Booking End Date');
    });
    test('comparison methods differ only in their concurrency and retain the default',()=>{
        expect(core.verificationMethod().concurrency).toBe(8);
        expect(core.verificationMethod().requestTimeoutMs).toBe(45000);
        const options=Array.from({length:20},(_,index)=>index+1).map(number=>core.verificationMethod(`workers-${number}`));
        const settings=options.map(({id,label,concurrency,...rest})=>rest);
        settings.forEach(setting=>expect(setting).toEqual(settings[0]));
        expect(()=>core.verificationMethod('toString')).toThrow('Choose');
    });
    test('imports blank booking dates using the report month and preserves quoted CSV', () => {
        const [row] = core.importCsv(csv, '2026-09');
        expect(row).toMatchObject({ month:'2026-09',dNumber:'D03120200',campaignId:'CP3G9KS',campaignName:'Campaign, with a comma',issue:'' });
        expect(core.campaignUrl(row)).toContain('mos=2026-09-01');
    });
    test('flags every duplicate and refuses incomplete headers or invalid month', () => {
        const duplicate = core.importCsv(`${csv}D03120200,CP3G9KS,Buyer,Harry,Harry,No,,,,`, '2026-09');
        expect(duplicate.every(row => row.issue === 'Duplicate D number in report')).toBe(true);
        expect(() => core.importCsv('Serial Number\nD03120200', '2026-09')).toThrow('column');
        expect(() => core.importCsv(csv, '2026-13')).toThrow('month');
        expect(() => core.parseCsv('"unclosed')).toThrow('unclosed');
    });
    test('requires both conditions and the exact D number and month', () => {
        const [row] = core.importCsv(csv,'2026-09');
        const records = node => core.extractResults({status:0,nodes:[node],total:1});
        expect(core.evaluateRow(row,records(fieldNode())).state).toBe('ready');
        expect(core.evaluateRow(row,records(fieldNode(undefined,undefined,'0'))).state).toBe('outstanding');
        expect(core.evaluateRow(row,records(fieldNode(undefined,undefined,'1','FAILED'))).state).toBe('outstanding');
        expect(core.evaluateRow(row,records(fieldNode(undefined,'2026-10'))).state).toBe('review');
        expect(core.evaluateRow(row,[]).message).toBe('D number not found for this month — please check in case of tracker issues, likely deleted.');
        expect(core.evaluateRow(row,[...records(fieldNode()),...records(fieldNode())]).state).toBe('review');
        expect(core.evaluateRow(row,records(fieldNode(undefined,undefined,undefined,''))).state).toBe('review');
        expect(() => core.extractResults({status:0,total:9,nodes:[]})).toThrow('without row data');
    });
    test('only constructs Google read URLs from valid sheet tabs', () => {
        expect(core.sheetSource('https://docs.google.com/spreadsheets/d/123456789012345678901234/edit#gid=123').csvUrl).toContain('/gviz/tq?tqx=out:csv&gid=123');
        for (const url of ['https://evil.test/spreadsheets/d/123456789012345678901234/edit?gid=1','https://docs.google.com/spreadsheets/d/123456789012345678901234/edit','javascript:alert(1)']) expect(() => core.sheetSource(url)).toThrow();
    });
    test('retains the full query fields needed for actual returned records', () => {
        const query = buildReccieQuery('2026-09');
        expect(query.fields).toHaveLength(110);
        expect(query.fields).toContainEqual({ id:'actualMonthlyBuyId',hidden:true });
        expect(query.filter.filters[0].fields[1].value).toBe('2026-09');
    });
});

jest.mock('../background/feature-mode', () => ({isFeatureModeActive:jest.fn(()=>true)}));
describe('Reccies background reads', () => {
    let handleReccies, openReccies, prepareReccies, state, sender, fetchMock;
    beforeEach(() => {
        ({handleReccies,openReccies,prepareReccies} = require('../background/reccies'));
        const {isFeatureModeActive} = require('../background/feature-mode');
        isFeatureModeActive.mockReturnValue(true);
        state = {};
        chrome.runtime.id = 'reccie-test';
        sender = {id:chrome.runtime.id,url:chrome.runtime.getURL('reccies.html')};
        chrome.storage.local.get = jest.fn(async()=>structuredClone(state));
        chrome.storage.sync.get = jest.fn(async()=>({allFeaturesDisabled:false,onboardingAudience:'prisma'}));
        chrome.storage.local.set = jest.fn(async values=>{Object.assign(state,structuredClone(values));});
        chrome.storage.local.remove = jest.fn(async keys=>{keys.forEach(key=>delete state[key]);});
        chrome.permissions = {contains:jest.fn(async()=>true)};
        fetchMock = jest.fn(); global.fetch=fetchMock;
    });
    afterEach(()=>{delete global.fetch;delete chrome.runtime.id;});
    const call = async (handler, sender, request) => {
        const response = jest.fn(); await handler(request,sender,response); return response.mock.calls[0][0];
    };
    test('discovery uses current history and saves separately from main',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const original=structuredClone(state.reccieTracker),month=core.currentMonth();
        state.campaignHistoryEntries=[{campaignId:'CP3G9KS',campaignName:'Visited',lastVisitedAt:Date.now()}, {campaignId:'CP3G9KS',lastVisitedAt:Date.now()}, {campaignId:'CPOld',lastVisitedAt:1}];
        fetchMock.mockImplementation(async url=>url.includes('publicforui') ? {ok:true,json:async()=>({id:100,publicId:'CP3G9KS'})} : {ok:true,json:async()=>({status:0,total:2,nodes:[fieldNode('D03120200',month),fieldNode('D03120201','2020-01')]})});
        const result=await call(handleReccies,sender,{operation:'discover',mode:'automatic',month});
        expect(result.status).toBe('success');
        expect(result.tracker.rows).toHaveLength(1);
        expect(result.tracker.rows[0]).toMatchObject({ops:'',buyer:'',origin:'visited-campaign'});
        expect(result.tracker.checks[2].state).toBe('ready');
        expect(result.tracker.source).toMatchObject({eligibleCampaigns:1,attemptedCampaigns:1,successfulCampaigns:1});
        expect(state.reccieTracker).toEqual(original);
        expect(state[core.trackerKey('automatic',month)]).toEqual(result.tracker);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        fetchMock.mockResolvedValue({ok:false,status:403});
        const failed=await call(handleReccies,sender,{operation:'discover',mode:'automatic',month});
        expect(failed.tracker.rows).toHaveLength(1);
        expect(failed.tracker.checks[2].state).toBe('error');
        expect(failed.tracker.source.issues).toHaveLength(1);
    });
    test('discovery discards results when the same mode was refreshed during a query',async()=>{
        const month=core.currentMonth(),key=core.trackerKey('automatic',month);
        state.campaignHistoryEntries=[{campaignId:'CP3G9KS',lastVisitedAt:Date.now()}];
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) return {ok:true,json:async()=>({id:100,publicId:'CP3G9KS'})};
            state[key]={revision:'replacement',month,rows:[],checks:{}};
            return {ok:true,json:async()=>({status:0,total:1,nodes:[fieldNode('D03120200',month)]})};
        });
        const result=await call(handleReccies,sender,{operation:'discover',mode:'automatic',month});
        expect(result).toMatchObject({status:'error',message:expect.stringContaining('changed')});
        expect(state[key].revision).toBe('replacement');
    });
    test('early reads named tab and stale dates fall back without changing main',async()=>{
        const month=core.currentMonth();
        fetchMock.mockResolvedValue({ok:true,headers:{get:()=> 'text/csv'},text:async()=>csv});
        const result=await call(handleReccies,sender,{operation:'refresh',mode:'early',month,url:'https://docs.google.com/spreadsheets/d/123456789012345678901234/edit?gid=123'});
        expect(result.status).toBe('success');
        expect(fetchMock.mock.calls[0][0]).toContain('sheet=Early%20Reccie%20report');
        expect(result.tracker.source).toMatchObject({type:'automatic',fallback:true,eligibleCampaigns:0});
        expect(result.readTiming).toMatchObject({headersMs:expect.any(Number),bodyMs:expect.any(Number),fetchMs:expect.any(Number),csvCharacters:csv.length});
        expect(state.reccieTracker).toBeUndefined();
    });
    test.each(['workers-0','workers-21','workers-1.5','workers-99','toString'])('rejects invalid worker method %s before making requests',async method=>{
        const result=await call(handleReccies,sender,{operation:'check',method});
        expect(result).toMatchObject({status:'error',message:expect.stringContaining('Choose')});
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test.each([1,8,20])('enforces the chosen %i worker limit and records the actual method',async concurrency=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row=state.reccieTracker.rows[0];
        state.reccieTracker.rows=Array.from({length:22},(_,index)=>({...row,sourceRow:index+2,campaignId:`CPTEST${index}`}));
        const grids=[];let active=0,maxActive=0;
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) return {ok:true,status:200,json:async()=>({id:100,publicId:url.split('/').pop()})};
            active++;maxActive=Math.max(active,maxActive);
            return await new Promise(resolve=>grids.push(()=>{
                active--;resolve({ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
            }));
        });
        const pending=call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:state.reccieTracker.rows.map(item=>item.sourceRow),method:`workers-${concurrency}`,concurrency:99});
        const flush=()=>new Promise(resolve=>setImmediate(resolve));
        await flush();expect(active).toBe(concurrency);
        while(grids.length) { grids.shift()();await flush(); }
        await pending;
        expect(maxActive).toBe(concurrency);
        expect(state.reccieTracker.lastCheckTiming).toMatchObject({concurrency,method:core.verificationMethod(`workers-${concurrency}`)});
        expect(fetchMock).toHaveBeenCalledTimes(44);
    });
    test('checks another campaign from the worker, preserves tracker No and uses no spreadsheet writes', async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({id:3062760,publicId:'CP3G9KS',status:'Active'})})
            .mockResolvedValueOnce({ok:true,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        const result=await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(result.status).toBe('success');
        expect(state.reccieTracker.rows[0].reccied).toBe('No');
        expect(state.reccieTracker.checks[2].state).toBe('ready');
        expect(fetchMock.mock.calls.every(([url])=>url.startsWith('https://go.mediaocean.com/'))).toBe(true);
        expect(fetchMock.mock.calls[1][1].method).toBe('PUT');
        expect(JSON.parse(fetchMock.mock.calls[1][1].body).fields).toHaveLength(110);
    });
    test('read-only follow-up checks cannot automatically update the tracker',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        state.reccieTracker.source={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
        state.reccieAutomation={autoMark:true};state.recciePreferences={person:'Harry',assignment:'ops'};
        fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({id:3062760,publicId:'CP3G9KS',status:'Active'})})
            .mockResolvedValueOnce({ok:true,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        const result=await call(handleReccies,sender,{operation:'check',readOnly:true,revision:state.reccieTracker.revision,rowIds:[2]});
        expect(result.status).toBe('success');expect(state.reccieTracker.checks[2].state).toBe('ready');
        expect(state.reccieTracker.rows[0].reccied).toBe('No');
        expect(fetchMock.mock.calls.every(([url])=>url.startsWith('https://go.mediaocean.com/'))).toBe(true);
    });
    test('post-save refresh preserves checks by stable identity after row reordering',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const revision=state.reccieTracker.revision;
        state.reccieTracker.checks={2:{state:'ready',checkedAt:'2026-11-05T12:00:00Z'}};
        const refreshed=headers+'\r\nD03120201,CP3G9KS,Buyer,Harry,Harry,No,Other,Other,Supplier,\r\nD03120200,CP3G9KS,Buyer,Harry,Harry,Yes,Client,Campaign,Supplier,\r\n';
        const result=await call(handleReccies,sender,{operation:'import',csv:refreshed,month:'2026-09',expectedRevision:revision,preserveChecks:true});
        expect(result.status).toBe('success');expect(state.reccieTracker.checks[3]).toMatchObject({state:'ready'});
        expect(state.reccieTracker.checks[2]).toBeUndefined();expect(state.reccieTracker.rows[1].reccied).toBe('Yes');
    });
    test('post-save refresh cannot overwrite a newer report revision',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const revision=state.reccieTracker.revision;
        const result=await call(handleReccies,sender,{operation:'import',csv,month:'2026-09',expectedRevision:'old-revision',preserveChecks:true});
        expect(result.status).toBe('error');expect(state.reccieTracker.revision).toBe(revision);
    });
    test('failed access replaces ready status with an error and does not alter tracker data',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        state.reccieTracker.checks[2]={state:'ready'};
        fetchMock.mockResolvedValue({ok:false,status:401});
        await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(state.reccieTracker.checks[2]).toMatchObject({state:'error',message:expect.stringContaining('401')});
        expect(state.reccieTracker.rows[0].reccied).toBe('No');
        expect(state.reccieTracker.lastCheckTiming.campaignsDetail[0]).toMatchObject({outcome:'error',requests:[{phase:'lookup',httpStatus:401,ok:false,headersMs:expect.any(Number),totalMs:expect.any(Number)}]});
    });
    test('checks 372 placements in one campaign with two requests and records phase durations',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row = state.reccieTracker.rows[0];
        state.reccieTracker.rows = Array.from({length:372},(_,index)=>({...row,sourceRow:index+2,dNumber:`D${index}`}));
        let now = 0;
        const clock = jest.spyOn(performance,'now').mockImplementation(()=>now);
        fetchMock.mockImplementation(async url=>{
            now += 25;
            return {ok:true,status:200,headers:{get:name=>({'content-length':'4096','x-request-id':'prisma-test-id'})[name]},json:async()=>{
                now += 5;
                return url.includes('publicforui') ? {id:3062760,publicId:'CP3G9KS'} :
                    {status:0,total:372,nodes:state.reccieTracker.rows.map(item=>fieldNode(item.dNumber))};
            }};
        });
        try {
            await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:state.reccieTracker.rows.map(item=>item.sourceRow)});
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(Object.values(state.reccieTracker.checks).every(item=>item.state==='ready')).toBe(true);
            expect(state.reccieTracker.lastCheckTiming).toMatchObject({rows:372,campaigns:1,totalMs:60,queryWallMs:60,skippedRows:0,cacheHits:0,retries:0,resultCounts:{ready:372}});
            expect(state.reccieTracker.lastCheckTiming.campaignsDetail[0]).toMatchObject({rows:372,queueMs:0,totalMs:60,outcome:'success',returnedRecords:372,requests:[
                {phase:'lookup',headersMs:25,totalMs:30,httpStatus:200,ok:true,activeRequestsAtStart:1,activeGridsAtStart:0},
                {phase:'grid',headersMs:25,afterHeadersMs:5,totalMs:30,httpStatus:200,ok:true,activeRequestsAtStart:1,activeGridsAtStart:1,
                    requestBytes:expect.any(Number),requestFields:110,contentLengthBytes:4096,requestId:'prisma-test-id'}
            ]});
        } finally { clock.mockRestore(); }
    });
    test('records when the Prisma result arrives, not when its request starts',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        jest.useFakeTimers({now:new Date('2026-10-21T10:00:00Z')});
        try {
            fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({id:3062760,publicId:'CP3G9KS'})})
                .mockResolvedValueOnce({ok:true,json:async()=>{
                    jest.setSystemTime(new Date('2026-10-21T10:00:10Z'));
                    return {status:0,total:1,nodes:[fieldNode()]};
                }});
            await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
            expect(state.reccieTracker.checks[2].checkedAt).toBe('2026-10-21T10:00:10.000Z');
        } finally { jest.useRealTimers(); }
    });
    test('keeps three workers busy across 46 campaigns without waiting at ten-campaign boundaries',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row=state.reccieTracker.rows[0];
        state.reccieTracker.rows=Array.from({length:372},(_,index)=>({...row,sourceRow:index+2,dNumber:`D${index}`,campaignId:`CPTEST${index%46}`}));
        const grids=[], started=[];
        let active=0,maxActive=0;
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) {
                const publicId=url.split('/').pop();
                return {ok:true,status:200,json:async()=>({publicId,id:Number(publicId.slice(6))+1})};
            }
            active++;maxActive=Math.max(maxActive,active);started.push(url);
            return await new Promise(resolve=>grids.push(()=>{
                active--;resolve({ok:true,status:200,json:async()=>({status:0,total:372,nodes:state.reccieTracker.rows.map(item=>fieldNode(item.dNumber))})});
            }));
        });
        const pending=call(handleReccies,sender,{operation:'check',method:'workers-3',revision:state.reccieTracker.revision,rowIds:state.reccieTracker.rows.map(item=>item.sourceRow)});
        const flush=()=>new Promise(resolve=>setImmediate(resolve));
        await flush();
        expect(started).toHaveLength(3);
        // Keep the first two campaigns blocked while the third worker crosses the old batch boundary.
        for(let index=0;index<12;index++) { grids.splice(2,1)[0]();await flush(); }
        expect(started.length).toBeGreaterThan(10);
        while(grids.length) { grids.shift()();await flush(); }
        const result=await pending;
        expect(result.status).toBe('success');
        expect(maxActive).toBe(3);
        expect(fetchMock).toHaveBeenCalledTimes(92);
        expect(state.reccieTracker.lastCheckTiming).toMatchObject({campaigns:46,retries:0});
        expect(Object.values(state.reccieTracker.checks).filter(item=>item.state==='ready')).toHaveLength(372);
    });
    test.each(['network','server'])('defers one %s retry, reusing a successful lookup and recording both attempts',async kind=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row=state.reccieTracker.rows[0];
        state.reccieTracker.rows=Array.from({length:4},(_,index)=>({...row,sourceRow:index+2,campaignId:index ? `CPTEST${index}` : row.campaignId}));
        let failed=false;
        const events=[];
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) {
                const publicId=url.split('/').pop();events.push(publicId);
                return {ok:true,status:200,json:async()=>({publicId,id:publicId===row.campaignId ? 100 : Number(publicId.slice(6))})};
            }
            if(url.includes('/100/') && !failed) {
                failed=true;
                if(kind==='server') return {ok:false,status:500};
                throw new TypeError('Failed to fetch');
            }
            events.push(url.includes('/100/') ? 'retried' : 'grid');
            return {ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})};
        });
        jest.useFakeTimers();
        try {
            const pending=call(handleReccies,sender,{operation:'check',method:'workers-3',revision:state.reccieTracker.revision,rowIds:[2,3,4,5]});
            await jest.advanceTimersByTimeAsync(1100);
            await pending;
            expect(events.indexOf('CPTEST3')).toBeLessThan(events.indexOf('retried'));
            expect(fetchMock.mock.calls.filter(([url])=>url.endsWith(`publicforui/${row.campaignId}`))).toHaveLength(1);
            const detail=state.reccieTracker.lastCheckTiming.campaignsDetail.find(item=>item.campaign===row.campaignId);
            expect(detail).toMatchObject({attempts:2,outcome:'success',requests:[{phase:'lookup',attempt:1,ok:true},{phase:'grid',attempt:1,ok:false},{phase:'grid',attempt:2,ok:true}]});
            expect(state.reccieTracker.lastCheckTiming.retries).toBe(1);
            expect(state.reccieTracker.checks[2].state).toBe('ready');
        } finally { jest.useRealTimers(); }
    });
    test('skips retry when a verification grid hits the full awaiting-headers timeout and preserves successful campaigns',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row=state.reccieTracker.rows[0];
        state.reccieTracker.rows=[{...row,sourceRow:2},{...row,sourceRow:3,campaignId:'CPTEST1',dNumber:'D03120201'}];
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) {
                const publicId=url.split('/').pop();
                return {ok:true,status:200,json:async()=>({publicId,id:publicId===row.campaignId ? 100 : 101})};
            }
            if(url.includes('/100/')) throw new DOMException('timed out','TimeoutError');
            return {ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode('D03120201')]})};
        });
        await call(handleReccies,sender,{operation:'check',method:'workers-3',revision:state.reccieTracker.revision,rowIds:[2,3]});
        const detail=state.reccieTracker.lastCheckTiming.campaignsDetail.find(item=>item.campaign===row.campaignId);
        expect(detail).toMatchObject({attempts:1,outcome:'error',retryDisposition:'full-grid-header-timeout',requests:[{phase:'lookup',attempt:1,ok:true},{phase:'grid',attempt:1,ok:false,timeoutPhase:'awaiting-headers'}]});
        expect(state.reccieTracker.lastCheckTiming.retries).toBe(0);
        expect(state.reccieTracker.checks[2]).toMatchObject({state:'error',message:expect.stringContaining('45.0 seconds awaiting response headers')});
        expect(state.reccieTracker.checks[3].state).toBe('ready');
    });
    test('still retries once when a campaign lookup times out',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        let failed=false;
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui') && !failed) { failed=true; throw new DOMException('timed out','TimeoutError'); }
            if(url.includes('publicforui')) return {ok:true,status:200,json:async()=>({publicId:'CP3G9KS',id:100})};
            return {ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})};
        });
        jest.useFakeTimers();
        try {
            const pending=call(handleReccies,sender,{operation:'check',method:'workers-3',revision:state.reccieTracker.revision,rowIds:[2]});
            await jest.advanceTimersByTimeAsync(1100);
            await pending;
            expect(state.reccieTracker.lastCheckTiming.retries).toBe(1);
            expect(state.reccieTracker.checks[2].state).toBe('ready');
        } finally { jest.useRealTimers(); }
    });
    test('stops after one retry on repeated server failures',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        fetchMock.mockResolvedValue({ok:false,status:500});
        jest.useFakeTimers();
        try {
            const pending=call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
            await jest.advanceTimersByTimeAsync(1100);await pending;
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(state.reccieTracker.checks[2]).toMatchObject({state:'error',message:expect.stringContaining('500')});
            expect(state.reccieTracker.lastCheckTiming.retries).toBe(1);
        } finally { jest.useRealTimers(); }
    });
    test('does not retry an invalid grid or access error',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        fetchMock.mockResolvedValueOnce({ok:true,json:async()=>({publicId:'CP3G9KS',id:100})})
            .mockResolvedValueOnce({ok:true,json:async()=>({status:0,total:9,nodes:[]})});
        await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(state.reccieTracker.lastCheckTiming.retries).toBe(0);
        expect(state.reccieTracker.checks[2].state).toBe('error');
    });
    test('caps requests at the remaining run budget and marks queued rows for another check',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const row=state.reccieTracker.rows[0];
        state.reccieTracker.rows=Array.from({length:4},(_,index)=>({...row,sourceRow:index+2,campaignId:`CPTEST${index}`}));
        let now=0;
        const clock=jest.spyOn(performance,'now').mockImplementation(()=>now);
        fetchMock.mockImplementation(async url=>{
            if(url.includes('publicforui')) {
                now=239900;
                const publicId=url.split('/').pop();
                return {ok:true,status:200,json:async()=>({publicId,id:Number(publicId.slice(6))+1})};
            }
            now=240000;
            throw new DOMException('timed out','TimeoutError');
        });
        try {
            await call(handleReccies,sender,{operation:'check',method:'workers-3',revision:state.reccieTracker.revision,rowIds:[2,3,4,5]});
            const report=state.reccieTracker.lastCheckTiming;
            expect(report.retries).toBe(0);
            expect(report.totalMs).toBe(240000);
            expect(report.campaignsDetail.flatMap(item=>item.requests).find(item=>item.phase==='grid').timeoutMs).toBe(100);
            expect(state.reccieTracker.checks[5]).toMatchObject({state:'error',message:expect.stringContaining('time limit')});
            expect(fetchMock.mock.calls.some(([url])=>url.endsWith('publicforui/CPTEST3'))).toBe(false);
        } finally { clock.mockRestore(); }
    });
    test('discards results when the tracker refreshes during a check',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const revision=state.reccieTracker.revision;
        fetchMock.mockImplementationOnce(async()=>{
            await call(handleReccies,sender,{operation:'import',csv,month:'2026-10'});
            return {ok:true,json:async()=>({id:3062760,publicId:'CP3G9KS'})};
        }).mockResolvedValueOnce({ok:true,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        const result=await call(handleReccies,sender,{operation:'check',revision,rowIds:[2]});
        expect(result.status).toBe('error');
        expect(state.reccieTracker.month).toBe('2026-10');
        expect(state.reccieTracker.checks).toEqual({});
    });
    test('live Google read only uses GET and preserves old data on HTML/login failure',async()=>{
        const request={operation:'refresh',month:'2026-09',url:'https://docs.google.com/spreadsheets/d/123456789012345678901234/edit?gid=1'};
        fetchMock.mockResolvedValueOnce({ok:true,headers:{get:()=> 'text/csv; charset=utf-8'},text:async()=>csv});
        expect((await call(handleReccies,sender,request)).status).toBe('success');
        const revision=state.reccieTracker.revision;
        expect(fetchMock.mock.calls[0][1].method).toBe('GET');
        fetchMock.mockResolvedValueOnce({ok:true,headers:{get:()=> 'text/html'}});
        expect((await call(handleReccies,sender,request)).status).toBe('error');
        expect(state.reccieTracker.revision).toBe(revision);
    });
    test.each([undefined, '', 'not a URL', 'https://[invalid'])('rejects malformed panel sender URL %s without opening a panel', async url => {
        const response = await call(prepareReccies, { id: chrome.runtime.id, url, tab: { id: 42, windowId: 7 }, frameId: 0 }, {});
        expect(response).toMatchObject({ status: 'error', message: 'Open Reccies from Ops Toolshed or Prisma.' });
        expect(chrome.sidePanel.setOptions).not.toHaveBeenCalled();
    });
    test('rejects content-page tracker requests and feature-off checks',async()=>{
        expect((await call(handleReccies,{id:chrome.runtime.id,url:'https://go.mediaocean.com/campaign-management/'},{operation:'import',csv,month:'2026-09'})).status).toBe('error');
        require('../background/feature-mode').isFeatureModeActive.mockReturnValue(false);
        expect((await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'})).status).toBe('error');
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('non-Prisma profiles cannot read or check tracker data even with shared features on',async()=>{
        chrome.storage.sync.get.mockResolvedValue({allFeaturesDisabled:false,onboardingAudience:'non-prisma'});
        expect((await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'})).status).toBe('error');
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('opens the shared sidebar synchronously from the trusted Prisma sender',async()=>{
        chrome.sidePanel.open=jest.fn(async()=>{});chrome.sidePanel.setOptions=jest.fn(async()=>{});
        const reply=jest.fn();
        const pending=openReccies({}, {id:chrome.runtime.id,url:'https://go.mediaocean.com/campaign-management/',tab:{id:42,windowId:7},frameId:0},reply);
        expect(chrome.sidePanel.open).toHaveBeenCalledWith({windowId:7});
        await pending;
        expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({tabId:42,path:'reccies.html',enabled:true});
        expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({path:'reccies.html',enabled:true});
        expect(reply).toHaveBeenCalledWith({status:'success'});
    });
    test('prepares a disabled global panel without opening it or changing Help Guides',async()=>{
        chrome.sidePanel.open=jest.fn(async()=>{});chrome.sidePanel.setOptions=jest.fn(async()=>{});
        const reply=jest.fn();
        await prepareReccies({}, {id:chrome.runtime.id,url:'https://go.mediaocean.com/campaign-management/',tab:{id:42,windowId:7},frameId:0},reply);
        expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({enabled:true});
        expect(chrome.sidePanel.setOptions).toHaveBeenCalledTimes(1);
        expect(chrome.sidePanel.open).not.toHaveBeenCalled();
        expect(reply).toHaveBeenCalledWith({status:'success'});
    });
    test('rejects untrusted preparation without changing or opening a panel',async()=>{
        chrome.sidePanel.open=jest.fn();chrome.sidePanel.setOptions=jest.fn();
        const reply=jest.fn();
        await prepareReccies({windowId:7},{id:'foreign',url:'https://evil.test/'},reply);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({status:'error'}));
        expect(chrome.sidePanel.setOptions).not.toHaveBeenCalled();
        expect(chrome.sidePanel.open).not.toHaveBeenCalled();
    });
    test('preparation fails closed when Features is off',async()=>{
        require('../background/feature-mode').isFeatureModeActive.mockReturnValue(false);
        chrome.sidePanel.setOptions=jest.fn();const reply=jest.fn();
        await prepareReccies({windowId:7},sender,reply);
        expect(reply).toHaveBeenCalledWith(expect.objectContaining({status:'error',code:'FEATURES_DISABLED'}));
        expect(chrome.sidePanel.setOptions).not.toHaveBeenCalled();
    });
    test('parses Agency and buckets HTTP 403 into other_location when Prisma location differs',async()=>{
        expect(core.prismaLocationFromUsername('HBARN@NGMCLON')).toBe('NGMCLON');
        expect(core.agencyToPrismaLocation('WPP MEDIA OPENMIND')).toBe('NGOPEN');
        expect(core.agencyToPrismaLocation('MEDIACOM LONDON')).toBe('NGMCLON');
        const agencyCsv='Serial Number,Campaign ID Mediaocean,Agency,Buyer Name,Ops Assigned,Group,Client Name,Campaign Description,Supplier Name,Order,Gross,Booking End Date,Comments,Reccied\nD03100737,CP3FCQ0,WPP MEDIA OPENMIND,Buyer,Harry,Harry,Nestle,Nestle Campaign,Acast,O-1,10,01/10/2026,,No\nD03100738,CP3FCQ1,MEDIACOM LONDON,Buyer,Harry,Harry,Client,London Campaign,Acast,O-2,10,01/10/2026,,No';
        const imported=await call(handleReccies,sender,{operation:'import',csv:agencyCsv,month:'2026-10'});
        expect(imported.tracker.rows[0].agency).toBe('WPP MEDIA OPENMIND');
        state.opsToolshed_bannerUsername='HBARN@NGMCLON';
        fetchMock.mockResolvedValue({ok:false,status:403,json:async()=>({})});
        const checked=await call(handleReccies,sender,{operation:'check',revision:imported.tracker.revision,rowIds:[2,3]});
        expect(checked.tracker.checks[2]).toMatchObject({
            state:'other_location',
            expectedLocation:'NGOPEN',
            currentLocation:'NGMCLON',
            message:expect.stringContaining("Check you're on the right location")
        });
        expect(checked.tracker.checks[3].state).toBe('error');
    });
    test('caches publicId to numeric campaign ID across runs and refreshes stale entries on 404',async()=>{
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        fetchMock.mockResolvedValueOnce({ok:true,status:200,json:async()=>({id:3062760,publicId:'CP3G9KS'})})
            .mockResolvedValueOnce({ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(state.reccieCampaignIdCache).toEqual({CP3G9KS:'3062760'});
        fetchMock.mockClear();
        fetchMock.mockResolvedValueOnce({ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain('/3062760/queryservice/');
        fetchMock.mockClear();
        fetchMock.mockResolvedValueOnce({ok:false,status:404,json:async()=>({})})
            .mockResolvedValueOnce({ok:true,status:200,json:async()=>({id:9999999,publicId:'CP3G9KS'})})
            .mockResolvedValueOnce({ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
        expect(state.reccieCampaignIdCache).toEqual({CP3G9KS:'9999999'});
        expect(state.reccieTracker.checks[2].state).toBe('ready');
    });
    test('passive Actualise load updates matching rows, stores numeric ID, and skips untrusted senders',async()=>{
        const {handlePassiveActualise}=require('../background/reccies');
        await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
        const prismaSender={id:chrome.runtime.id,tab:{id:42},frameId:0,url:'https://go.mediaocean.com/campaign-management/#campaign-id=CP3G9KS&ptb-ctx=actualize'};
        const reply=jest.fn();
        await handlePassiveActualise({campaignId:'CP3G9KS',numericCampaignId:'555123',requestMonth:'2026-09',total:1,records:[{buySerialNumber:'D03120200',month:'2026-09',okToPay:'1',buyStatus:'SUCCESSFUL',placementNumber:'P1'}]},prismaSender,reply);
        expect(reply).toHaveBeenCalledWith({status:'success',updated:1});
        expect(state.reccieTracker.checks[2]).toMatchObject({state:'ready',passive:true});
        expect(state.reccieCampaignIdCache).toEqual({CP3G9KS:'555123'});
        const badReply=jest.fn();
        await handlePassiveActualise({campaignId:'CP3G9KS',requestMonth:'2026-09',records:[]},{id:'other',tab:{id:1},url:'https://evil.test/'},badReply);
        expect(badReply).toHaveBeenCalledWith(expect.objectContaining({status:'error'}));
    });
    test('skipIfUnchanged skips CSV parsing and storage writes when sheet CSV hash matches',async()=>{
        const sheetUrl='https://docs.google.com/spreadsheets/d/123456789012345678901234/edit?gid=123';
        fetchMock.mockResolvedValue({ok:true,headers:{get:()=>'text/csv'},text:async()=>csv});
        const first=await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09',preserveChecks:true});
        const firstRevision=first.tracker.revision;
        expect(first.tracker.csvHash).toBeTruthy();
        chrome.storage.local.set.mockClear();
        const second=await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09',preserveChecks:true,skipIfUnchanged:true});
        expect(second.readTiming.unchanged).toBe(true);
        expect(second.tracker.revision).toBe(firstRevision);
        expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });
    test('background prewarm only queries when Prisma tab is open and skips fresh rows',async()=>{
        const {runBackgroundPrewarm}=require('../background/reccies');
        const sheetUrl='https://docs.google.com/spreadsheets/d/123456789012345678901234/edit?gid=123';
        fetchMock.mockResolvedValueOnce({ok:true,headers:{get:()=>'text/csv'},text:async()=>csv});
        await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09'});
        state.recciePreferences={person:'Harry',assignment:'ops'};
        state.reccieAutomation={backgroundSync:true};
        chrome.tabs={query:jest.fn(async()=>[])};
        fetchMock.mockClear();
        await runBackgroundPrewarm();
        expect(fetchMock).not.toHaveBeenCalled();
        chrome.tabs.query.mockResolvedValue([{id:1,url:'https://go.mediaocean.com/campaign-management/'}]);
        fetchMock.mockImplementation(async url=>url.includes('publicforui')?{ok:true,status:200,json:async()=>({id:100,publicId:'CP3G9KS'})}:{ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})});
        await runBackgroundPrewarm();
        expect(state.reccieTracker.checks[2].state).toBe('ready');
        expect(state.reccieTracker.lastCheckTiming.method.id).toBe('workers-2');
        fetchMock.mockClear();
        await runBackgroundPrewarm();
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('checkRows emits streaming reccieVerifyProgress updates and skips Prisma on shared cache hit only when requested',async()=>{
        const origSend=chrome.runtime.sendMessage,origSession=chrome.storage.session.get;
        chrome.runtime.sendMessage=jest.fn(async()=>{});
        chrome.storage.session.get=jest.fn(async()=>({recciePerUserWriterIdentity:'jett@example.com'}));
        try{
            await call(handleReccies,sender,{operation:'import',csv,month:'2026-09'});
            fetchMock.mockImplementation(async url=>{
                if(url.startsWith('https://script.google.com/'))return {ok:true,url:'https://script.googleusercontent.com/echo',headers:{get:()=>'application/json'},json:async()=>({ok:true,service:'ops-toolshed-reccies-writer',protocol:1,hits:{'CP3G9KS:2026-09':{checkedAt:new Date().toISOString(),records:[{d:'D03120200',ok:'1',st:'SUCCESSFUL'}]}}})};
                return {ok:true,status:200,json:async()=>({id:100,publicId:'CP3G9KS'})};
            });
            const cachedRun=await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2],useSharedCache:true});
            expect(cachedRun.tracker.checks[2]).toMatchObject({state:'ready',sharedCacheHit:true});
            expect(fetchMock.mock.calls.some(([url])=>url.includes('go.mediaocean.com'))).toBe(false);
            expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({action:'reccieVerifyProgress',completedCampaigns:1,totalCampaigns:1}));
            fetchMock.mockClear();
            fetchMock.mockImplementation(async url=>{
                if(url.startsWith('https://script.google.com/'))return {ok:true,url:'https://script.googleusercontent.com/echo',headers:{get:()=>'application/json'},json:async()=>({ok:true,service:'ops-toolshed-reccies-writer',protocol:1,stored:1})};
                if(url.includes('publicforui'))return {ok:true,status:200,json:async()=>({id:100,publicId:'CP3G9KS'})};
                return {ok:true,status:200,json:async()=>({status:0,total:1,nodes:[fieldNode()]})};
            });
            const directRun=await call(handleReccies,sender,{operation:'check',revision:state.reccieTracker.revision,rowIds:[2]});
            expect(fetchMock.mock.calls.some(([url,opts])=>url.startsWith('https://script.google.com/')&&JSON.parse(opts.body).operation==='getSharedChecks')).toBe(false);
            expect(fetchMock.mock.calls.some(([url,opts])=>url.startsWith('https://script.google.com/')&&JSON.parse(opts.body).operation==='putSharedChecks')).toBe(true);
            expect(directRun.tracker.checks[2].sharedCacheHit).toBeUndefined();
        }finally{chrome.runtime.sendMessage=origSend;chrome.storage.session.get=origSession;}
    });
    test('handleReccies routes manual autoCommitTrackerWrite instead of throwing Unknown Reccies action',async()=>{
        const sheetUrl='https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495';
        const requestId='01234567-89ab-cdef-0123-456789abcdef';
        const origPermissions=chrome.permissions,origSession=chrome.storage.session.get;
        chrome.permissions={contains:jest.fn(async()=>true)};
        chrome.storage.session.get=jest.fn(async()=>({recciePerUserWriterIdentity:'harry@example.com'}));
        fetchMock.mockImplementation(async url=>{
            if(String(url).startsWith('https://docs.google.com/'))return {ok:true,headers:{get:()=> 'text/csv'},text:async()=>csv};
            return {ok:true,url:'https://script.googleusercontent.com/echo',headers:{get:()=> 'application/json'},json:async()=>({ok:true,service:'ops-toolshed-reccies-writer',protocol:1,requestId,mode:'main',month:'2026-09',state:'complete',kind:'status',results:[{dNumber:'D03120200',campaignId:'CP3G9KS',month:'2026-09',state:'updated',after:'Yes',confirmed:true}]})};
        });
        try{
            await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09'});
            const res=await call(handleReccies,sender,{operation:'autoCommitTrackerWrite',requestId,mode:'main',month:'2026-09',revision:state.reccieTracker.revision,rowIds:[2]});
            expect(res.status).toBe('success');
            expect(res.write.state).toBe('complete');
            expect(res.tracker.rows[0].reccied).toBe('Yes');
        }finally{chrome.permissions=origPermissions;chrome.storage.session.get=origSession;}
    });
    test('refresh with skipIfUnchanged preserves existing importedAt and revision without storage write',async()=>{
        const sheetUrl='https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495';
        fetchMock.mockImplementation(async()=>({ok:true,headers:{get:()=> 'text/csv'},text:async()=>csv}));
        const first=await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09'});
        chrome.storage.local.set.mockClear();
        const second=await call(handleReccies,sender,{operation:'refresh',url:sheetUrl,month:'2026-09',preserveChecks:true,skipIfUnchanged:true});
        expect(second.tracker.revision).toBe(first.tracker.revision);
        expect(second.readTiming.unchanged).toBe(true);
        expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });
});
