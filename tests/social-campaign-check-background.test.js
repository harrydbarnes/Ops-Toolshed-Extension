jest.mock('../background/feature-mode',()=>({isFeatureModeActive:jest.fn(()=>true)}));
const { isFeatureModeActive } = require('../background/feature-mode');
const manager = require('../background/social-campaign-check');
const core = require('../social-campaign-core');
const api = require('../meta-report-api');
const fields = values=>Object.entries(values).map(([id,value])=>({id,value}));
const grid = { total:1,nodes:[{fields:fields({id:'1',placementNumber:'P1',placementType:'1',providerTypeId:'3',adserverInstanceId:'123',accountCode:'88',campaignIdOnExternalProvider:'99',placementCurrencyCode:'GBP',supplierCost:'125',budgetPayableAmount:'100',flightStart:'2026-06-01',flightEnd:'2026-06-30'})}] };
const snapshot = {campaign:{id:'99',account_id:'88',name:'Campaign',lifetime_budget:'15000'},account:{id:'88',currency:'GBP',timezone_name:'Europe/London'},adSets:[{id:'a',start_time:'2026-06-01',end_time:'2026-06-30'}],dailySpend:[]};
describe('Opt-in background campaign checks',()=>{
    let storage, getSnapshot, verifyAccountAccess, getCandidates, getCreation;
    beforeEach(()=>{
        resetMocks();isFeatureModeActive.mockReturnValue(true);
        globalThis.socialCampaignCore=core;globalThis.metaReportApi=api;
        storage={socialBookingMetaApiCredentials:{accessToken:'secret'}};
        chrome.storage.local.get.mockImplementation(async key=>typeof key==='string'?{[key]:storage[key]}:storage);
        chrome.storage.local.set.mockImplementation(async values=>Object.assign(storage,values));
        chrome.storage.sync.get.mockResolvedValue({allFeaturesDisabled:false,onboardingAudience:'prisma'});
        chrome.runtime.id='test-id';chrome.runtime.getURL.mockImplementation(path=>`chrome-extension://test-id/${path}`);
        chrome.tabs.get.mockResolvedValue({id:5,url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPTEST'});
        global.fetch=jest.fn(async url=>({ok:true,status:200,json:async()=>url.includes('publicforui')?{id:1234,publicId:'CPTEST',agencyId:1,campaignName:'Prisma campaign'}:url.includes('/hybrid/rc')?grid:['P1']}));
        getSnapshot=jest.fn().mockResolvedValue(snapshot);
        verifyAccountAccess=jest.fn().mockResolvedValue({accountId:'88',name:'Ad account'});
        getCandidates=jest.fn().mockResolvedValue([]);getCreation=jest.fn().mockResolvedValue(null);
        jest.spyOn(api,'createClient').mockReturnValue({getCampaignSnapshot:getSnapshot,verifyAccountAccess,getCampaignCandidates:getCandidates,getCampaignCreation:getCreation});
    });
    afterEach(()=>{jest.restoreAllMocks();delete global.fetch;});
    function sharedFixture(ref, budget='15000', bad=false) {
        const original=fetch.getMockImplementation();
        const linked={total:1,nodes:[{fields:fields({id:'2',placementNumber:ref,placementType:'1',providerTypeId:'3',adserverInstanceId:'456',accountCode:bad?'22':'88',campaignIdOnExternalProvider:'99',placementCurrencyCode:'GBP',budgetPayableAmount:'50',flightStart:'2026-06-01',flightEnd:'2026-06-30'})}]};
        getSnapshot.mockResolvedValue({...snapshot,campaign:{...snapshot.campaign,lifetime_budget:budget},
            dailySpend:[{date_start:'2026-06-01',date_stop:'2026-06-01',spend:'90'}]});
        fetch.mockImplementation(async(url,opts)=>{
            const json=data=>({ok:true,json:async()=>data});
            if(url.includes('/accounts/88/campaigns/99'))return json(['P1',ref,ref]);
            if(url.endsWith('/home/search/'+ref))return json({campaignId:'CPOTHER',status:'SUCCESSFUL',excludedPlacement:false,matchedFields:{placementNumber:[ref]}});
            if(url.endsWith('/publicforui/CPOTHER'))return json({publicId:'CPOTHER',agencyId:1,id:555});
            if(url.endsWith('/555/queryservice/mediaplan/hybrid/rc'))return json(linked);
            if(url.endsWith('/actualize')){
                const other=url.includes('/555/');
                return json({nodes:[{fields:fields({placementNumber:other?ref:'P1',month:'2026-06-01',payableActualCost:other?'30':budget==='10000'?'90':'60',actualizationIsActualized:true})}]});
            }
            return original(url,opts);
        });
    }
    test('combines verified placements and monthly actuals once, and caches only ownership',async()=>{
        sharedFixture('P3MBY4C');
        const [result]=(await manager.checkSocialCampaign('CPTEST')).results;
        expect(result).toMatchObject({coverage:true,budget:150,totalSpend:90,linkScope:{state:'combined'},months:[{actual:90,meta:90,delta:0}]});
        expect(result.months[0].placements.map(p=>p.prismaId)).toEqual(['CPTEST','CPOTHER']);
        expect(getSnapshot).toHaveBeenCalledTimes(1);
        await manager.checkSocialCampaign('CPTEST');
        expect(fetch.mock.calls.filter(([u])=>u.endsWith('/home/search/P3MBY4C'))).toHaveLength(1);
        expect(fetch.mock.calls.filter(([u])=>u.endsWith('/publicforui/CPOTHER'))).toHaveLength(2);
    });
    test('defers a clean local check until requested and expands every monitored check',async()=>{
        sharedFixture('PDEFER','10000');
        expect((await manager.checkSocialCampaign('CPTEST')).results[0].linkScope.state).toBe('deferred');
        expect(fetch.mock.calls.some(([u])=>u.includes('/home/search/'))).toBe(false);
        expect((await manager.checkSocialCampaign('CPTEST',false,true)).results[0].budget).toBe(150);
        storage.socialCampaignChecks.CPTEST.monitor=true;
        expect((await manager.checkSocialCampaign('CPTEST',true)).results[0].linkScope.state).toBe('combined');
    });
    test('never adds a different Meta account or asserts a final variance on incomplete links',async()=>{
        sharedFixture('POTHER','15000',true);
        const [r]=(await manager.checkSocialCampaign('CPTEST')).results;
        expect(r).toMatchObject({budget:100,coverage:false,linkScope:{state:'incomplete'}});
        expect(r.months[0].delta).toBeNull();
        expect(r.findings.join()).not.toContain('higher than');
    });
    test.each([[true,'0',1000],[false,'0',null],[true,null,null],[true,'9.99',1]])('checks monthly status %s and amount %s',async(flag,amount,delta)=>{
        const original=fetch.getMockImplementation();
        fetch.mockImplementation(async(url,opts)=>url.endsWith('/actualize')?{ok:true,json:async()=>({nodes:[{fields:fields({
            placementNumber:'P1',month:'2026-06-01',payableActualCost:amount,actualizationIsActualized:flag
        })}]})}:original(url,opts));
        getSnapshot.mockResolvedValue({...snapshot,dailySpend:[{date_start:'2026-06-01',date_stop:'2026-06-01',spend:'10'}]});
        const {results}=await manager.checkSocialCampaign('CPTEST');
        expect(results[0].months[0].delta).toBe(delta);
        expect(results[0].findings.some(s=>s.startsWith('Monthly spend'))).toBe(delta===1000);
    });
    test('validation and disabled-feature failures both reject the returned promise', async () => {
        const failure = jest.fn();
        await manager.checkSocialCampaign('invalid').catch(failure);
        expect(failure).toHaveBeenCalledWith(expect.objectContaining({ message: 'Choose a valid Prisma CP number.' }));
        failure.mockClear();
        isFeatureModeActive.mockReturnValue(false);
        await manager.checkSocialCampaign('CPTEST').catch(failure);
        expect(failure).toHaveBeenCalledWith(expect.any(Error));
        expect(fetch).not.toHaveBeenCalled();
    });
    test('failed placement coverage reads retain the comparison with an explicit unverified warning', async () => {
        const original = fetch.getMockImplementation();
        fetch.mockImplementation(async (url, options) => {
            if (url.includes('/accounts/88/campaigns/99')) throw new Error('private response body');
            return original(url, options);
        });
        const record = await manager.checkSocialCampaign('CPTEST');
        expect(record.results).toHaveLength(1);
        expect(record.results[0].coverage).toBe(false);
        expect(record.results[0].warnings).toContain('Linked Prisma placement coverage is incomplete or unverified. Differences may relate to other bookings.');
        expect(JSON.stringify(record)).not.toContain('private response body');
    });
    test('one unavailable link does not discard other current results and monitoring remains opt-in',async()=>{
        const original=fetch.getMockImplementation();
        const multi={total:2,nodes:[...grid.nodes,{fields:fields({id:'2',placementNumber:'P2',placementType:'1',providerTypeId:'3',adserverInstanceId:'123',accountCode:'88',campaignIdOnExternalProvider:'100',placementCurrencyCode:'GBP',budgetPayableAmount:'100',flightStart:'2026-06-01',flightEnd:'2026-06-30'})}]};
        fetch.mockImplementation(async(url,options)=>url.includes('/hybrid/rc')?{ok:true,json:async()=>multi}:original(url,options));
        getSnapshot.mockImplementation(async id=>{if(id==='100')throw Object.assign(new Error('secret provider body'),{metaCode:100});return snapshot;});
        const record=await manager.checkSocialCampaign('CPTEST');
        expect(record.results).toHaveLength(1);expect(record.results[0].campaignId).toBe('99');expect(record.results[0].checkedAt).toBeTruthy();
        expect(record.linkFailures).toHaveLength(1);expect(record.linkFailures[0]).toMatchObject({campaignId:'100',accountId:'88',placements:['P2']});
        expect(record.linkFailures[0].message).toContain('Token can read');expect(record.linkFailures[0].message).not.toContain('secret');expect(record.monitor).not.toBe(true);
        expect(chrome.notifications.create).not.toHaveBeenCalled();
        getSnapshot.mockImplementation(async id=>({...snapshot,campaign:{...snapshot.campaign,id}}));
        const recovered=await manager.checkSocialCampaign('CPTEST');expect(recovered.results).toHaveLength(2);expect(recovered.linkFailures).toEqual([]);
    });
    test('keeps spending candidates separate, validates their snapshots and allows their exact Meta links',async()=>{
        getCandidates.mockResolvedValue([{id:'100',account_id:'88',name:'Campaign'},{id:'101',account_id:'77',name:'Campaign'},{id:'102',account_id:'88',name:'Campaign'}]);
        getSnapshot.mockImplementation(async id=>id==='99'?snapshot:{...snapshot,campaign:{...snapshot.campaign,id},dailySpend:id==='100'?[{date_start:'2026-06-15',date_stop:'2026-06-15',spend:'10'}]:[]});
        const record=await manager.checkSocialCampaign('CPTEST'),linked=record.results[0];
        expect(linked.totalSpend).toBe(0);expect(linked.campaignId).toBe('99');expect(linked.candidates).toHaveLength(1);
        expect(linked.candidates[0]).toMatchObject({campaignId:'100',accountId:'88',totalSpend:10});expect(linked.warnings.join(' ')).toContain('reason is not confirmed');
        expect(getSnapshot).not.toHaveBeenCalledWith('101');
        const response=jest.fn();chrome.tabs.query.mockResolvedValue([]);
        await manager.handleSocialCheck({...linkRequest(),metaCampaignId:'100'},senderPage(),response);
        expect(response).toHaveBeenLastCalledWith({status:'success'});expect(new URL(chrome.tabs.create.mock.calls.at(-1)[0].url).searchParams.get('selected_campaign_ids')).toBe('100');
    });
    test('optional discovery failures keep the linked result and report incomplete search',async()=>{
        getCandidates.mockRejectedValue(new Error('secret provider response'));
        const record=await manager.checkSocialCampaign('CPTEST');
        expect(record.results[0].warnings.join(' ')).toContain('could not be searched');expect(record.results[0].warnings.join(' ')).not.toContain('secret');
    });
    test('a failed candidate does not discard later spending candidates or the linked comparison', async () => {
        getCandidates.mockResolvedValue([
            { id: '100', account_id: '88', name: 'Campaign' },
            { id: '102', account_id: '88', name: 'Campaign' }
        ]);
        getSnapshot.mockImplementation(async id => {
            if (id === '99') return snapshot;
            if (id === '100') throw new Error('private provider response');
            return { ...snapshot, campaign: { ...snapshot.campaign, id }, dailySpend: [{ date_start: '2026-06-15', date_stop: '2026-06-15', spend: '10' }] };
        });
        const record = await manager.checkSocialCampaign('CPTEST');
        expect(record.results[0].campaignId).toBe('99');
        expect(record.results[0].candidates.map(item => item.campaignId)).toEqual(['102']);
        expect(record.results[0].warnings).toContain('A possible campaign could not be checked. Candidate search is incomplete.');
        expect(record.linkFailures).toEqual([]);
        expect(JSON.stringify(record)).not.toContain('private provider response');
    });
    test('an expired token during candidate review aborts without publishing a partial success', async () => {
        getCandidates.mockResolvedValue([{ id: '100', account_id: '88', name: 'Campaign' }]);
        getSnapshot.mockImplementation(async id => {
            if (id === '99') return snapshot;
            throw Object.assign(new Error('private token response'), { metaCode: 190, source: 'meta' });
        });
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow('expired or is invalid');
        const saved = storage.socialCampaignChecks.CPTEST;
        expect(saved.results).toBeUndefined();
        expect(saved.checkedAt).toBeUndefined();
        expect(JSON.stringify(saved)).not.toContain('private token response');
    });
    test('reads explicit Prisma origin only from identity-verified booking details',async()=>{
        const original=fetch.getMockImplementation();
        fetch.mockImplementation(async(url,options)=>url.includes('/placement/placementId/')?{ok:true,json:async()=>({id:1,campaignId:1234,externalEntityOrigin:'PRISMA'})}:original(url,options));
        let record=await manager.checkSocialCampaign('CPTEST');
        expect(record.results[0].prismaOrigins).toEqual([{placementNumber:'P1',origin:'PRISMA',sourceId:'1'}]);
        fetch.mockImplementation(async(url,options)=>url.includes('/placement/placementId/')?{ok:true,json:async()=>({id:2,campaignId:1234,externalEntityOrigin:'PRISMA'})}:original(url,options));
        record=await manager.checkSocialCampaign('CPTEST');
        expect(record.results[0].prismaOrigins[0].origin).toBeNull();
    });
    test('uses verified leaf controls and traffic state to forecast a pending increment',async()=>{
        const pendingGrid={total:2,nodes:[grid.nodes[0],{fields:fields({...Object.fromEntries(grid.nodes[0].fields.map(field=>[field.id,field.value])),id:'2',placementNumber:'P2',budgetPayableAmount:'50',flightStart:'2026-07-01',flightEnd:'2026-07-31'})}]};
        fetch.mockImplementation(async url=>({ok:true,json:async()=>url.includes('publicforui')?{id:1234,publicId:'CPTEST',agencyId:1}:url.includes('/hybrid/rc')?pendingGrid:url.includes('/placement/placementId/')?{id:url.endsWith('/1')?1:2,campaignId:1234,externalCampaignId:'99',campaignBudgetCurrencyCode:'GBP',flightStart:url.endsWith('/1')?'2026-06-01':'2026-07-01',budgetCost:url.endsWith('/1')?'100':'50',budgetOptimization:'LIFETIME',budgetControl:url.endsWith('/1')?'replace_budget':'increment_budget',isPlacementTrafficked:url.endsWith('/1')}:['P1','P2']}));
        getSnapshot.mockResolvedValue({...snapshot,campaign:{...snapshot.campaign,lifetime_budget:'10000'}});
        const result=(await manager.checkSocialCampaign('CPTEST')).results[0];
        expect(result.metaComparisonBudget).toBe(100);expect(result.upweightPlan.pending[0]).toMatchObject({amount:50,projectedBudget:150,risk:false});
        expect(result.findings.join(' ')).not.toContain('lower than booked');
    });
    test.each([100,200,10])('reports account-specific access failures (%s), not a token-renewal prompt',async code=>{
        verifyAccountAccess.mockRejectedValue(Object.assign(new Error('Provider error secret'),{metaCode:code,source:'meta'}));
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/ad account 88/);
        const saved=storage.socialCampaignChecks.CPTEST;
        expect(saved.error).toContain("system user");expect(saved.error).toContain('P1');
        expect(saved.error).not.toContain('secret');expect(saved.error).not.toContain('replace it');
        expect(saved.latestPrisma.bookings).toHaveLength(1);expect(getSnapshot).not.toHaveBeenCalled();
    });
    test('an expired token during account verification still asks to replace the token',async()=>{
        verifyAccountAccess.mockRejectedValue(Object.assign(new Error('secret'),{metaCode:190,source:'meta'}));
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/expired or is invalid/);
        expect(getSnapshot).not.toHaveBeenCalled();
    });
    test('distinguishes a readable account from a missing campaign or denied reporting access',async()=>{
        getSnapshot.mockRejectedValue(Object.assign(new Error('secret'),{metaCode:100,source:'meta'}));
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/Token can read Meta ad account 88, but campaign 99/);
        expect(storage.socialCampaignChecks.CPTEST.error).not.toContain('assign this ad account');
    });
    const senderPage=()=>({id:'test-id',url:'chrome-extension://test-id/social-campaign-check.html'});
    const linkRequest=()=>({operation:'openMeta',campaignId:'CPTEST',metaCampaignId:'99',accountId:'88'});
    test('opens only the checked campaign and learns the portfolio for its ad account',async()=>{
        await manager.checkSocialCampaign('CPTEST');
        chrome.tabs.query.mockResolvedValue([{url:'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=88&business_id=123',active:true},{url:'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=77&business_id=999',active:true}]);
        const response=jest.fn();await manager.handleSocialCheck(linkRequest(),senderPage(),response);
        expect(response).toHaveBeenCalledWith({status:'success'});
        const url=new URL(chrome.tabs.create.mock.calls.at(-1)[0].url);
        expect(url.searchParams.get('filter_set')).toBe('CAMPAIGN_GROUP_SELECTED-STRING_SET\u001eIN\u001e["99"]');
        expect(url.searchParams.get('selected_campaign_ids')).toBe('99');expect(url.searchParams.get('act')).toBe('88');
        expect(url.searchParams.get('business_id')).toBe('123');expect(url.searchParams.get('global_scope_id')).toBe('123');
        expect(storage.socialMetaPortfolioByAccount).toEqual({'88':'123'});
        chrome.tabs.query.mockResolvedValue([]);await manager.handleSocialCheck(linkRequest(),senderPage(),response);
        expect(new URL(chrome.tabs.create.mock.calls.at(-1)[0].url).searchParams.get('business_id')).toBe('123');
    });
    test('never borrows a different ad account portfolio or opens unverified campaigns',async()=>{
        await manager.checkSocialCampaign('CPTEST');
        chrome.tabs.query.mockResolvedValue([{url:'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=77&business_id=999'}]);
        const response=jest.fn();await manager.handleSocialCheck(linkRequest(),senderPage(),response);
        expect(new URL(chrome.tabs.create.mock.calls.at(-1)[0].url).searchParams.has('business_id')).toBe(false);
        chrome.tabs.create.mockClear();await manager.handleSocialCheck({...linkRequest(),metaCampaignId:'333'},senderPage(),response);
        expect(chrome.tabs.create).not.toHaveBeenCalled();expect(response).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}));
    });
    test('one-off checks directly refresh Prisma without enrolling a monitor',async()=>{
        const result=await manager.checkSocialCampaign('CPTEST');
        expect(result.monitor).not.toBe(true);expect(result.results[0].budget).toBe(100);
        expect(fetch.mock.calls[1][1]).toMatchObject({method:'PUT',credentials:'include',redirect:'error'});
        expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({start:0,end:0});
        expect(chrome.notifications.create).not.toHaveBeenCalled();
    });
    test('monitoring needs a successful check; alerts repeat only when actionable state changes',async()=>{
        await expect(manager.setSocialMonitoring('CPNEW',true)).rejects.toThrow(/Complete/);
        await manager.checkSocialCampaign('CPTEST');await manager.setSocialMonitoring('CPTEST',true);
        expect(chrome.alarms.create).toHaveBeenCalledWith(manager.SOCIAL_CHECK_ALARM,{periodInMinutes:30});
        await manager.pollSocialCampaigns();await manager.pollSocialCampaigns();
        expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
        getSnapshot.mockResolvedValue({...snapshot,campaign:{...snapshot.campaign,lifetime_budget:'5000'}});
        await manager.pollSocialCampaigns();expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
        await manager.pollSocialCampaigns();expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
        await manager.setSocialMonitoring('CPTEST',false);await manager.pollSocialCampaigns();expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
    });
    test('scheduled check failures are saved and alerted once while later monitors still run', async () => {
        await manager.checkSocialCampaign('CPTEST');
        await manager.setSocialMonitoring('CPTEST', true);
        storage.socialCampaignChecks.CPNEXT = { ...storage.socialCampaignChecks.CPTEST, campaignId: 'CPNEXT' };
        getSnapshot.mockRejectedValue(new Error('Meta private provider body'));
        await manager.pollSocialCampaigns();
        expect(storage.socialCampaignChecks.CPTEST.error).toContain('Meta check failed');
        expect(storage.socialCampaignChecks.CPNEXT.error).toBeTruthy();
        expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(storage.socialCampaignChecks)).not.toContain('private provider body');
        await manager.pollSocialCampaigns();
        expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
    });
    test('failed checks preserve and label the last successful result, without retaining provider error secrets',async()=>{
        const original=await manager.checkSocialCampaign('CPTEST');
        getSnapshot.mockRejectedValue(new Error('Meta token secret failed'));
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/Meta check failed/);
        expect(storage.socialCampaignChecks.CPTEST.checkedAt).toBe(original.checkedAt);
        expect(storage.socialCampaignChecks.CPTEST.results).toEqual(original.results);
        expect(storage.socialCampaignChecks.CPTEST.error).not.toContain('secret');
    });
    test('stopping monitoring during a check prevents its pending notification and stale write',async()=>{
        await manager.checkSocialCampaign('CPTEST');await manager.setSocialMonitoring('CPTEST',true);
        let finish;getSnapshot.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
        const running=manager.checkSocialCampaign('CPTEST',true);
        for(let attempt=0;attempt<30&&!finish;attempt++)await Promise.resolve();
        expect(finish).toBeDefined();await manager.setSocialMonitoring('CPTEST',false);finish(snapshot);await running;
        expect(storage.socialCampaignChecks.CPTEST.monitor).toBe(false);expect(chrome.notifications.create).not.toHaveBeenCalled();
    });
    test('feature shutdown and non-Prisma audience prevent API requests',async()=>{
        isFeatureModeActive.mockReturnValue(false);
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/Enable Prisma/);
        isFeatureModeActive.mockReturnValue(true);chrome.storage.sync.get.mockResolvedValue({onboardingAudience:'non-prisma'});
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/Enable Prisma/);
        expect(fetch).not.toHaveBeenCalled();await manager.setupSocialCheckAlarm();expect(chrome.alarms.clear).toHaveBeenCalledWith(manager.SOCIAL_CHECK_ALARM);
    });
    test('rejects callers outside the approved extension page and Prisma tab',async()=>{
        const send=jest.fn();await manager.handleSocialCheck({operation:'check',campaignId:'CPTEST'},{id:'foreign',url:'https://example.com/'},send);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({status:'error'}));expect(fetch).not.toHaveBeenCalled();
    });
    test.each([undefined, '', 'not a URL', 'https://[invalid'])('rejects malformed caller URL %s before any network request', async url => {
        const send = jest.fn();
        await manager.handleSocialCheck({ operation: 'check', campaignId: 'CPTEST' }, { id: 'test-id', url }, send);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', message: 'Campaign checks require Prisma or the Live campaign checks page.' }));
        expect(fetch).not.toHaveBeenCalled();
    });
    test('Prisma overlays can only check or monitor the campaign open in their own tab',async()=>{
        const sender={id:'test-id',url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPTEST',tab:{id:5}};
        const send=jest.fn();await manager.handleSocialCheck({operation:'check',campaignId:'CPOTHER'},sender,send);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({status:'error'}));expect(fetch).not.toHaveBeenCalled();
        await manager.handleSocialCheck({operation:'check',campaignId:'CPTEST'},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'success'}));
    });
    test('monitoring overview can check and stop an opted-in campaign from another Prisma campaign',async()=>{
        await manager.checkSocialCampaign('CPTEST');await manager.setSocialMonitoring('CPTEST',true);
        chrome.tabs.get.mockResolvedValue({id:5,url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPOTHER'});
        const sender={id:'test-id',url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPOTHER',tab:{id:5}},send=jest.fn();
        await manager.handleSocialCheck({operation:'check',campaignId:'CPTEST',fromMonitorOverview:true},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'success'}));
        await manager.handleSocialCheck({operation:'monitor',campaignId:'CPTEST',monitor:false,fromMonitorOverview:true},sender,send);
        expect(send).toHaveBeenLastCalledWith({status:'success'});expect(storage.socialCampaignChecks.CPTEST.monitor).toBe(false);
        await manager.handleSocialCheck({operation:'monitor',campaignId:'CPTEST',monitor:true,fromMonitorOverview:true},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}));
        await manager.handleSocialCheck({operation:'check',campaignId:'CPTEST',fromMonitorOverview:true},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}));
    });
    test('expired tokens are shown as a specific access problem',async()=>{
        getSnapshot.mockRejectedValue(Object.assign(new Error('Token expired code 190'),{metaCode:190,source:'meta'}));
        await expect(manager.checkSocialCampaign('CPTEST')).rejects.toThrow(/token has expired or is invalid/);
        expect(storage.socialCampaignChecks.CPTEST.latestPrisma.bookings[0].budget).toBe(100);
    });
    test('does not report monitoring as enabled if Chrome cannot schedule its alarm',async()=>{
        await manager.checkSocialCampaign('CPTEST');chrome.alarms.create.mockRejectedValueOnce(new Error('Alarm unavailable'));
        await expect(manager.setSocialMonitoring('CPTEST',true)).rejects.toThrow(/could not be scheduled/);
        expect(storage.socialCampaignChecks.CPTEST.monitor).toBe(false);
    });
    test('Meta access opens a standalone credential screen without a report workflow',async()=>{
        const sender={id:'test-id',url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPTEST',tab:{id:5}};
        const send=jest.fn();await manager.handleSocialCheck({operation:'access',campaignId:'CPTEST'},sender,send);
        expect(chrome.tabs.create).toHaveBeenCalledWith({url:'chrome-extension://test-id/meta-access.html'});expect(fetch).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith({status:'success'});
    });
    test.each(['open','access','check'])('%s uses the current tab campaign after SPA navigation',async operation=>{
        const sender={id:'test-id',frameId:0,url:'https://go.mediaocean.com/campaign-management/#route=campaigns',tab:{id:5,url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPOLD'}};
        const send=jest.fn();await manager.handleSocialCheck({operation,campaignId:'CPTEST',listOnly:true},sender,send);
        expect(chrome.tabs.get).toHaveBeenCalledWith(5);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({status:'success'}));
        if(operation==='open')expect(chrome.tabs.create).toHaveBeenCalledWith({url:'chrome-extension://test-id/social-campaign-check.html'});
        if(operation==='access')expect(chrome.tabs.create).toHaveBeenCalledWith({url:'chrome-extension://test-id/meta-access.html'});
        if(operation==='check')expect(getSnapshot).toHaveBeenCalledWith('99');
    });
    test('a stale campaign request is rejected after the tab navigates to another campaign or site',async()=>{
        const sender={id:'test-id',url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPTEST',tab:{id:5}};
        const send=jest.fn();chrome.tabs.get.mockResolvedValue({url:'https://go.mediaocean.com/campaign-management/#campaign-id=CPOTHER'});
        await manager.handleSocialCheck({operation:'check',campaignId:'CPTEST'},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}));
        chrome.tabs.get.mockResolvedValue({url:'https://example.com/#campaign-id=CPTEST'});
        await manager.handleSocialCheck({operation:'open',listOnly:true},sender,send);
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}));
        expect(fetch).not.toHaveBeenCalled();expect(chrome.tabs.create).not.toHaveBeenCalled();
    });
});
