const path = require('path');
const fs = require('fs');
const {JSDOM} = require('jsdom');
const {readScript} = require('./helpers/read-script');
const core = require('../reccie-core');
const flush = () => new Promise(resolve => setImmediate(resolve));
const html = fs.readFileSync(path.resolve(__dirname,'../reccies.html'),'utf8');
const base = {sourceRow:2,dNumber:'D03120200',campaignId:'CP3G9KS',month:'2026-09',buyer:'Buyer',ops:'Harry',group:'Harry',client:'Client',campaignName:'Campaign',supplier:'Supplier',order:'Order',comments:'',gross:'10',reccied:'No',issue:''};
const initial = () => ({revision:'test',month:'2026-09',source:{type:'csv'},importedAt:'2026-10-20T12:00:00Z',rows:[{...base},{...base,sourceRow:3,dNumber:'D03144023',reccied:'Yes',supplier:'<img src=x onerror=alert(1)>'},{...base,sourceRow:4,dNumber:'D03144020',ops:'Other'}],checks:{}});
function setStatuses(win,...statuses) {
    win.document.getElementById('tracker-status').value=statuses.includes('outstanding')?'outstanding':statuses.includes('reconciled')?'reconciled':'any';
    const inputs=[...win.document.querySelectorAll('[data-status]')];
    inputs.forEach(input=>{input.checked=statuses.includes(input.dataset.status);});
    inputs[0].dispatchEvent(new win.Event('change'));
}
function setGrouping(win,value) {
    win.document.getElementById('show-by').value=value;
    win.document.getElementById('show-by').dispatchEvent(new win.Event('change'));
}
function create(preferences={},source,uiEnabled,now,perUser=false) {
    const dom = new JSDOM(html,{url:'https://extension.test/reccies.html',runScripts:'dangerously',pretendToBeVisual:true});
    const win=dom.window;
    if(now){const NativeDate=win.Date;win.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[now]));}static now(){return new NativeDate(now).getTime();}};}
    let data={reccieTracker:initial(),recciePreferences:{person:'Harry',assignment:'ops',showBy:'dnumber',trackerStatus:'outstanding',statuses:[],...preferences}};
    if(source)data.reccieTracker.source=source;
    if ('statuses' in preferences && !('trackerStatus' in preferences)) data.recciePreferences.trackerStatus='any';
    win.reccieCore=core;
    if(perUser)win.eval(readScript(path.resolve(__dirname,'../reccie-writer-mode.js')));
    let onMessageHandler;
    win.chrome={storage:{local:{get:jest.fn(async()=>data),set:jest.fn(async values=>Object.assign(data,values))},onChanged:{addListener:jest.fn()}},permissions:{request:jest.fn(async()=>true),contains:jest.fn(async()=>true)},runtime:{onMessage:{addListener:jest.fn(fn=>{onMessageHandler=fn;})},sendMessage:jest.fn(async request=>{
        if(request.operation==='check') {
            request.rowIds.forEach(id=>{data.reccieTracker.checks[id]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-10-20T13:00:00Z'};});
            const method=core.verificationMethod(request.method);
            data.reccieTracker.lastCheckTiming={method,concurrency:method.concurrency,campaignsDetail:[],retries:0};
        }
        return {status:'success',tracker:data.reccieTracker};
    })}};
    win.eval(readScript(path.resolve(__dirname,'../search-highlight.js')));
    win.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
    win.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};
    win.eval(readScript(path.resolve(__dirname,'../reccie-status.js')));
    if(uiEnabled!==undefined){
        win.chrome.storage.sync={get:jest.fn(async()=>({recciesV2Enabled:uiEnabled}))};
        win.eval(readScript(path.resolve(__dirname,'../reccies-ui.js')));
    }
    win.eval(readScript(path.resolve(__dirname,'../reccie-writes-ui.js')));
    win.eval(readScript(path.resolve(__dirname,'../reccies.js')));
    return {dom,win,getData:()=>data,emitMessage:msg=>onMessageHandler?.(msg)};
}
describe('Reccies sidebar',()=>{
    const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
    const writeId='01234567-89ab-cdef-0123-456789abcdef';
    const clickDialog=(win,label)=>[...win.document.querySelectorAll('dialog button')].find(button=>button.textContent===label).click();
    test.each([false,true])('report metadata remains outside collapsed settings in UI v2=%s',async ui=>{
        const {dom,win}=create({},undefined,ui);
        try {
            await flush(); await flush();
            const status=win.document.getElementById('source-status');
            expect(status.textContent).toContain('Report 2026-09');
            expect(status.closest('#source-details')).toBeNull();
            win.document.getElementById('source-details').removeAttribute('open');
            expect(status.closest('details:not([open])')).toBeNull();
        } finally { dom.window.close(); }
    });
    test('CSV drops are blocked while reading a file and during verification',async()=>{
        const {dom,win}=create();
        try {
            await flush(); await flush();
            let finishRead;
            const first={name:'first.csv',size:10,text:jest.fn(()=>new Promise(resolve=>{finishRead=resolve;}))};
            const second={name:'second.csv',size:10,text:jest.fn(async()=> 'csv')};
            const drop=file=>{const event=new win.Event('drop',{bubbles:true,cancelable:true});Object.defineProperty(event,'dataTransfer',{value:{files:[file],types:['Files']}});win.document.getElementById('csv-drop-zone').dispatchEvent(event);};
            drop(first); drop(second);
            expect(first.text).toHaveBeenCalledTimes(1); expect(second.text).not.toHaveBeenCalled();
            finishRead('csv'); await flush(); await flush();
            let finishCheck;
            win.chrome.runtime.sendMessage.mockImplementation(request=>request.operation==='check'?new Promise(resolve=>{finishCheck=resolve;}):Promise.resolve({status:'success',tracker:initial()}));
            win.document.getElementById('check-rows').click(); await flush();
            drop(second); expect(second.text).not.toHaveBeenCalled();
            finishCheck({status:'success',tracker:initial()}); await flush();
        } finally { dom.window.close(); }
    });
    test('rejects invalid CSV files and clears the chooser for reselection',async()=>{
        const {dom,win}=create();
        try {
            await flush(); await flush();
            const input=win.document.getElementById('csv-file');
            for(const file of [{name:'report.txt',type:'',size:1},{name:'report.csv',size:5000001}]) {
                Object.defineProperty(input,'files',{configurable:true,value:[file]});
                input.dispatchEvent(new win.Event('change')); await flush();
                expect(win.document.getElementById('message').classList.contains('error')).toBe(true);
                expect(input.value).toBe('');
            }
            expect(win.chrome.runtime.sendMessage.mock.calls.some(([request])=>request.operation==='import')).toBe(false);
        } finally { dom.window.close(); }
    });
    test.each([['2026-09',false], ['2026-08',true]])('missing booking notice is scoped to the Main Tracker month %s',async(month,hidden)=>{
        const {dom,win,getData}=create({},liveSource);
        try {
            getData().reccieAutomationLastRun={kind:'missing-main-booking',state:'attention',month,campaignId:'CP3G9KS',message:'A booking is missing: D03155229.'};
            await flush(); await flush();
            const notice=win.document.getElementById('background-progress');
            expect(notice.hidden).toBe(hidden);
            if (!hidden) expect(notice.textContent).toContain('A booking is missing: D03155229.');
        } finally { dom.window.close(); }
    });
    test('a scheduled notice changes to waiting as soon as its due time passes', async () => {
        const {dom,win,getData}=create();
        try {
            let time = Date.now(), expire;
            win.Date.now = () => time;
            const setTimeout = win.setTimeout.bind(win);
            win.setTimeout = (callback, delay) => {
                if (delay === 1000) expire = callback;
                return setTimeout(callback, delay);
            };
            getData().reccieAutomationLastRun = {state:'scheduled',campaignId:'CP3G9KS',due:time+1000,message:'Verification scheduled.'};
            getData().reccieFinancialJobs = {'CP3G9KS:2026-09':{campaignId:'CP3G9KS',month:'2026-09',due:time+1000}};
            await flush();
            const notice=win.document.getElementById('background-progress');
            expect(notice.textContent).toContain('due ');
            time += 1000;
            expire();
            expect(notice.textContent).toContain('Waiting to start');
            expect(notice.textContent).not.toContain('due ');
        } finally { dom.window.close(); }
    });
    test.each(['scheduled','waiting'])('a %s banner requires its own queued job and clears when removed', async state => {
        const {dom,win,getData}=create();
        try {
            const due = Date.now() - 1000;
            const job = {campaignId:'CP3G9KS',month:'2026-09',due};
            getData().reccieAutomationLastRun = {...job,state,months:[job.month],message:'Another check is running.'};
            const otherJobs = {'CP3G9KS:2026-10':{...job,month:'2026-10'}};
            getData().reccieFinancialJobs = otherJobs;
            await flush();
            const banner = win.document.getElementById('background-progress');
            expect(banner.hidden).toBe(true);
            const onStorageChanged = win.chrome.storage.onChanged.addListener.mock.calls[0][0];
            onStorageChanged({reccieFinancialJobs:{newValue:{...otherJobs,'CP3G9KS:2026-09':job}}},'local');
            expect(banner.hidden).toBe(false);
            expect(banner.textContent).toContain('Waiting to start');
            onStorageChanged({reccieFinancialJobs:{newValue:otherJobs}},'local');
            expect(banner.hidden).toBe(true);
        } finally { dom.window.close(); }
    });
    test('notice dismissal offers a persistent opt-out for that result',async()=>{
        const result={at:'2026-11-06T10:00:00Z',state:'attention',message:'Check manually.'};
        const {dom,win,getData}=create(); getData().reccieAutomationLastRun=result;
        try {
            await flush(); await flush();
            const notice=win.document.getElementById('background-progress');
            notice.querySelector('.background-progress-dismiss').click();
            expect(notice.textContent).toContain("We'll remind you next time.");
            notice.querySelector('.background-progress-forget').click(); await flush();
            expect(notice.hidden).toBe(true);
            expect(getData().reccieDismissedAutomationResult).toBe(JSON.stringify(result));
        } finally { dom.window.close(); }
        const reopened=create();
        reopened.getData().reccieAutomationLastRun=result;
        reopened.getData().reccieDismissedAutomationResult=JSON.stringify(result);
        try { await flush(); await flush(); expect(reopened.win.document.getElementById('background-progress').hidden).toBe(true); }
        finally { reopened.dom.window.close(); }
        const next=create();
        next.getData().reccieAutomationLastRun={...result,at:'2026-11-06T11:00:00Z'};
        next.getData().reccieDismissedAutomationResult=JSON.stringify(result);
        try { await flush(); await flush(); expect(next.win.document.getElementById('background-progress').hidden).toBe(false); }
        finally { next.dom.window.close(); }
    });
    test('reminder prompt fades and hides without suppressing the result',async()=>{
        const {dom,win,getData}=create();
        getData().reccieAutomationLastRun={at:'2026-11-06T10:00:00Z',state:'attention'};
        try {
            await flush(); await flush();
            const timers=[];
            jest.spyOn(win,'setTimeout').mockImplementation((callback,delay)=>{timers.push({callback,delay});return timers.length;});
            const notice=win.document.getElementById('background-progress');
            notice.querySelector('.background-progress-dismiss').click();
            expect(notice.classList.contains('is-reminder-prompt')).toBe(true);
            expect(timers[0].delay).toBe(6000); timers[0].callback();
            expect(notice.classList.contains('is-fading')).toBe(true);
            expect(timers[1].delay).toBe(250); timers[1].callback();
            expect(notice.hidden).toBe(true);
            expect(getData().reccieDismissedAutomationResult).toBeUndefined();
        } finally { dom.window.close(); }
    });
    test.each([
        ['2026-10-01T12:00:00',0.5],
        ['2026-10-03T12:00:00',2],
        ['2026-10-08T12:00:00',5]
    ])('Main Tracker counts the following month’s first five weekdays at %s',async(now,expected)=>{
        const {dom,win}=create({},undefined,undefined,now);
        try{await flush();expect(win.document.getElementById('report-month').value).toBe('2026-09');expect(win.document.getElementById('reccie-time-progress').value).toBe(expected);}
        finally{dom.window.close();}
    });
    test('Early Recs uses the report month rather than the following month',async()=>{
        const month=core.currentMonth(),[year,number]=month.split('-').map(Number);
        const first=new Date(year,number-1,1);while([0,6].includes(first.getDay()))first.setDate(first.getDate()+1);
        const now=`${month}-${String(first.getDate()).padStart(2,'0')}T12:00:00`;
        const {dom,win,getData}=create({},undefined,undefined,now);
        getData().reccieViewMode='early';getData().reccieTracker.month=month;
        getData()[`${core.trackerKey('early',month)}:preferences`]={person:'Harry',assignment:'ops',showBy:'dnumber',trackerStatus:'any',statuses:[]};
        try{await flush();await flush();expect(win.document.getElementById('reccie-progress').hidden).toBe(false);expect(win.document.getElementById('reccie-time-progress').value).toBe(0.5);}
        finally{dom.window.close();}
    });
    test.each([
        ['ops','Harry’s Reccies'],
        ['group','Harry’s Group Reccies'],
        ['buyer','Buyer’s Reccies']
    ])('progress identifies the selected %s assignment',async(assignment,expected)=>{
        const {dom,win}=create({assignment,person:assignment==='buyer'?'Buyer':'Harry'});
        try{await flush();expect(win.document.getElementById('reccies-title').textContent).toBe(expected);}
        finally{dom.window.close();}
    });
    test('live-test sidebar blocks writes until account access is checked and activated',async()=>{
        const {dom,win,getData}=create({},liveSource,undefined,undefined,true);
        try{
            let enforced=false;
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='activatePerUserWriter')enforced=true;
                return {status:'success',connection:{email:'jett@example.com',perUser:true,ready:true,enforced,problems:[]}};
            });
            await flush();await flush();const doc=win.document;
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(true);
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-top-slot');
            expect(doc.getElementById('writer-skip-readonly').hidden).toBe(false);
            expect(doc.getElementById('writer-connection').hidden).toBe(false);
            expect(doc.getElementById('writer-connection-status').textContent).toContain('jett@example.com');
            expect(doc.querySelector('.tracker-mark-yes')).toBeNull();expect(doc.getElementById('writer-activate').hidden).toBe(false);
            doc.getElementById('writer-activate').click();await flush();await flush();
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(false);
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-settings-slot');
            expect(doc.getElementById('writer-connection').open).toBe(false);
            expect(doc.getElementById('writer-skip-readonly').hidden).toBe(true);
            expect(doc.getElementById('writer-activation-hint').hidden).toBe(true);
            expect(doc.getElementById('writer-connection-status').textContent).toContain('Ready to update');expect(doc.querySelector('.tracker-mark-yes')).not.toBeNull();
            expect(getData().reccieAutomation).toMatchObject({autoMark:false,afterFinancial:false,clearCommentsOnMarkYes:false});
        }finally{dom.window.close();}
    });
    test('first-time setup can continue in read-only mode and returning users see an inline alert on recheck',async()=>{
        const firstRun=create({},liveSource,undefined,undefined,true);
        try{
            firstRun.win.chrome.runtime.sendMessage.mockResolvedValue({status:'error',code:'WRITER_ACCESS_CHECK_REQUIRED',message:'Choose Check access to confirm your work Google account.'});
            await flush();await flush();
            const doc=firstRun.win.document;
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(true);
            doc.getElementById('writer-skip-readonly').click();
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(false);
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-top-slot');
            expect(doc.getElementById('writer-connection').classList.contains('is-writer-alert')).toBe(true);
        }finally{firstRun.dom.window.close();}
        const returning=create({},liveSource,undefined,undefined,true);
        returning.getData().reccieConfirmedWriterIdentity='harry@example.com';
        try{
            returning.win.chrome.runtime.sendMessage.mockResolvedValue({status:'error',code:'WRITER_ACCESS_CHECK_REQUIRED',message:'Choose Check access to confirm your work Google account.'});
            await flush();await flush();
            const doc=returning.win.document;
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(false);
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-top-slot');
            expect(doc.getElementById('writer-connection').classList.contains('is-writer-alert')).toBe(true);
        }finally{returning.dom.window.close();}
    });
    test('Disconnect account confirms via dialog and resets to Step 1 setup',async()=>{
        const {dom,win,getData}=create({},liveSource,undefined,undefined,true);
        getData().reccieConfirmedWriterIdentity='harry@example.com';
        win.chrome.storage.local.remove=jest.fn(async key=>{delete getData()[key];});
        try{
            win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',connection:{email:'harry@example.com',perUser:true,ready:true,enforced:true,problems:[]}});
            await flush();await flush();
            const doc=win.document;
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-settings-slot');
            expect(doc.getElementById('writer-reset-account').hidden).toBe(false);
            doc.getElementById('writer-reset-account').click();
            const dialog=doc.querySelector('dialog');
            expect(dialog).not.toBeNull();
            expect(dialog.textContent).toContain('Disconnect Google account?');
            clickDialog(win,'Disconnect');
            await flush();await flush();
            expect(doc.querySelector('dialog')).toBeNull();
            expect(getData().reccieConfirmedWriterIdentity).toBeUndefined();
            expect(doc.querySelector('main').classList.contains('is-writer-setup-gate')).toBe(true);
            expect(doc.getElementById('writer-connection').parentElement.id).toBe('writer-top-slot');
        }finally{dom.window.close();}
    });
    test('live-test sidebar explains missing save-record access and keeps updates unavailable',async()=>{
        const {dom,win}=create({},liveSource,undefined,undefined,true);
        try{
            win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',connection:{email:'jett@example.com',perUser:true,ready:false,enforced:false,problems:['Ask Harry for Editor access to the separate save-record spreadsheet.']}});
            await flush();await flush();expect(win.document.getElementById('writer-connection-status').textContent).toContain('Editor access');
            expect(win.document.getElementById('writer-connection').open).toBe(true);
            expect(win.document.querySelector('.tracker-mark-yes')).toBeNull();expect(win.document.getElementById('writer-activate').hidden).toBe(true);
        }finally{dom.window.close();}
    });
    test('progress shows report month, source timestamp, and working-days percentage',async()=>{
        const {dom,win}=create({},undefined,true,'2026-10-05T12:00:00');
        try{await flush();const doc=win.document;
            expect(doc.getElementById('reccie-time-progress-label').textContent).toBe('2.5 / 5 working days · 50%');
            expect(doc.getElementById('reccie-progress-month').textContent).toBe('September 2026');
            expect(doc.getElementById('reccie-progress-asof').textContent).toMatch(/^Tracker as of /);
            expect(doc.getElementById('reccie-results-asof').textContent).toBe(doc.getElementById('reccie-progress-asof').textContent);
            const trackerMeta = doc.querySelector('.reccies-results-meta > .reccies-tracker-meta');
            expect(trackerMeta.querySelector('#reccie-results-asof')).not.toBeNull();
            expect(trackerMeta.querySelector('#refresh-tracker')).not.toBeNull();
            expect(doc.getElementById('reccie-progress-owner')).toBeNull();
        }finally{dom.window.close();}
    });
    test('verification tooltip waits before appearing and cleans up on Escape, blur and scroll',async()=>{
        const {dom,win}=create();
        try{await flush();jest.useFakeTimers();const doc=win.document,button=doc.getElementById('check-rows'),tooltip=doc.getElementById('verification-scope');
            button.dispatchEvent(new win.MouseEvent('mouseenter'));jest.advanceTimersByTime(349);expect(tooltip.hidden).toBe(true);
            jest.advanceTimersByTime(1);expect(tooltip.hidden).toBe(false);expect(tooltip.parentElement).toBe(doc.body);
            expect(tooltip.textContent).toContain('Checks Prisma for 2026-09');expect(button.getAttribute('aria-describedby')).toBe('verification-scope');expect(button.hasAttribute('title')).toBe(false);
            doc.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape'}));expect(tooltip.hidden).toBe(true);expect(button.hasAttribute('aria-describedby')).toBe(false);
            button.dispatchEvent(new win.Event('focus'));jest.advanceTimersByTime(350);expect(tooltip.hidden).toBe(false);
            button.dispatchEvent(new win.Event('blur'));expect(tooltip.hidden).toBe(true);
            button.dispatchEvent(new win.MouseEvent('mouseenter'));jest.advanceTimersByTime(350);doc.dispatchEvent(new win.Event('scroll'));expect(tooltip.hidden).toBe(true);
            button.dispatchEvent(new win.MouseEvent('mouseenter'));button.dispatchEvent(new win.MouseEvent('mouseleave'));jest.advanceTimersByTime(350);expect(tooltip.hidden).toBe(true);
        }finally{dom.window.close();jest.useRealTimers();}
    });
    test('shows compact assigned-row and time progress, and saves the display toggle',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any'});
        try{
            await flush();
            const doc=win.document,panel=doc.getElementById('reccie-progress'),toggle=doc.getElementById('show-progress-bars');
            expect(panel.hidden).toBe(false);
            expect(doc.getElementById('reccie-tracker-progress-label').textContent).toBe('1 / 2 marked Yes · 50%');
            expect(doc.getElementById('reccie-progress-remaining').textContent).toBe('1 remaining');
            expect(doc.getElementById('reccie-progress-month').closest('.reccie-overview')).not.toBeNull();
            expect(doc.getElementById('reccie-time-progress').max).toBe(5);
            expect(doc.getElementById('reccie-time-progress-label').textContent).toMatch(/\d+(?:\.\d)? \/ 5 working days/);
            doc.getElementById('search').value='D03120200';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            expect(doc.getElementById('reccie-tracker-progress-label').textContent).toBe('1 / 2 marked Yes · 50%');
            expect(doc.getElementById('reccie-progress-remaining').textContent).toBe('1 remaining');
            toggle.click();await flush();
            expect(panel.hidden).toBe(true);expect(getData().reccieProgressBarsEnabled).toBe(false);
            toggle.click();await flush();
            expect(panel.hidden).toBe(false);expect(getData().reccieProgressBarsEnabled).toBe(true);
        }finally{dom.window.close();}
    });
    test('V2 hides filters only, shows their summary and can clear them',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
        try{
            await flush();const doc=win.document,button=doc.getElementById('reccies-filter-toggle');
            win.matchMedia=()=>({matches:true});
            doc.getElementById('search').value='Campaign';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            button.click();expect(doc.getElementById('reccies-filter-body').hidden).toBe(true);
            expect(doc.getElementById('search').closest('[hidden]')).toBeNull();
            expect(button.getAttribute('aria-expanded')).toBe('false');expect(button.textContent).toBe('Show filters');
            expect(doc.getElementById('reccies-filter-summary-text').textContent).toContain('Search: Campaign');
            expect(doc.getElementById('source-details').closest('[hidden]')).toBeNull();
            expect(doc.getElementById('check-rows').closest('[hidden]')).toBeNull();
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(2);
            doc.getElementById('reccies-filter-summary-clear').click();await flush();
            expect(doc.getElementById('search').value).toBe('');expect(getData().recciePreferences.search).toBe('');
            button.click();expect(doc.getElementById('reccies-filter-body').hidden).toBe(false);expect(button.getAttribute('aria-expanded')).toBe('true');
            const fresh=create({},liveSource,true);try{await flush();expect(fresh.win.document.getElementById('reccies-filter-body').hidden).toBe(false);}finally{fresh.dom.window.close();}
        }finally{dom.window.close();}
    });
    test('collapsed summary shortcuts reveal and focus the corresponding filter', async () => {
        const {dom,win}=create({showBy:'campaign',trackerStatus:'outstanding'},liveSource,true);
        try {
            await flush();
            win.matchMedia=()=>({matches:true});
            const doc = win.document;
            const toggle = doc.getElementById('reccies-filter-toggle');
            const person = doc.getElementById('person');
            person.showPicker = jest.fn();
            doc.getElementById('reccies-setup-toggle').click();
            toggle.click();
            doc.querySelector('[data-filter-target="person"]').click();
            expect(toggle.getAttribute('aria-expanded')).toBe('true');
            expect(doc.getElementById('reccies-setup-toggle').getAttribute('aria-expanded')).toBe('true');
            expect(doc.activeElement).toBe(person);
            expect(person.showPicker).toHaveBeenCalledTimes(1);
            expect(person.closest('label').classList.contains('reccies-filter-jump')).toBe(true);
            toggle.click();
            doc.querySelector('[data-filter-target="tracker-status-segments"]').click();
            expect(doc.activeElement).toBe(doc.querySelector('#tracker-status-segments [data-value=outstanding]'));
            expect(doc.getElementById('tracker-status-control').classList.contains('reccies-filter-jump')).toBe(true);
        } finally { dom.window.close(); }
    });
    test('balanced cards group source, filters and results without moving controls in V1',async()=>{
        for (const ui of [true,false]) {
            const {dom,win}=create({},undefined,ui);
            try {
                await flush(); await flush();
                const doc=win.document;
                expect(doc.querySelector('.reccies-source-card #source-segments')).not.toBeNull();
                expect(doc.querySelector('.reccies-settings-card #source-status')).not.toBeNull();
                expect(doc.querySelector('.reccies-filter-identity #search')).not.toBeNull();
                expect(doc.querySelector('#reccies-filter-body .view-controls #tracker-status')).not.toBeNull();
                expect(doc.querySelector('.status-filter-card fieldset.status-filter > legend').textContent).toBe('Other filters');
                expect(doc.getElementById('check-rows').closest('#reccies-filter-body')).toBeNull();
                expect(doc.getElementById('summary').parentElement.className).toBe(ui?'reccies-results-meta':'checkbar');
            } finally { dom.window.close(); }
        }
    });
    test('filter animation handles rapid reversals and finishes in the latest state',async()=>{
        const {dom,win}=create({},undefined,true);
        try {
            await flush();
            const frames=[],timers=[];
            win.requestAnimationFrame=jest.fn(callback=>{frames.push(callback);return frames.length;});
            win.cancelAnimationFrame=jest.fn();
            win.setTimeout=jest.fn((callback,delay)=>{if(delay===280)timers.push(callback);return 1;});
            win.clearTimeout=jest.fn();
            const button=win.document.getElementById('reccies-filter-toggle'),body=win.document.getElementById('reccies-filter-body');
            button.click(); frames[0](); expect(body.style.height).toBe('0px');
            button.click(); frames[1](); timers[0]();
            expect(body.hidden).toBe(false); expect(button.getAttribute('aria-expanded')).toBe('true');
            timers[1](); expect(body.hidden).toBe(false); expect(body.style.height).toBe('');
        } finally { dom.window.close(); }
    });
    test('collapsed filter summary animates into view after the fields close',async()=>{
        const {dom,win}=create({},undefined,true);
        try {
            await flush();
            let frame,finish;
            win.requestAnimationFrame=jest.fn(callback=>{frame=callback;return 1;});
            win.setTimeout=jest.fn((callback,delay)=>{if(delay===280)finish=callback;return 1;});
            const summary=win.document.querySelector('.reccies-filter-summary');
            summary.animate=jest.fn(()=>({cancel:jest.fn()}));
            win.document.getElementById('reccies-filter-toggle').click();
            expect(summary.hidden).toBe(true); frame(); finish();
            expect(summary.hidden).toBe(false);
            expect(summary.animate).toHaveBeenCalledWith(expect.any(Array),expect.objectContaining({duration:200}));
        } finally { dom.window.close(); }
    });
    test('V2 campaign groups matching rows by supplier and keeps the Prisma action',async()=>{
        const {dom,win}=create({trackerStatus:'any',showBy:'campaign'},liveSource,true);
        try{
            await flush();const card=win.document.querySelector('.campaign-card'),meta=card.querySelector('.v2-campaign-metadata');
            expect(meta.textContent).toContain('CP3G9KS · Supplier');
            expect(card.querySelector('.card-bottom a').href).toContain('mos=2026-09-01');
            expect(card.querySelectorAll('.v2-supplier-heading')).toHaveLength(2);
            expect(card.querySelector('.v2-supplier-heading').textContent).toContain('1 D number');
            expect(card.querySelector('.v2-campaign-metadata img')).toBeNull();
            expect(card.querySelectorAll('.v2-placement')).toHaveLength(2);
        }finally{dom.window.close();}
    });
    test('V2 groups supplier name variants and labels missing suppliers',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any',showBy:'campaign'},liveSource,true);
        try {
            getData().reccieTracker.rows[1].supplier=' supplier ';
            getData().reccieTracker.rows.push({...base,sourceRow:5,dNumber:'D03144022',supplier:''});
            await flush(); await flush();
            const card=win.document.querySelector('.campaign-card');
            const groups=[...card.querySelectorAll('.v2-supplier-heading')].map(el=>el.textContent);
            expect(groups).toEqual(['Supplier2 D numbers','Supplier not specified1 D number']);
            expect(card.querySelectorAll('.v2-placement')).toHaveLength(3);
        } finally {dom.window.close();}
    });
    test('V2 omits the unchecked badge while retaining evidence and check timing',async()=>{
        const {dom,win}=create({trackerStatus:'any'},liveSource,true);
        try {
            await flush();
            const card=win.document.querySelector('.reccie-card');
            expect(card.querySelector('.card-top').textContent).not.toContain('Not checked');
            expect(card.querySelector('.v2-evidence').textContent).toContain('Tracker No');
            expect(card.querySelector('.v2-card-timing').textContent).toContain('Checked: Never');
        } finally {dom.window.close();}
    });
    test('V2 crossfades changed result views and respects reduced motion',async()=>{
        const {dom,win}=create({trackerStatus:'any'},undefined,true);
        try{
            await flush();const doc=win.document;
            doc.startViewTransition=jest.fn(update=>{update();return{ready:Promise.reject(Error('Transition skipped')),finished:Promise.resolve(),skipTransition:jest.fn()};});
            doc.querySelector('#show-by-segments [data-value=campaign]').click();expect(doc.startViewTransition).toHaveBeenCalledTimes(1);
            doc.querySelector('#tracker-status-segments [data-value=outstanding]').click();expect(doc.startViewTransition).toHaveBeenCalledTimes(2);
            win.matchMedia=()=>({matches:true});doc.querySelector('#show-by-segments [data-value=dnumber]').click();
            expect(doc.startViewTransition).toHaveBeenCalledTimes(2);expect(doc.querySelector('.card-top strong').textContent).toBe('D03120200');
        }finally{dom.window.close();}
    });
    test('V2 uses a quick fade fallback when View Transitions are unavailable',async()=>{
        const {dom,win}=create({trackerStatus:'any'},undefined,true);
        try{
            await flush();const rows=win.document.getElementById('rows');rows.animate=jest.fn(()=>({cancel:jest.fn()}));
            setGrouping(win,'campaign');expect(rows.animate).toHaveBeenCalledWith(expect.any(Array),expect.objectContaining({duration:160}));
            expect(win.document.querySelector('.campaign-card')).not.toBeNull();
        }finally{dom.window.close();}
    });
    test('manual save requires live preview and confirmation; cards update only after confirmed receipt',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();const original=getData().reccieTracker,updated=structuredClone(original);updated.rows[0].reccied='Yes';updated.revision='saved';let finish;
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='previewTrackerWrite')return {status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}};
                if(request.operation==='commitTrackerWrite')return new Promise(resolve=>{finish=()=>resolve({status:'success',tracker:updated,write:{requestId:writeId,state:'complete',results:[{dNumber:'D03120200',state:'updated',confirmed:true}]}});});
                return {status:'success',tracker:original};
            });
            win.document.querySelector('.tracker-mark-yes').click();await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('1 D number will be marked Yes');
            expect(win.document.getElementById('tracker-write-title').textContent).toBe('Update Tracker Status');
            const save=[...win.document.querySelectorAll('dialog button')].find(button=>button.textContent==='Confirm update');expect(save.disabled).toBe(true);
            const check=win.document.querySelector('dialog input');check.checked=true;check.dispatchEvent(new win.Event('change'));save.click();await flush();
            expect(win.document.querySelector('.status-lines').textContent).toContain('Tracker Reccied: No');
            expect(win.document.querySelector('dialog .reccie-status-dot')).not.toBeNull();
            expect(win.document.querySelector('dialog').textContent).toContain('Saving to the tracker');
            expect([...win.document.querySelectorAll('dialog button')].find(button=>button.textContent==='Check save result').hidden).toBe(true);
            finish();await flush();expect(win.document.getElementById('summary').textContent).toContain('0 D numbers shown');
            expect([...win.document.querySelectorAll('dialog button')].find(button=>button.textContent==='Check save result').hidden).toBe(true);
            expect(win.document.querySelector('dialog [aria-label="Close dialog"]')).not.toBeNull();
            expect(win.document.querySelector('dialog').textContent).toContain('1 saved Yes');
            clickDialog(win,'Close');expect(win.document.querySelector('dialog')).toBeNull();
            expect(win.chrome.runtime.sendMessage.mock.calls.some(([r])=>r.operation==='refresh')).toBe(false);
        }finally{dom.window.close();}
    });
    test('campaign preview includes only matching unreconciled D numbers and cancel never commits',async()=>{
        const {dom,win,getData}=create({showBy:'campaign'},liveSource);
        try{
            await flush();getData().reccieTracker.rows[2].ops='Harry';win.document.getElementById('search').dispatchEvent(new win.Event('input'));
            win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'},{dNumber:'D03144020',state:'eligible',before:'No'}]}});
            const button=win.document.querySelector('.tracker-mark-yes');expect(button.textContent).toContain('2 matching D numbers');button.click();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith({action:'reccies',operation:'previewTrackerWrite',mode:'main',month:'2026-09',revision:'test',rowIds:[2,4]});
            clickDialog(win,'Cancel');expect(win.chrome.runtime.sendMessage.mock.calls.some(([r])=>r.operation==='commitTrackerWrite')).toBe(false);
        }finally{dom.window.close();}
    });
    test('unconfirmed save offers receipt recovery without automatically repeating the write',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='previewTrackerWrite')return {status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}};
                if(request.operation==='commitTrackerWrite')throw Error('Connection lost');
                return {status:'success',write:{requestId:writeId,state:'pending',results:[]}};
            });
            win.document.querySelector('.tracker-mark-yes').click();await flush();const check=win.document.querySelector('dialog input');check.checked=true;check.dispatchEvent(new win.Event('change'));clickDialog(win,'Confirm update');await flush();
            const recoverBtn=win.document.getElementById('last-tracker-save');
            expect(recoverBtn.closest('#debug')).not.toBeNull();
            expect(recoverBtn.hidden).toBe(false);
            expect(win.document.querySelector('dialog').textContent).toContain('Save is still in progress');expect(win.chrome.runtime.sendMessage.mock.calls.filter(([r])=>r.operation==='trackerWriteStatus')).toHaveLength(1);clickDialog(win,'Check save result');await flush();
            expect(win.chrome.runtime.sendMessage.mock.calls.filter(([r])=>r.operation==='commitTrackerWrite')).toHaveLength(1);
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'trackerWriteStatus',requestId:writeId}));
            win.chrome.runtime.sendMessage.mockResolvedValueOnce({status:'success',write:{requestId:writeId,state:'complete',results:[{dNumber:'D03120200',state:'updated',confirmed:true}]}});
            clickDialog(win,'Check save result');await flush();
            expect(recoverBtn.hidden).toBe(true);
        }finally{dom.window.close();}
    });
    test.each(['transport rejection','coded background response'])('an uncertain save (%s) checks its receipt once without resending',async failureMode=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='previewTrackerWrite')return {status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}};
                if(request.operation==='commitTrackerWrite'){
                    if(failureMode==='coded background response')return {status:'error',code:'TRANSPORT_UNCERTAIN',message:'Arbitrary service wording'};
                    throw Error('Arbitrary transport wording');
                }
                return {status:'success',write:{requestId:writeId,state:'complete',results:[{dNumber:'D03120200',state:'updated',confirmed:true}]}};
            });
            win.document.querySelector('.tracker-mark-yes').click();await flush();const check=win.document.querySelector('dialog input');check.checked=true;check.dispatchEvent(new win.Event('change'));clickDialog(win,'Confirm update');await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('1 saved Yes');
            expect(win.chrome.runtime.sendMessage.mock.calls.filter(([r])=>r.operation==='commitTrackerWrite')).toHaveLength(1);
            expect(win.chrome.runtime.sendMessage.mock.calls.filter(([r])=>r.operation==='trackerWriteStatus')).toHaveLength(1);
        }finally{dom.window.close();}
    });
    test('the red close action dismisses a tracker preview',async()=>{
        const {dom,win}=create({},liveSource);
        try{await flush();win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}});
            win.document.querySelector('.tracker-mark-yes').click();await flush();win.document.querySelector('dialog [aria-label="Close dialog"]').click();
            expect(win.document.querySelector('dialog')).toBeNull();expect(win.document.getElementById('check-rows').disabled).toBe(false);
        }finally{dom.window.close();}
    });
    test('verification adopts the latest local report revision before checking',async()=>{
        const {dom,win,getData}=create();
        try{await flush();getData().reccieTracker={...getData().reccieTracker,revision:'updated-by-save'};
            win.document.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({operation:'check',revision:'updated-by-save'}));
        }finally{dom.window.close();}
    });
    test('verification refreshes Google data before checking and updates assigned progress',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{await flush();const doc=win.document;
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='refresh')getData().reccieTracker={...getData().reccieTracker,revision:'fresh',rows:getData().reccieTracker.rows.map(row=>({...row,reccied:'Yes'}))};
                return {status:'success',tracker:getData().reccieTracker};
            });
            doc.getElementById('check-rows').click();await flush();await flush();
            expect(doc.getElementById('reccie-tracker-progress-label').textContent).toContain('2 / 2 marked Yes');
        }finally{dom.window.close();}
    });
    test('verification skips Google Sheet refresh when the cached report was synced recently and refreshes after 15s',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();
            getData().reccieTracker.importedAt=new Date().toISOString();
            win.document.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage.mock.calls.some(([r])=>r.operation==='refresh')).toBe(false);
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({operation:'check',rowIds:[2]}));
            win.chrome.runtime.sendMessage.mockClear();
            getData().reccieTracker.importedAt=new Date(Date.now()-20000).toISOString();
            win.document.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({operation:'refresh',url:liveSource.url,month:'2026-09',preserveChecks:true}));
        }finally{dom.window.close();}
    });
    test('status options and chips display helpful tooltips on hover and clean up on Escape',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();jest.useFakeTimers();const doc=win.document,tip=doc.getElementById('status-option-tooltip');
            const trackerNoBtn=[...doc.querySelectorAll('#tracker-status-segments button')].find(b=>b.textContent==='No');
            expect(trackerNoBtn).toBeTruthy();
            trackerNoBtn.dispatchEvent(new win.MouseEvent('mouseenter'));
            jest.advanceTimersByTime(300);
            expect(tip.hidden).toBe(false);
            expect(tip.textContent).toContain('Rows not marked Yes in the Google Sheet');
            expect(trackerNoBtn.getAttribute('aria-describedby')).toBe('status-option-tooltip');
            doc.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape'}));
            expect(tip.hidden).toBe(true);
            expect(trackerNoBtn.hasAttribute('aria-describedby')).toBe(false);

            const mismatchLabel=doc.querySelector('label input[data-status="mismatch"]').closest('label');
            mismatchLabel.dispatchEvent(new win.MouseEvent('mouseenter'));
            jest.advanceTimersByTime(300);
            expect(tip.hidden).toBe(false);
            expect(tip.textContent).toContain('Marked Yes in the Google Sheet');
            mismatchLabel.dispatchEvent(new win.MouseEvent('mouseleave'));
            expect(tip.hidden).toBe(true);
        }finally{dom.window.close();jest.useRealTimers();}
    });
    test('report-loaded-badge displays relative sync timestamp',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();
            const badge=win.document.getElementById('report-loaded-badge');
            expect(badge.hidden).toBe(false);
            expect(badge.textContent).toContain('Report loaded');
            expect(badge.textContent).toContain('Synced');
        }finally{dom.window.close();}
    });
    test('tracker-mode-badge is interactive and toggles Automatic Updates on click',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();const doc=win.document,badge=doc.getElementById('tracker-mode-badge');
            expect(badge.tagName).toBe('BUTTON');
            expect(badge.textContent).toBe('Manual Mode');
            expect(doc.querySelector('.rule')).toBeNull();
            expect(doc.getElementById('sheet-hint').hidden).toBe(true);
            badge.click();await flush();await flush();
            expect(badge.textContent).toBe('Automatic Updates');
            expect(badge.classList.contains('is-automatic')).toBe(true);
            expect(doc.getElementById('auto-mark-tracker').checked).toBe(true);
            badge.click();await flush();await flush();
            expect(badge.textContent).toBe('Manual Mode');
            expect(doc.getElementById('auto-mark-tracker').checked).toBe(false);
        }finally{dom.window.close();}
    });
    test('badge can switch off automatic marking even when the current report is read-only',async()=>{
        const {dom,win,getData}=create();
        getData().reccieAutomation={autoMark:true,afterFinancial:true};
        try{
            await flush();await flush();
            const badge=win.document.getElementById('tracker-mode-badge');
            expect(badge.textContent).toBe('Read only');
            badge.click();await flush();await flush();
            expect(getData().reccieAutomation).toMatchObject({autoMark:false,afterFinancial:true});
            expect(win.document.getElementById('auto-mark-tracker').checked).toBe(false);
            badge.click();await flush();expect(getData().reccieAutomation.autoMark).toBe(false);
        }finally{dom.window.close();}
    });
    test('cover and reassignment are separate opt-ins',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();
            for(const [id,key] of [['auto-cover','autoCover'],['auto-cover-assign','assignCover']]){
                const option=win.document.getElementById(id);
                expect(option.checked).toBe(false);
                option.click();await flush();
                expect(getData().reccieAutomation[key]).toBe(true);
            }
        }finally{dom.window.close();}
    });
    test('cover requires a new preview showing the change of Ops Assigned',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();
            win.chrome.runtime.sendMessage.mockImplementation(async request=>({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No',...(request.assignToMe?{opsBefore:'Harry',opsAfter:'Jett'}:{})}]}}));
            win.document.querySelector('.tracker-mark-yes').click();await flush();
            const option=win.document.querySelector('[aria-label="Assign to me"]');
            expect(option.checked).toBe(false);option.click();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'previewTrackerWrite',assignToMe:true}));
            expect(win.document.querySelector('dialog').textContent).toContain('Ops Assigned: Harry → Jett');
            expect(win.document.querySelector('dialog input').checked).toBe(false);
        }finally{dom.window.close();}
    });
    test('Mark Yes checks live comments and offers explicit removal with a new preview',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();win.chrome.runtime.sendMessage.mockImplementation(async request=>({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No',...(request.clearComments?{commentsBefore:'Added directly in the sheet',commentsAfter:'',after:'Yes'}:{hasComment:true,commentPreview:'Added directly in the sheet'})}]}}));
            win.document.querySelector('.tracker-mark-yes').click();await flush();
            const option=win.document.querySelector('[aria-label="Remove existing comments when marking Yes"]');expect(option.closest('label').hidden).toBe(false);expect(option.checked).toBe(false);
            expect(win.document.querySelector('dialog').textContent).toContain('Added directly in the sheet');
            option.checked=true;option.dispatchEvent(new win.Event('change'));await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'previewTrackerWrite',clearComments:true}));
            expect(win.document.querySelector('dialog').textContent).toContain('comment to remove');
        }finally{dom.window.close();}
    });
    test('restores saved search when the sidebar document opens again',async()=>{
        const {dom,win}=create({search:'D03120200'});
        try{await flush();expect(win.document.getElementById('search').value).toBe('D03120200');expect(win.document.querySelectorAll('.reccie-card')).toHaveLength(1);}
        finally{dom.window.close();}
    });
    test('busy preview offers a fresh read without submitting a save',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();win.chrome.runtime.sendMessage.mockResolvedValueOnce({status:'error',code:'BUSY_TRY_AGAIN',message:'Another tracker save is running.'});
            win.document.querySelector('.tracker-mark-yes').click();await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('Use Refresh preview to retry');
            win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}});
            clickDialog(win,'Refresh preview');await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('1 D number will be marked Yes');
            expect(win.chrome.runtime.sendMessage.mock.calls.some(([r])=>r.operation==='commitTrackerWrite')).toBe(false);
        }finally{dom.window.close();}
    });
    test('pending save checks automatically, completes, and never repeats the commit',async()=>{
        const {dom,win}=create({},liveSource);
        try{
            await flush();let scheduled;
            const timeout=win.setTimeout.bind(win);
            win.setTimeout=(callback,delay)=>delay===5000?(scheduled=callback,1):timeout(callback,delay);
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                if(request.operation==='previewTrackerWrite')return {status:'success',write:{requestId:writeId,expiresInSeconds:600,results:[{dNumber:'D03120200',state:'eligible',before:'No'}]}};
                if(request.operation==='commitTrackerWrite')return {status:'success',write:{requestId:writeId,state:'pending',results:[]}};
                return {status:'success',write:{requestId:writeId,state:'complete',results:[{dNumber:'D03120200',state:'updated',after:'Yes',confirmed:true}]}};
            });
            win.document.querySelector('.tracker-mark-yes').click();await flush();
            expect(win.document.querySelector('dialog label').textContent).toContain('this placement');
            const confirm=win.document.querySelector('dialog input');confirm.checked=true;confirm.dispatchEvent(new win.Event('change'));
            clickDialog(win,'Confirm update');await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('Checking automatically');
            await scheduled();await flush();
            expect(win.document.querySelector('dialog').textContent).toContain('1 saved Yes');
            expect(win.chrome.runtime.sendMessage.mock.calls.filter(([r])=>r.operation==='commitTrackerWrite')).toHaveLength(1);
        }finally{dom.window.close();}
    });
    test('checks only rows matching current filters without sweeping remaining assigned rows',async()=>{
        const {dom,win}=create();
        try{
            await flush();const doc=win.document;
            doc.getElementById('search').value='D03120200';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            doc.getElementById('check-rows').click();await flush();
            const calls=win.chrome.runtime.sendMessage.mock.calls.map(([r])=>r).filter(r=>r.operation==='check');
            expect(calls.map(r=>r.rowIds)).toEqual([[2]]);
        }finally{dom.window.close();}
    });
    test('report reading animates and scrolls its status into view, then clears activity',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();let finish;win.Element.prototype.scrollIntoView=jest.fn();
            win.chrome.runtime.sendMessage.mockImplementation(()=>new Promise(resolve=>{finish=()=>resolve({status:'success',tracker:getData().reccieTracker});}));
            win.document.getElementById('sheet-url').value=liveSource.url;
            win.document.getElementById('refresh-sheet').click();await flush();
            const status=win.document.getElementById('message');
            expect(status.textContent).toContain('Reading report');expect(status.querySelector('.reccie-status-dot')).not.toBeNull();
            expect(status.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({block:'center'}));
            finish();await flush();expect(status.querySelector('.reccie-status-dot')).toBeNull();
            expect(status.textContent).toBe('');
            const badge=win.document.getElementById('report-loaded-badge');expect(badge.hidden).toBe(false);expect(badge.closest('summary').id).toBe('source-summary');expect(badge.textContent).toContain('Report loaded');
        }finally{dom.window.close();}
    });
    test('automatic settings default off, request Google access on opt-in and persist independently',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try{
            await flush();const toggle=win.document.getElementById('auto-mark-tracker');expect(toggle.checked).toBe(false);
            const badge=win.document.querySelector('header .readonly');
            expect(badge.textContent).toBe('Manual Mode');
            expect(badge.classList.contains('is-automatic')).toBe(false);
            toggle.checked=true;toggle.dispatchEvent(new win.Event('change'));await flush();expect(getData().reccieAutomation.autoMark).toBe(true);expect(win.chrome.permissions.request).toHaveBeenCalled();
            expect(badge.textContent).toBe('Automatic Updates');
            expect(badge.classList.contains('is-automatic')).toBe(true);
            const delayed=win.document.getElementById('verify-after-financial');expect(delayed.checked).toBe(false);delayed.checked=true;delayed.dispatchEvent(new win.Event('change'));await flush();expect(getData().reccieAutomation).toEqual({autoMark:true,afterFinancial:true});
            toggle.checked=false;toggle.dispatchEvent(new win.Event('change'));await flush();expect(getData().reccieAutomation).toEqual({autoMark:false,afterFinancial:true});
            expect(badge.textContent).toBe('Manual Mode');
            expect(badge.classList.contains('is-automatic')).toBe(false);
        }finally{dom.window.close();}
    });
    test('CSV snapshots offer no tracker write action',async()=>{
        const {dom,win}=create();try{await flush();expect(win.document.querySelector('.tracker-mark-yes')).toBeNull();expect(win.document.querySelector('header .readonly').textContent).toBe('Read only');}finally{dom.window.close();}
    });
    test('runs the private identity test through the worker only after site permission',async()=>{
        const {dom,win}=create();
        try {
            await flush();
            win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',connection:{readOnly:true,email:'test@example.com',transport:'extension-service-worker'}});
            win.document.getElementById('test-google-connection').click(); await flush();
            expect(win.chrome.permissions.request).toHaveBeenCalledWith({origins:['https://script.google.com/*','https://script.googleusercontent.com/*']});
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith({action:'reccies',operation:'testGoogleConnection'});
            expect(win.document.getElementById('google-connection-result').textContent).toContain('extension-service-worker');
            win.chrome.permissions.request.mockResolvedValue(false);
            win.chrome.runtime.sendMessage.mockClear();
            win.document.getElementById('test-google-connection').click(); await flush();
            expect(win.chrome.runtime.sendMessage).not.toHaveBeenCalled();
            expect(win.document.getElementById('google-connection-result').textContent).toContain('not granted');
        } finally { dom.window.close(); }
    });
    test.each([undefined,true])('switches modes without network discovery and keeps assignment preferences separate (V2 %s)',async uiEnabled=>{
        const {dom,win,getData}=create({},undefined,uiEnabled);
        try {
            await flush(); const doc=win.document, main=getData().reccieTracker;
            const auto={...initial(),revision:'automatic',month:core.currentMonth(),source:{type:'automatic',eligibleCampaigns:2,attemptedCampaigns:2,successfulCampaigns:1,issues:[{campaignId:'CPFAIL',message:'Access denied <img src=x>'}]},rows:[{...base,ops:'',buyer:'',group:'',reccied:'',month:core.currentMonth()}],checks:{2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'}}};
            win.chrome.runtime.sendMessage.mockImplementation(async request=>({status:'success',tracker:request.mode==='automatic'?auto:request.mode==='early'?null:main}));
            doc.querySelector('#source-segments [data-value=automatic]').click(); await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith({action:'reccies',operation:'load',mode:'automatic',month:core.currentMonth()});
            expect(doc.getElementById('source-details').hidden).toBe(true);
            expect(doc.getElementById('report-loaded-badge').hidden).toBe(true);
            expect(doc.getElementById('sheet-connection').hidden).toBe(true);
            expect(doc.getElementById('source-summary').firstElementChild.textContent).toBe('Reccie tracking settings');
            expect(doc.getElementById('forget-report').closest('details').id).toBe('debug');
            expect(doc.getElementById('assignment-fields').hidden).toBe(true);
            expect(doc.getElementById('tracker-status').hidden).toBe(true);
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
            expect(doc.getElementById('summary').textContent).toBe('1 D number shown');
            expect(doc.getElementById('coverage-issues').textContent).toContain('CPFAIL: Access denied <img src=x>');
            expect(doc.getElementById('coverage-issues').querySelector('img')).toBeNull();
            expect(doc.getElementById('report-month').disabled).toBe(true);
            doc.querySelector('[data-status=ready]').click(); await flush();
            expect(getData()[`${core.trackerKey('automatic',core.currentMonth())}:preferences`].statuses).toEqual(['ready']);
            doc.querySelector('#source-segments [data-value=main]').click(); await flush();
            expect(doc.getElementById('person').value).toBe('Harry');
            expect(doc.getElementById('tracker-status').value).toBe('outstanding');
            expect(doc.getElementById('report-month').disabled).toBe(false);
            expect(getData().reccieTracker).toEqual(main);
            doc.querySelector('#source-segments [data-value=early]').click(); await flush();
            expect(doc.getElementById('sheet-hint').textContent).toContain('Early Reccie report');
            expect(doc.getElementById('discover-campaigns').textContent).toContain('fallback');
        } finally {dom.window.close();}
    });
    test('V2 keeps live controls, compact evidence and clears only Prisma filters when the x fits',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any',statuses:['ready']},liveSource,true);
        try{
            await flush();const doc=win.document;
            expect(doc.documentElement.dataset.recciesUi).toBe('v2');
            expect(doc.querySelector('.reccies-sheet-input #sheet-url')).not.toBeNull();
            expect(doc.querySelector('.reccies-sheet-input #refresh-sheet').textContent).toBe('Read');
            expect(doc.getElementById('csv-file')).not.toBeNull();
            const chips=doc.querySelector('.status-chips');
            Object.defineProperty(chips,'clientWidth',{configurable:true,value:700});
            chips.querySelectorAll('label').forEach(label=>{label.getBoundingClientRect=()=>({width:100});});
            win.reccieUi.updateFilters();expect(doc.getElementById('clear-prisma-filters').hidden).toBe(false);
            Object.defineProperty(chips,'clientWidth',{configurable:true,value:250});
            win.reccieUi.updateFilters();expect(doc.getElementById('clear-prisma-filters').hidden).toBe(true);
            Object.defineProperty(chips,'clientWidth',{configurable:true,value:700});
            doc.getElementById('search').value='Campaign';win.reccieUi.updateFilters();
            doc.getElementById('clear-prisma-filters').click();await flush();
            expect(doc.getElementById('search').value).toBe('Campaign');
            expect(doc.getElementById('tracker-status').value).toBe('any');
            expect(getData().recciePreferences.statuses).toEqual([]);
            expect(doc.querySelector('.v2-evidence').textContent).toContain('Tracker No');
            expect(doc.querySelector('.reccies-segment-indicator')).not.toBeNull();
        }finally{dom.window.close();}
    });
    test('V2 off restores the original read control and does not alter saved filters',async()=>{
        const {dom,win,getData}=create({trackerStatus:'outstanding'},undefined,false);
        try{
            await flush();expect(win.document.documentElement.dataset.recciesUi).toBe('v1');
            expect(win.document.querySelector('.reccies-sheet-input')).toBeNull();
            expect(win.document.getElementById('refresh-sheet').textContent).toBe('Read Google Sheet');
            expect(win.document.querySelector('.v2-evidence')).toBeNull();
            expect(getData().recciePreferences.trackerStatus).toBe('outstanding');
        }finally{dom.window.close();}
    });
    test('uses Settings pill styles for side-by-side filters, persists clicks and supports arrow keys',async()=>{
        const {dom,win,getData}=create();
        try {
            await flush(); const doc=win.document;
            expect(doc.querySelector('.view-controls #show-by-segments')).not.toBeNull();
            expect(doc.querySelector('.view-controls #tracker-status-segments')).not.toBeNull();
            expect(doc.getElementById('show-by').hidden).toBe(true);
            expect(doc.getElementById('tracker-status').hidden).toBe(true);
            expect(doc.querySelector('link[href="segmented-control.css"]')).not.toBeNull();
            const settings=fs.readFileSync(path.resolve(__dirname,'../settings.html'),'utf8');
            expect(settings).toContain('href="segmented-control.css"');
            const campaign=doc.querySelector('#show-by-segments [data-value=campaign]');
            campaign.click(); await flush();
            expect(campaign.getAttribute('aria-pressed')).toBe('true');
            expect(campaign.tabIndex).toBe(0);
            expect(getData().recciePreferences.showBy).toBe('campaign');
            expect(doc.querySelectorAll('.campaign-card')).toHaveLength(1);
            const reconciled=doc.querySelector('#tracker-status-segments [data-value=reconciled]');
            reconciled.click(); await flush();
            expect(getData().recciePreferences.trackerStatus).toBe('reconciled');
            expect(doc.querySelector('.campaign-d-numbers').textContent).toBe('D03144023');
            reconciled.dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})); await flush();
            const any=doc.querySelector('#tracker-status-segments [data-value=any]');
            expect(doc.activeElement).toBe(any);
            expect(any.getAttribute('aria-pressed')).toBe('true');
            expect(reconciled.tabIndex).toBe(-1);
            expect(getData().recciePreferences.trackerStatus).toBe('any');
        } finally {dom.window.close();}
    });
    test('new users start with all statuses and D number grouping',async()=>{
        const {dom,win}=create({statuses:undefined});
        try {
            await flush();expect(win.document.getElementById('forget-report').closest('details').id).toBe('debug');
            expect(win.document.getElementById('sheet-connection').hidden).toBe(false);
            expect(win.document.getElementById('source-summary').firstElementChild.textContent).toBe('Reccie tracking settings');
            expect(win.document.getElementById('forget-report').textContent).toBe('Clear saved report data');
            expect(win.document.getElementById('debug').open).toBe(false);
            expect(win.document.querySelectorAll('[data-status]:checked')).toHaveLength(0);
            expect(win.document.getElementById('show-by').value).toBe('dnumber');
            expect(win.document.querySelectorAll('.reccie-card')).toHaveLength(2);
        } finally {dom.window.close();}
    });
    test.each(['campaigns','outstanding','mismatch'])('migrates legacy %s preferences into independent controls',async view=>{
        const {dom,win,getData}=create({view,showBy:undefined,trackerStatus:undefined,statuses:undefined});
        try {
            await flush();const statuses=['mismatch','ready','review'].includes(view)?[view]:[];
            const trackerStatus=['outstanding','reconciled'].includes(view)?view:'any';
            expect(win.document.getElementById('tracker-status').value).toBe(trackerStatus);
            expect(win.document.getElementById('show-by').value).toBe(view==='campaigns'?'campaign':'dnumber');
            expect([...win.document.querySelectorAll('[data-status]:checked')].map(input=>input.dataset.status)).toEqual(statuses);
            expect(getData().recciePreferences).toEqual({person:'Harry',assignment:'ops',showBy:view==='campaigns'?'campaign':'dnumber',trackerStatus,statuses,noteFilter:'',search:''});
        } finally {dom.window.close();}
    });
    test('combines tracker AND Prisma status, keeps Prisma chips OR and explains campaign attention issues',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any',statuses:[]});
        try {
            await flush();const doc=win.document,data=getData();
            data.reccieTracker.rows=Array.from({length:5},(_,index)=>({...base,sourceRow:index+2,dNumber:`D${index}`,reccied:index?'Yes':'No',campaignId:index<2?'CPONE':index===2?'CPTWO':'',campaignName:index<2?'First':index===2?'Second':''}));
            data.reccieTracker.rows[4].issue='Missing campaign ID';
            data.reccieTracker.checks={2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'},3:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'},4:{state:'outstanding',reconciled:'1',buyStatus:'PENDING'},5:{state:'error',message:'Access denied <img src=x onerror=alert(1)>'}};
            setGrouping(win,'campaign');
            expect(doc.querySelectorAll('.campaign-card')).toHaveLength(3);
            expect(doc.getElementById('summary').textContent).toBe('5 D numbers shown');
            expect(doc.querySelector('.badge.mismatch').textContent).toBe('Prisma mismatch');
            expect(doc.querySelector('.mismatch-warning').textContent).toContain('D2 · Buy status: Pending');
            const tracker=value=>{doc.getElementById('tracker-status').value=value;doc.getElementById('tracker-status').dispatchEvent(new win.Event('change'));};
            tracker('outstanding');doc.querySelector('[data-status="ready"]').click();
            expect(doc.querySelector('.campaign-d-numbers').textContent).toBe('D0');
            tracker('reconciled');expect(doc.querySelector('.campaign-d-numbers').textContent).toBe('D1');
            doc.querySelector('[data-status="review"]').click();
            expect(doc.querySelectorAll('.campaign-card')).toHaveLength(2);
            const attention=doc.querySelector('.campaign-attention');
            expect(attention.textContent).toContain('D3 · Access denied <img');expect(attention.textContent).toContain('D4 · Missing campaign ID');
            expect(attention.querySelector('img')).toBeNull();
            doc.getElementById('search').value='D3';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            expect(doc.querySelector('.campaign-d-numbers').textContent).toBe('D3');
            doc.getElementById('clear-filters').click();
            expect(doc.getElementById('tracker-status').value).toBe('any');expect(doc.querySelectorAll('[data-status]:checked')).toHaveLength(0);
            expect(doc.getElementById('show-by').value).toBe('campaign');expect(doc.getElementById('search').value).toBe('');
            expect(doc.querySelectorAll('.campaign-card')).toHaveLength(3);expect(doc.getElementById('clear-filters').hidden).toBe(true);
            setStatuses(win,'mismatch');doc.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'reccies',operation:'check',revision:'test',rowIds:[4],method:'workers-8'});
            expect(doc.getElementById('message').textContent).toContain('1 campaign · 1 D number checked');
        } finally {dom.window.close();}
    });
    test('migrates old mixed OR filters with an explanation and treats opposite tracker filters as Any',async()=>{
        for(const statuses of [['outstanding','ready'],['outstanding','reconciled','review']]) {
            const {dom,win}=create({trackerStatus:undefined,statuses});
            try {
                await flush();const both=statuses.includes('reconciled');
                expect(win.document.getElementById('tracker-status').value).toBe(both?'any':'outstanding');
                expect(win.document.querySelector('[data-status="ready"]').checked).toBe(!both);
                expect(win.document.querySelector('[data-status="review"]').checked).toBe(false);
                if(!both) expect(win.document.getElementById('message').textContent).toContain('both the tracker status');
            } finally {dom.window.close();}
        }
    });
    test('shows only confirmed sheet-Yes mismatches, explains both conditions and removes resolved rows',async()=>{
        const {dom,win,getData}=create();
        try {
            await flush();const doc=win.document,data=getData();
            data.reccieTracker.rows=Array.from({length:11},(_,index)=>({...base,sourceRow:index+2,dNumber:`D${index}`,reccied:'Yes'}));
            data.reccieTracker.rows[1].reccied='yes';data.reccieTracker.rows[2].reccied='YES';
            data.reccieTracker.rows[4].reccied='No';data.reccieTracker.rows[8].issue='Duplicate D number in report';data.reccieTracker.rows[9].ops='Other';
            data.reccieTracker.checks={
                2:{state:'outstanding',reconciled:'0',buyStatus:'SUCCESSFUL'},
                3:{state:'outstanding',reconciled:'1',buyStatus:'PENDING'},
                4:{state:'outstanding',reconciled:'0',buyStatus:'FAILED'},
                5:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'},
                6:{state:'outstanding',reconciled:'0',buyStatus:'FAILED'},
                8:{state:'error'},9:{state:'review'},
                10:{state:'outstanding',reconciled:'0',buyStatus:'FAILED'},
                11:{state:'outstanding',reconciled:'0',buyStatus:'FAILED'},
                12:{state:'outstanding',reconciled:'1',buyStatus:'SUCCESSFUL'}
            };
            setStatuses(win,'mismatch');
            expect([...doc.querySelectorAll('.card-top strong')].map(node=>node.textContent)).toEqual(['D0','D1','D2']);
            expect([...doc.querySelectorAll('.badge.mismatch')].map(node=>node.textContent)).toEqual(['Prisma mismatch','Prisma mismatch','Prisma mismatch']);
            expect(win.chrome.storage.local.set).toHaveBeenCalledWith({recciePreferences:{person:'Harry',assignment:'ops',showBy:'dnumber',trackerStatus:'any',statuses:['mismatch'],noteFilter:'',search:''}});
            doc.getElementById('search').value='D1';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
            doc.getElementById('search').value='';doc.getElementById('search').dispatchEvent(new win.Event('input'));
            doc.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'reccies',operation:'check',revision:'test',rowIds:[2,3,4],method:'workers-8'});
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(0);
            expect(doc.getElementById('rows').textContent).toContain('Unchecked, failed and review items are not included');
            expect(data.reccieTracker.rows[0].reccied).toBe('Yes');
        } finally { dom.window.close(); }
    });
    test('restores the mismatch filter and explains how to check tracker-Yes rows first',async()=>{
        const {dom,win}=create({statuses:['mismatch']});
        try {
            await flush();expect(win.document.querySelector('[data-status="mismatch"]').checked).toBe(true);
            expect(win.document.querySelectorAll('.reccie-card')).toHaveLength(0);
            expect(win.document.getElementById('rows').textContent).toContain('Select Reconciled and verify');
        } finally { dom.window.close(); }
    });
    test('keeps Debug collapsed at the bottom with timings, download and a 1–20 slider',()=>{
        const dom=new JSDOM(html);
        try {
            const doc=dom.window.document,debug=doc.getElementById('debug'),slider=doc.getElementById('debug-workers');
            expect(doc.querySelector('main').lastElementChild).toBe(debug);
            expect(debug.open).toBe(false);
            expect(debug.querySelector('summary').textContent).toBe('Debug');
            expect(slider.type).toBe('range');expect(slider.min).toBe('1');expect(slider.max).toBe('20');expect(slider.step).toBe('1');expect(slider.value).toBe('8');
            expect(debug.contains(doc.getElementById('timing-details'))).toBe(true);
            expect(debug.contains(doc.getElementById('download-timings'))).toBe(true);
            expect(doc.querySelector('[data-verification-method]')).toBeNull();
        } finally { dom.window.close(); }
    });
    test('debug worker selection does not change the normal eight-worker default',async()=>{
        const {dom,win}=create();
        try {
            await flush();const doc=win.document;
            doc.getElementById('debug-workers').value='1';doc.getElementById('debug-run').click();await flush();await flush();
            doc.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage.mock.calls.map(([request])=>request.method)).toEqual(['workers-1','workers-8']);
        } finally { dom.window.close(); }
    });
    test('verification animations have a static reduced-motion alternative',()=>{
        const dom=new JSDOM(html);
        try {
            const style=dom.window.document.createElement('style');
            style.textContent=fs.readFileSync(path.resolve(__dirname,'../reccies.css'),'utf8');
            dom.window.document.head.append(style);
            const tail=dom.window.document.createElement('span');tail.className='reccie-status-tail';tail.textContent='once...';
            dom.window.document.body.append(tail);
            expect(dom.window.getComputedStyle(tail).whiteSpace).toBe('nowrap');
            expect(dom.window.getComputedStyle(tail).display).toBe('inline-block');
            const rules=[...style.sheet.cssRules];
            const animations=rules.filter(rule=>rule.name?.startsWith('reccie-status-')).map(rule=>rule.name);
            expect(animations).toEqual(expect.arrayContaining(['reccie-status-pulse','reccie-status-dot-two','reccie-status-dot-three']));
            const reduced=rules.find(rule=>rule.media?.mediaText.replace(/\s/g,'')==='(prefers-reduced-motion:reduce)');
            const overrides=[...reduced.cssRules];
            const dot=dom.window.document.createElement('span');dot.className='reccie-status-dot';
            const dots=dom.window.document.createElement('span');dots.className='reccie-status-dots';
            dots.innerHTML='<span>.</span><span>.</span><span>.</span>';
            for(const animated of [dot,...dots.querySelectorAll('span:nth-child(2),span:nth-child(3)')]) {
                expect(overrides.some(rule=>animated.matches(rule.selectorText) && rule.style.animation==='none' && rule.style.opacity==='1')).toBe(true);
            }
        } finally { dom.window.close(); }
    });
    test('does not label an older background worker as a successful four-worker comparison',async()=>{
        const {dom,win,getData}=create();
        try {
            await flush();
            win.chrome.runtime.sendMessage.mockImplementation(async()=>{
                getData().reccieTracker.lastCheckTiming={concurrency:3,campaignsDetail:[]};
                return {status:'success',tracker:getData().reccieTracker};
            });
            win.document.getElementById('debug-workers').value='4';win.document.getElementById('debug-run').click();await flush();await flush();
            expect(JSON.parse(win.document.getElementById('timing-report').textContent)).toMatchObject({methodConfirmed:false,outcome:'interrupted'});
            expect(win.document.getElementById('message').textContent).toContain('Reload Ops Toolshed');
            expect(win.document.getElementById('message').classList.contains('is-verifying')).toBe(false);
            expect(win.document.querySelector('.reccie-status-dot')).toBeNull();
            expect(win.document.getElementById('rows').getAttribute('aria-busy')).toBe('false');
        } finally { dom.window.close(); }
    });
    test.each([1,8,20])('debug slider uses %i workers, records the selection and prevents overlapping runs',async concurrency=>{
        const {dom,win,getData}=create();
        try {
            await flush();const doc=win.document;
            let finish;
            win.chrome.runtime.sendMessage.mockImplementation(request=>new Promise(resolve=>{finish=()=>{
                const method=core.verificationMethod(request.method);
                getData().reccieTracker.lastCheckTiming={method,concurrency:method.concurrency,campaignsDetail:[]};
                resolve({status:'success',tracker:getData().reccieTracker});
            };}));
            doc.getElementById('debug-workers').value=String(concurrency);
            doc.getElementById('debug-workers').dispatchEvent(new win.Event('input'));
            expect(doc.getElementById('debug-worker-count').value).toBe(String(concurrency));
            doc.getElementById('debug-run').click();await flush();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'reccies',operation:'check',revision:'test',rowIds:[2],method:`workers-${concurrency}`});
            expect([...doc.querySelectorAll('#debug-run,#debug-workers,#check-rows,.segmented-control button')].every(button=>button.disabled)).toBe(true);
            expect(doc.getElementById('stop-verify').hidden).toBe(false);
            expect(doc.getElementById('stop-verify').disabled).toBe(false);
            expect(doc.getElementById('message').classList.contains('is-verifying')).toBe(true);
            expect(doc.querySelector('.reccie-status-dot').getAttribute('aria-hidden')).toBe('true');
            expect(doc.querySelector('.reccie-status-dots').getAttribute('aria-hidden')).toBe('true');
            expect(doc.querySelectorAll('.reccie-status-dots span')).toHaveLength(3);
            expect(doc.getElementById('message').textContent).toContain(`Verifying filtered rows · 1 row · ${concurrency} campaigns at once`);
            expect(doc.querySelector('.reccie-status-dots').parentElement.className).toBe('reccie-status-tail');
            expect(doc.querySelector('.reccie-status-tail').firstChild.textContent).toBe('once');
            expect(doc.getElementById('check-rows').getAttribute('aria-busy')).toBe('true');
            expect(doc.getElementById('rows').getAttribute('aria-busy')).toBe('true');
            doc.getElementById('check-rows').click();
            expect(win.chrome.runtime.sendMessage).toHaveBeenCalledTimes(1);
            finish();await flush();await flush();
            expect(JSON.parse(doc.getElementById('timing-report').textContent)).toMatchObject({method:core.verificationMethod(`workers-${concurrency}`),methodConfirmed:true,concurrency,
                selection:{trackerRevision:'test',reportMonth:'2026-09',person:'Harry',assignment:'ops',showBy:'dnumber',trackerStatus:'outstanding',statuses:[],search:'',rowIds:[2]}});
            expect([...doc.querySelectorAll('#debug-run,#debug-workers')].every(button=>!button.disabled)).toBe(true);
            expect(doc.querySelector('.reccie-status-dot')).toBeNull();
            expect(doc.querySelector('.reccie-status-dots')).toBeNull();
            expect(doc.getElementById('message').classList.contains('is-verifying')).toBe(false);
            expect(doc.getElementById('rows').getAttribute('aria-busy')).toBe('false');
        } finally { dom.window.close(); }
    });
    test('retains full run diagnostics against the revision produced by automatic saves',async()=>{
        const {dom,win,getData}=create({},liveSource);
        try {
            await flush();
            const data=getData(), originalSend=win.chrome.runtime.sendMessage.getMockImplementation();
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                const result=await originalSend(request);
                if(request.operation==='check') {
                    result.tracker.revision='after-automatic-save';
                    result.tracker.lastAutoUpdate={saved:1,pending:0,error:''};
                }
                return result;
            });
            win.document.getElementById('check-rows').click();
            await flush();await flush();
            expect(data.reccieLastRunTiming).toMatchObject({revision:'after-automatic-save',report:{
                outcome:'completed',selection:{trackerRevision:'test'},trackerUpdates:[{saved:1}]
            }});
        } finally {dom.window.close();}
    });
    test('checks 372 rows across more than ten campaigns in one queue and retains downloadable diagnostics',async()=>{
        const {dom,win,getData}=create();
        try {
            const writeTiming = {mode:'main',month:'2026-09',operation:'commitTrackerWrite',totalMs:840};
            getData().reccieWriterTimings = [writeTiming,{...writeTiming,month:'2026-08'}];
            await flush();
            const data=getData(), doc=win.document;
            data.reccieTracker.rows=Array.from({length:372},(_,index)=>({...base,sourceRow:index+2,campaignId:`CPTEST${Math.floor(index/31)}`}));
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                const campaigns=new Set(data.reccieTracker.rows.filter(row=>request.rowIds.includes(row.sourceRow)).map(row=>row.campaignId));
                data.reccieTracker.lastCheckTiming={method:core.verificationMethod(request.method),concurrency:core.verificationMethod(request.method).concurrency,rows:request.rowIds.length,campaigns:campaigns.size,campaignsDetail:[...campaigns].map(campaign=>({campaign,outcome:'success',requests:[{phase:'lookup'},{phase:'grid'}]}))};
                return {status:'success',tracker:data.reccieTracker};
            });
            setStatuses(win);
            doc.getElementById('check-rows').click();
            await flush();await flush();
            const calls=win.chrome.runtime.sendMessage.mock.calls.map(([request])=>request);
            expect(calls.map(request=>request.rowIds.length)).toEqual([372]);
            const report=JSON.parse(doc.getElementById('timing-report').textContent);
            expect(report).toMatchObject({diagnosticsVersion:2,selectedRows:372,plannedBatches:1,completedBatches:1,requests:24,outcome:'completed',failedCampaigns:0,
                batchRoundTrips:[{batch:1,rows:372,messageMs:expect.any(Number),renderCallMs:expect.any(Number)}]});
            expect(doc.getElementById('timing-details').hidden).toBe(false);
            expect(data.reccieLastRunTiming).toEqual({revision:'test',report});
            expect(doc.getElementById('message').textContent).toContain('Check finished in');
            win.URL.createObjectURL=jest.fn(()=> 'blob:timings');
            win.URL.revokeObjectURL=jest.fn();
            const click=jest.spyOn(win.HTMLAnchorElement.prototype,'click').mockImplementation(function(){
                expect(this.download).toMatch(/^reccie-timings-workers-8-[0-9T-]+\.md$/);
                expect(this.href).toBe('blob:timings');
            });
            const schedule=jest.spyOn(win,'setTimeout').mockImplementation(()=>1);
            expect(doc.getElementById('download-timings').disabled).toBe(false);
            doc.getElementById('download-timings').click();
            expect(click).toHaveBeenCalledTimes(1);
            const blob=win.URL.createObjectURL.mock.calls[0][0];
            expect(blob.type).toBe('text/markdown;charset=utf-8');
            const markdown=await new Promise((resolve,reject)=>{
                const reader=new win.FileReader();
                reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsText(blob);
            });
            expect(JSON.parse(markdown.split('```json\n')[1].split('\n```')[0]))
                .toEqual({...report,recentWriterOperations:[writeTiming]});
            expect(markdown).toContain('Method: 8 concurrent campaign checks');
            expect(markdown).toContain('Prisma grid:');
            const writeText = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'));
            Object.defineProperty(win.navigator, 'clipboard', {value: {writeText}});
            const copy = doc.getElementById('copy-timings');
            copy.click();
            await flush();
            expect(writeText).toHaveBeenCalledWith(markdown);
            expect(doc.getElementById('copy-timings-status').textContent).toBe('Timings copied.');
            copy.click();
            await flush();
            expect(doc.getElementById('copy-timings-status').textContent).toContain('Could not copy');
            expect(doc.querySelector('a[download]')).toBeNull();
            expect(schedule).toHaveBeenCalledWith(expect.any(Function),1000);
            schedule.mock.calls[0][0]();
            expect(win.URL.revokeObjectURL).toHaveBeenCalledWith('blob:timings');
        } finally { dom.window.close(); }
    });
    test('auto-expands Verification timings when Debug opens and a timing report is present',async()=>{
        const {dom,win,getData}=create();
        try {
            await flush();
            const doc=win.document,debug=doc.getElementById('debug'),timings=doc.getElementById('timing-details');
            debug.querySelector(':scope > summary').click();
            expect(debug.open).toBe(true);
            expect(timings.hidden).toBe(true);
            expect(timings.open).toBe(false);
            debug.querySelector(':scope > summary').click();
            const data=getData();
            win.chrome.runtime.sendMessage.mockImplementationOnce(async()=>{
                data.reccieTracker.lastCheckTiming={method:core.verificationMethod('workers-8'),concurrency:8,rows:1,campaigns:1,campaignsDetail:[{campaign:'CP3G9KS',outcome:'success',requests:[{phase:'lookup'},{phase:'grid'}]}]};
                return {status:'success',tracker:data.reccieTracker};
            });
            doc.getElementById('check-rows').click();
            await flush();await flush();
            expect(timings.hidden).toBe(false);
            expect(timings.open).toBe(false);
            debug.querySelector(':scope > summary').click();
            expect(debug.open).toBe(true);
            expect(timings.open).toBe(true);
            expect(timings.classList.contains('reccie-is-open')).toBe(true);
        } finally { dom.window.close(); }
    });
    test('separates grouping from optional status chips with no checked HTML defaults',()=>{
        const dom=new JSDOM(html);
        try {
            const doc=dom.window.document;
            expect([...doc.querySelectorAll('#show-by option')].map(option=>option.textContent)).toEqual(['D number','Campaign']);
            expect([...doc.querySelectorAll('[data-status]')].map(input=>input.parentElement.textContent.trim())).toEqual(['Yes in sheet, not in Prisma','Reconciled in Prisma','Needs attention','Other location']);
            expect(doc.querySelectorAll('[data-status]:checked')).toHaveLength(0);
            expect(doc.getElementById('show-by').value).toBe('dnumber');
            expect(doc.getElementById('view')).toBeNull();
        } finally {dom.window.close();}
    });
    test('retains row limits and aggregates retry diagnostics across larger runs',async()=>{
        const {dom,win,getData}=create();
        try {
            await flush();const data=getData(),doc=win.document;
            data.reccieTracker.rows=Array.from({length:620},(_,index)=>({...base,sourceRow:index+2,campaignId:`CPTEST${Math.floor(index/10)}`}));
            win.chrome.runtime.sendMessage.mockImplementation(async request=>{
                data.reccieTracker.lastCheckTiming={method:core.verificationMethod(request.method),concurrency:core.verificationMethod(request.method).concurrency,retries:1,cacheHits:0,campaignsDetail:[{outcome:'success',requests:[{phase:'lookup'},{phase:'grid',ok:false},{phase:'grid',ok:true}]}]};
                return {status:'success',tracker:data.reccieTracker};
            });
            setStatuses(win);
            doc.getElementById('check-rows').click();await flush();await flush();
            expect(win.chrome.runtime.sendMessage.mock.calls.map(([request])=>request.rowIds.length)).toEqual([500,120]);
            expect(JSON.parse(doc.getElementById('timing-report').textContent)).toMatchObject({selectedRows:620,plannedBatches:2,completedBatches:2,requests:6,retries:2});
        } finally { dom.window.close(); }
    });
    test('groups assigned matching rows by campaign and verifies only matching D numbers',async()=>{
        const {dom,win}=create();await flush();
        const doc=win.document;
        setStatuses(win);setGrouping(win,'campaign');
        expect(doc.querySelectorAll('.campaign-card')).toHaveLength(1);
        expect(doc.querySelector('.campaign-title').textContent).toBe('Campaign');
        expect(doc.querySelector('.campaign-card').textContent).toContain('2 D numbers');
        expect(doc.querySelector('.campaign-d-numbers').textContent).toBe('D03120200, D03144023');
        doc.getElementById('search').value='d03120200';doc.getElementById('search').dispatchEvent(new win.Event('input'));
        expect(doc.querySelector('.campaign-d-numbers mark').textContent).toBe('D03120200');
        expect(doc.querySelector('.campaign-d-numbers').textContent).not.toContain('D03144023');
        expect(doc.querySelector('.campaign-card').textContent).toContain('1 D number');
        doc.getElementById('check-rows').click();await flush();await flush();
        expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'reccies',operation:'check',revision:'test',rowIds:[2],method:'workers-8'});
        dom.window.close();
    });
    test('uses the same tracker field for reconciled and unreconciled, retaining Prisma and review filters',async()=>{
        const {dom,win,getData}=create();await flush();const doc=win.document;
        getData().reccieTracker.checks={2:{state:'ready'},3:{state:'review',message:'D number not found for this month'}};
        const show=value=>setStatuses(win,value);
        show('reconciled');expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);expect(doc.getElementById('rows').textContent).toContain('D03144023');
        show('outstanding');expect(doc.getElementById('rows').textContent).toContain('D03120200');expect(doc.getElementById('rows').textContent).not.toContain('D03144023');
        show('ready');expect(doc.getElementById('rows').textContent).toContain('D03120200');
        show('review');expect(doc.getElementById('rows').textContent).toContain('please check in case of tracker issues, likely deleted');
        dom.window.close();
    });
    test('highlights search matches with the shared Campaign History helper without interpreting HTML',async()=>{
        const {dom,win}=create();await flush();const doc=win.document;
        const append=jest.spyOn(win.OpsToolshedSearchHighlight,'appendHighlightedText');
        setStatuses(win);
        doc.getElementById('search').value='<img';doc.getElementById('search').dispatchEvent(new win.Event('input'));
        expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
        expect(doc.querySelector('.supplier mark').textContent).toBe('<img');
        expect(doc.querySelector('.reccie-card img')).toBeNull();
        expect(append).toHaveBeenCalled();
        doc.getElementById('search').value='';doc.getElementById('search').dispatchEvent(new win.Event('input'));
        expect(doc.querySelectorAll('mark')).toHaveLength(0);
        dom.window.close();
    });
    test('All names follows the selected assignment and survives role changes',async()=>{
        const {dom,win,getData}=create({trackerStatus:'any'});
        try {
            getData().reccieTracker.rows.push({...base,sourceRow:5,dNumber:'D03144021',ops:'',buyer:'',group:''});
            await flush(); const doc=win.document, person=doc.getElementById('person'), role=doc.getElementById('assignment');
            person.value='__all__'; person.dispatchEvent(new win.Event('change')); await flush();
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(3);
            expect(doc.getElementById('all-names-hint').hidden).toBe(false);
            role.value='buyer'; role.dispatchEvent(new win.Event('change')); await flush();
            expect(person.value).toBe('__all__'); expect(doc.querySelectorAll('.reccie-card')).toHaveLength(3);
            expect(getData().recciePreferences.person).toBe('__all__');
        } finally { dom.window.close(); }
    });
    test('Buyer names use title case and restore saved uppercase selections',async()=>{
        const {dom,win,getData}=create({assignment:'buyer',person:'JANE SMITH',trackerStatus:'any'});
        try {
            getData().reccieTracker.rows[0].buyer='JANE SMITH';
            getData().reccieTracker.rows[1].buyer='Jane Smith';
            await flush(); const doc=win.document, person=doc.getElementById('person');
            expect(person.value).toBe('Jane Smith');
            expect([...person.options].filter(option=>option.text==='Jane Smith')).toHaveLength(1);
            expect(doc.querySelectorAll('.reccie-card')).toHaveLength(2);
            expect([...doc.getElementById('assignment').options].map(option=>option.value)).not.toContain('any');
        } finally { dom.window.close(); }
    });
    test('filters by assignment, offers completed rows, and renders imported text safely',async()=>{
        const {dom,win}=create(); await flush();
        const doc=win.document;
        expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
        expect(doc.querySelector('.reccie-card').textContent).toContain('D03120200');
        setStatuses(win);await flush();
        expect(doc.querySelectorAll('.reccie-card')).toHaveLength(2);
        expect(doc.querySelector('.reccie-card img')).toBeNull();
        expect(doc.getElementById('rows').textContent).toContain('<img src=x');
        expect(win.chrome.storage.local.set).toHaveBeenCalledWith({recciePreferences:{person:'Harry',assignment:'ops',showBy:'dnumber',trackerStatus:'any',statuses:[],noteFilter:'',search:''}});
        expect(doc.querySelector('.card-bottom a').href).toContain('campaign-id=CP3G9KS');
        expect(doc.querySelector('.card-bottom a').href).toContain('mos=2026-09-01');
        dom.window.close();
    });
    test('checks matching rows and keeps tracker and Prisma statuses separate',async()=>{
        const {dom,win,getData}=create();await flush();
        win.document.getElementById('check-rows').click();await flush();await flush();
        expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'reccies',operation:'check',revision:'test',rowIds:[2],method:'workers-8'});
        expect(win.document.getElementById('rows').textContent).toContain('Reconciled in Prisma');
        expect(win.document.getElementById('rows').textContent).toContain('Tracker Reccied: No');
        expect(getData().reccieTracker.rows[0].reccied).toBe('No');
        dom.window.close();
    });
    test('requires a first report month and explains the monthly default', async () => {
        const {dom,win,getData}=create();
        delete getData().reccieTracker;
        await flush();
        expect(win.document.getElementById('report-month').value).toBe('');
        expect(win.document.getElementById('first-use-guide').hidden).toBe(false);
        expect(win.document.getElementById('sheet-connection').textContent).toContain('previous calendar month');
        dom.window.close();
    });

    test('requires reimport when report month changes and never offers a write control',async()=>{
        const {dom,win}=create();await flush();
        const month=win.document.getElementById('report-month');month.value='2026-10';month.dispatchEvent(new win.Event('change'));
        expect(win.document.getElementById('check-rows').disabled).toBe(true);
        expect(win.document.getElementById('message').textContent).toContain('again');
        expect([...win.document.querySelectorAll('button')].some(button=>/mark|write|update sheet/i.test(button.textContent))).toBe(false);
        dom.window.close();
    });
});

describe('Reccies header lifecycle',()=>{
    test('requeries replaced header roots, avoids duplicates, and removes its control when disabled',async()=>{
        const dom=new JSDOM('<mo-banner-user-menu></mo-banner-user-menu>',{url:'https://go.mediaocean.com/campaign-management/',runScripts:'dangerously'});
        let enabled=true, subscriber;
        const win=dom.window;
        win.opsToolshedExtensionState={isActive:()=>enabled,subscribe:fn=>{subscriber=fn;fn(true);}};
        win.chrome={storage:{local:{get:jest.fn(async()=>({}))},onChanged:{addListener:jest.fn()}},runtime:{sendMessage:jest.fn(async()=>({status:'success'}))}};
        win.eval(readScript(path.resolve(__dirname,'../features/reccies-launcher.js')));await flush();
        win.opsRecciesLauncher.reconcile();
        expect(win.document.querySelectorAll('#ops-reccies-launcher')).toHaveLength(1);
        win.document.getElementById('ops-reccies-launcher').click();await flush();
        expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith({action:'openReccies'});
        win.document.body.innerHTML='<section><mo-banner-user-menu></mo-banner-user-menu></section>';
        win.opsRecciesLauncher.reconcile();
        expect(win.document.querySelector('section > #ops-reccies-launcher')).not.toBeNull();
        enabled=false;subscriber(false);
        expect(win.document.getElementById('ops-reccies-launcher')).toBeNull();
        dom.window.close();
    });
});

test('notes show actual mixed campaign statuses and chips preserve existing comments',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'},writeId='01234567-89ab-cdef-0123-456789abcdef';
 const {dom,win,getData}=create({trackerStatus:'any',showBy:'campaign'},liveSource,true);
 try{await flush();getData().reccieTracker.rows[0].comments='Existing note';win.document.getElementById('search').dispatchEvent(new win.Event('input'));
 win.document.querySelector('.tracker-note').click();await flush();const fields=[...win.document.querySelectorAll('.tracker-note-dialog fieldset')];expect(fields).toHaveLength(2);expect(fields.map(f=>f.querySelector('select').value)).toEqual(['No','Yes']);
 const area=fields[0].querySelector('textarea');expect(area.value).toBe('Existing note');fields[0].querySelector('button').click();fields[0].querySelector('button').click();expect(area.value).toBe('Existing note\nWaiting on Supplier Spend');
 win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No',after:'Yes',commentsAfter:area.value},{dNumber:'D03144023',state:'eligible',before:'Yes',after:'Yes',commentsAfter:''}]}});
 fields[0].querySelector('select').value='Yes';[...win.document.querySelectorAll('dialog button')].find(button=>button.textContent==='Preview Update(s)').click();await flush();
 expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'previewTrackerEdit',rowIds:[2,3],edits:[{sourceRow:2,reccied:'Yes',comments:'Existing note\nWaiting on Supplier Spend'},{sourceRow:3,reccied:'Yes',comments:''}]}));
 expect(win.document.querySelector('dialog').textContent).toContain('No → Yes');expect(win.chrome.runtime.sendMessage.mock.calls.some(([r])=>r.operation==='commitTrackerWrite')).toBe(false);
 }finally{dom.window.close();}
});

test.each([0,1])('shows automatic save failures and remaining rows (pending %i)',async pending=>{
 const {dom,win,getData}=create({}, {type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'},true);
 try{
  await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.importedAt=new Date().toISOString();
  doc.getElementById('auto-mark-tracker').checked=true;
  win.chrome.runtime.sendMessage.mockImplementation(async request=>{
   tracker.checks[2]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:new Date().toISOString()};
   tracker.lastCheckTiming={method:core.verificationMethod(request.method),concurrency:8,campaignsDetail:[],retries:0};
   tracker.lastAutoUpdate={eligible:1,saved:0,pending,error:'Report month missing.'};
   return {status:'success',tracker};
  });
  doc.getElementById('check-rows').click();await flush();await flush();
  expect(doc.getElementById('message').textContent).toContain('Report month missing.');
  expect(doc.getElementById('message').classList.contains('error')).toBe(true);
  expect(doc.getElementById('message').textContent.includes('save pending')).toBe(Boolean(pending));
  expect(doc.getElementById('post-verify-banner').hidden).toBe(false);
  expect(doc.querySelector('.post-verify-sub').textContent).toContain(pending?'in progress':'Still marked No');
  expect(doc.getElementById('post-verify-mark').hidden).toBe(Boolean(pending));
 }finally{dom.window.close();}
});
test('post-verify banner offers batched Mark Yes only for verified-ready rows',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.importedAt=new Date().toISOString();
  tracker.rows[2].ops='Harry';
  tracker.rows[2].dNumber='D03120201';
  win.chrome.runtime.sendMessage.mockImplementation(async request=>{
   if(request.operation==='check'){
    tracker.checks[2]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-10-20T13:00:00Z'};
    tracker.checks[3]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-10-20T13:00:00Z'};
    tracker.checks[4]={state:'outstanding',reconciled:'0',buyStatus:'SUCCESSFUL',checkedAt:'2026-10-20T13:00:00Z'};
    const method=core.verificationMethod(request.method);
    tracker.lastCheckTiming={method,concurrency:method.concurrency,campaignsDetail:[],retries:0};
    return {status:'success',tracker};
   }
   if(request.operation==='autoCommitTrackerWrite'){
    return {status:'success',write:{requestId:request.requestId,state:'complete',results:[{dNumber:'D03120200',state:'updated',after:'Yes',confirmed:true}]}};
   }
   return {status:'success',tracker};
  });
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  doc.getElementById('check-rows').click();await flush();await flush();
  expect(doc.getElementById('post-verify-banner').hidden).toBe(false);
  expect(doc.getElementById('post-verify-title').textContent).toBe('1 verified ready in Prisma');
  expect(doc.getElementById('post-verify-mark').textContent).toBe('Mark 1 as Yes');
  doc.getElementById('post-verify-mark').click();await flush();
  expect(win.chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({operation:'previewTrackerWrite'}));
  expect(doc.getElementById('tracker-write-title').textContent).toBe('Update Tracker Status');
  const confirmButton=[...doc.querySelectorAll('dialog.tracker-write-dialog button')].find(b=>b.textContent==='Confirm update');
  expect(confirmButton.disabled).toBe(false);
  confirmButton.click();await flush();
  expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'autoCommitTrackerWrite',rowIds:[2]}));
 }finally{dom.window.close();}
});

test('note filters combine with Prisma status and limit the campaigns opened', async () => {
    const {dom,win,getData}=create({showBy:'campaign',trackerStatus:'any',noteFilter:'missing'},undefined,true);
    try {
        const {reccieTracker:tracker}=getData();
        const unnoted={...base,comments:'  ',campaignId:'CPBLANK'};
        tracker.rows=[
            {...unnoted},
            {...base,sourceRow:3,comments:'Waiting for spend',campaignId:'CPBLANK'},
            {...base,sourceRow:4,comments:'Asked buyer',campaignId:'CPNOTED'},
            {...base,sourceRow:5,comments:'',campaignId:'CPREADY'}
        ];
        tracker.checks={2:{state:'review'},3:{state:'review'},4:{state:'review'},5:{state:'ready'}};
        win.chrome.tabs={create:jest.fn(async()=>({}))};
        await flush();
        const doc=win.document;
        const missing=doc.getElementById('filter-no-note'), added=doc.getElementById('filter-note-added');
        const open=doc.getElementById('open-all-campaigns');
        expect(missing.checked).toBe(true);
        doc.querySelector('[data-status="review"]').click();
        expect(doc.getElementById('summary').textContent).toBe('1 D number shown');
        expect(open.textContent).toBe('Open Campaigns (1)');
        open.click();
        await flush();
        expect(win.chrome.tabs.create.mock.calls).toEqual([[{url:core.campaignUrl(unnoted),active:false}]]);
        added.click();
        expect(missing.checked).toBe(false);
        expect(open.textContent).toBe('Open Campaigns (2)');
        expect(getData().recciePreferences.noteFilter).toBe('added');
        doc.getElementById('clear-filters').click();
        expect(added.checked).toBe(false);
        expect(getData().recciePreferences.noteFilter).toBe('');
        expect(doc.getElementById('summary').textContent).toBe('4 D numbers shown');
    } finally { dom.window.close(); }
});

test.each(['dnumber', 'campaign'])('Open all launches filtered Prisma destinations in %s view', async showBy => {
    const {dom, win, getData} = create({trackerStatus:'any', showBy}, undefined, true);
    try {
        const tracker = getData().reccieTracker;
        const laterMonth = {...base, sourceRow: 50, month: '2026-08'};
        const lastCampaign = {...base, sourceRow: 51, campaignId: 'CPLAST'};
        tracker.rows = [
            ...tracker.rows,
            ...Array.from({length: 40}, (_, index) => ({...base, sourceRow: index + 5})),
            {...base, sourceRow: 49, campaignId: ''},
            laterMonth,
            lastCampaign,
            {...base, sourceRow: 52, campaignId: 'CPFILTERED', campaignName: 'Excluded'},
        ];
        win.chrome.tabs = {create: jest.fn(async () => ({}))};
        await flush();
        const doc = win.document;
        const search = doc.getElementById('search');
        search.value = 'Campaign';
        search.dispatchEvent(new win.Event('input'));
        const button = doc.getElementById('open-all-campaigns');
        expect(button.hidden).toBe(false);
        expect(doc.getElementById('multi-select-controls').hidden).toBe(true);
        expect(button.textContent).toBe('Open Campaigns (3)');
        button.click();
        expect(button.disabled).toBe(true);
        button.click();
        await flush();
        expect(win.chrome.tabs.create.mock.calls).toEqual([base, laterMonth, lastCampaign]
            .map(row => [{url: core.campaignUrl(row), active: false}]));
        expect(button.disabled).toBe(false);
        search.value = 'No matching campaigns';
        search.dispatchEvent(new win.Event('input'));
        expect(button.hidden).toBe(true);
    } finally {
        dom.window.close();
    }
});

test('Multi-select supports batching across both D number and Campaign views',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'},writeId='01234567-89ab-cdef-0123-456789abcdef';
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.rows[2].ops='Harry';
  tracker.rows[2].dNumber='D03120201';
  tracker.rows[2].campaignId='CPOTHER';
  tracker.rows[2].campaignName='Other Campaign';
  tracker.checks[2]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'};
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  doc.getElementById('toggle-multi-select').click();
  expect(doc.getElementById('toggle-multi-select').textContent).toBe('Cancel');
  expect(doc.getElementById('select-ready-rows').textContent).toBe('Select ready (1)');
  const selectable=[...doc.querySelectorAll('.reccie-card.is-selectable')];
  expect(selectable).toHaveLength(2);
  expect(selectable[0].querySelector('.card-bottom').hidden).toBe(true);
  selectable[0].click();
  doc.querySelectorAll('.reccie-card.is-selectable')[1].click();
  expect(doc.getElementById('multi-select-bar').hidden).toBe(false);
  expect(doc.getElementById('multi-select-count').textContent).toBe('2 selected · 1 not verified');
  expect(doc.getElementById('multi-select-mark').textContent).toBe('Mark 2 as Yes');
  setGrouping(win,'campaign');
  expect(doc.querySelectorAll('.campaign-card.is-selectable')).toHaveLength(2);
  win.chrome.runtime.sendMessage.mockResolvedValue({status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'eligible',before:'No'},{dNumber:'D03120201',state:'eligible',before:'No'}]}});
  doc.getElementById('multi-select-mark').click();await flush();
  expect(win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'previewTrackerWrite',rowIds:[2,4]}));
  expect(doc.getElementById('tracker-write-title').textContent).toBe('Update Tracker Status');
 }finally{dom.window.close();}
});

test('Other location badge and filter chip isolate cross-location 403 checks from Needs attention',async()=>{
 const {dom,win,getData}=create({trackerStatus:'any'},undefined,true);
 try{
  await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.checks={
   2:{state:'other_location',expectedLocation:'NGOPEN',currentLocation:'NGMCLON',message:"Prisma HTTP 403. Check your signed-in session and campaign access. Check you're on the right location (NGOPEN; currently NGMCLON)."},
   3:{state:'error',message:'Prisma HTTP 403. Check your signed-in session and campaign access.'}
  };
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  expect(doc.querySelector('.badge.other_location').textContent).toBe('Other location');
  setStatuses(win,'other_location');
  expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
  expect(doc.querySelector('.reccie-card').textContent).toContain('D03120200');
  setStatuses(win,'review');
  expect(doc.querySelectorAll('.reccie-card')).toHaveLength(1);
  expect(doc.querySelector('.reccie-card').textContent).toContain('D03144023');
 }finally{dom.window.close();}
});

test('Retry failed banner retries only failed rows, Refresh triggers Google sync, and timing records sheetSync',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.checks={
   2:{state:'error',message:'Prisma request timed out after 30.0 seconds awaiting response headers.'},
   3:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'}
  };
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  expect(doc.getElementById('retry-failed-banner').hidden).toBe(false);
  expect(doc.getElementById('retry-failed-rows').textContent).toBe('Retry failed (1)');
  expect(doc.getElementById('refresh-tracker').hidden).toBe(false);
  doc.getElementById('retry-failed-rows').click();await flush();await flush();
  const calls=win.chrome.runtime.sendMessage.mock.calls.map(([r])=>r);
  expect(calls.find(r=>r.operation==='refresh')).toBeTruthy();
  expect(calls.find(r=>r.operation==='check').rowIds).toEqual([2]);
  const timing=JSON.parse(doc.getElementById('timing-report').textContent);
  expect(timing.sheetSync).toMatchObject({attempted:true,ok:true});
  expect(typeof timing.sheetSync.durationMs).toBe('number');
  expect(typeof timing.totalWithSheetSyncMs).toBe('number');
  win.chrome.runtime.sendMessage.mockClear();
  doc.getElementById('refresh-tracker').click();await flush();
  expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({operation:'refresh',url:liveSource.url}));
 }finally{dom.window.close();}
});

test('clicking stop button during multi-batch check stops after the in-flight batch and preserves results',async()=>{
 const {dom,win,getData}=create({trackerStatus:'any'},undefined,true);
 getData().reccieTracker.rows=Array.from({length:51},(_,i)=>({...base,sourceRow:i+2,dNumber:`D03120${String(i).padStart(2,'0')}`,campaignId:`CP${i}`}));
 try{
  await flush();await flush();
  const doc=win.document,button=doc.getElementById('check-rows'),stop=doc.getElementById('stop-verify');
  let resolveBatch;
  const checkCalls=[];
  win.chrome.runtime.sendMessage.mockImplementation(request=>{
   if(request.operation==='check'){
    checkCalls.push(request);
    return new Promise(resolve=>{resolveBatch=resolve;});
   }
   return Promise.resolve({status:'success',tracker:getData().reccieTracker});
  });
  button.click();await flush();
  expect(checkCalls).toHaveLength(1);
  expect(button.disabled).toBe(true);
  expect(button.classList.contains('is-verifying')).toBe(true);
  expect(button.textContent).toBe('Verifying batch 1 of 2 (50 rows)');
  expect(stop.hidden).toBe(false);
  expect(stop.disabled).toBe(false);
  stop.click();
  expect(stop.disabled).toBe(true);
  expect(button.textContent).toBe('Stopping');
  checkCalls[0].rowIds.forEach(id=>{getData().reccieTracker.checks[id]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-10-20T13:00:00Z'};});
  const method=core.verificationMethod(checkCalls[0].method);
  getData().reccieTracker.lastCheckTiming={method,concurrency:method.concurrency,campaignsDetail:[],retries:0};
  resolveBatch({status:'success',tracker:getData().reccieTracker});
  await flush();await flush();
  expect(checkCalls).toHaveLength(1);
  expect(button.disabled).toBe(false);
  expect(button.classList.contains('is-verifying')).toBe(false);
  expect(button.textContent).toBe('Verify Reccie Status');
  expect(stop.hidden).toBe(true);
  expect(doc.getElementById('search').disabled).toBe(false);
  expect(doc.getElementById('message').textContent).toBe('Verification stopped after 1 of 2 batches (50 rows checked).');
  expect(Object.keys(getData().reccieTracker.checks)).toHaveLength(50);
 }finally{dom.window.close();}
});

test('clicking stop button during stale Google Sheet sync stops before sending check batches',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();await flush();
  const doc=win.document,button=doc.getElementById('check-rows'),stop=doc.getElementById('stop-verify');
  let resolveRefresh;
  const operations=[];
  win.chrome.runtime.sendMessage.mockImplementation(request=>{
   operations.push(request.operation);
   if(request.operation==='refresh')return new Promise(resolve=>{resolveRefresh=resolve;});
   return Promise.resolve({status:'success',tracker:getData().reccieTracker});
  });
  button.click();await flush();
  expect(operations).toEqual(['refresh']);
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe('Syncing sheet');
  expect(stop.hidden).toBe(false);
  expect(stop.disabled).toBe(false);
  stop.click();
  expect(stop.disabled).toBe(true);
  expect(button.textContent).toBe('Stopping');
  resolveRefresh({status:'success',tracker:getData().reccieTracker});
  await flush();await flush();
  expect(operations).toEqual(['refresh']);
  expect(button.disabled).toBe(false);
  expect(button.classList.contains('is-verifying')).toBe(false);
  expect(button.textContent).toBe('Verify Reccie Status');
  expect(stop.hidden).toBe(true);
  expect(doc.getElementById('message').textContent).toBe('Verification stopped.');
 }finally{dom.window.close();}
});

test('Mark Yes dialog skips reconciled/assign checkboxes and live preview when verified, while explaining blocked rows on unverified previews',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const writeId='01234567-89ab-cdef-0123-456789abcdef';
 const first=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();await flush();
  const doc=first.win.document,tracker=first.getData().reccieTracker;
  tracker.checks={2:{state:'outstanding',reconciled:'0',buyStatus:'SUCCESSFUL'}};
  doc.getElementById('search').dispatchEvent(new first.win.Event('input'));
  first.win.chrome.runtime.sendMessage.mockImplementation(async req=>{
   if(req.operation==='previewTrackerWrite')return {status:'success',write:{requestId:writeId,results:[{dNumber:'D03120200',state:'skipped',reason:'Record identifier missing or changed.'}]}};
   return {status:'success',tracker};
  });
  doc.querySelector('.tracker-mark-yes').click();await flush();await flush();
  const dialog=doc.querySelector('dialog.tracker-write-dialog');
  expect(dialog.querySelector('.tracker-write-status').textContent).toBe('No rows can be updated. Review the issues below, then refresh the tracker if needed.');
  expect(dialog.querySelector('[aria-label="Assign to me"]').closest('label').hidden).toBe(true);
  expect([...dialog.querySelectorAll('button')].find(b=>b.textContent==='Confirm update').disabled).toBe(true);
 }finally{first.dom.window.close();}

 const second=create({person:'__all__',trackerStatus:'any'},liveSource,true);
 second.getData().reccieTracker.rows[0].ops='Other';
 second.getData().reccieTracker.rows[0].comments='Waiting on spend';
 second.getData().reccieTracker.checks={2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'}};
 try{
  await flush();await flush();
  const doc=second.win.document,tracker=second.getData().reccieTracker;
  second.win.chrome.runtime.sendMessage.mockImplementation(async req=>{
   if(req.operation==='autoCommitTrackerWrite')return {status:'success',write:{requestId:req.requestId,state:'complete',assignToMe:true,clearComments:true,results:[{dNumber:'D03120200',state:'updated',after:'Yes',commentsAfter:'',opsAfter:'Harry',confirmed:true}]}};
   return {status:'success',tracker};
  });
  doc.querySelector('.tracker-mark-yes').click();await flush();await flush();
  const dialog=doc.querySelector('dialog.tracker-write-dialog');
  expect(second.win.chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({operation:'previewTrackerWrite'}));
  const assignBox=dialog.querySelector('[aria-label="Assign to me"]');
  const removeBox=dialog.querySelector('[aria-label="Remove existing comments when marking Yes"]');
  expect(assignBox.closest('label').hidden).toBe(false);
  expect(removeBox.closest('label').hidden).toBe(false);
  expect(dialog.querySelector('.tracker-write-rows').textContent).toContain('D03120200 comment: Waiting on spend');
  expect([...dialog.querySelectorAll('label input[type=checkbox]')][0].closest('label').hidden).toBe(true);
  const confirmButton=[...dialog.querySelectorAll('button')].find(b=>b.textContent==='Confirm update');
  expect(confirmButton.disabled).toBe(false);
  assignBox.click();removeBox.click();
  expect(dialog.querySelector('.tracker-write-rows').textContent).toContain('D03120200 comment to remove: Waiting on spend');
  confirmButton.click();await flush();
  expect(second.win.chrome.runtime.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({operation:'autoCommitTrackerWrite',rowIds:[2],assignToMe:true,clearComments:true}));
 }finally{second.dom.window.close();}
});

test('Setup & Person collapses on working days 2-5, opens on day 1 and after day 5 with a once-per-month toast',async()=>{
 const day3=create({},undefined,true,'2026-10-05T12:00:00');
 try{
  await flush();await flush();
  const doc=day3.win.document,toggle=doc.getElementById('reccies-setup-toggle');
  expect(doc.documentElement.classList.contains('is-setup-collapsed')).toBe(true);
  expect(toggle.hidden).toBe(false);
  expect(toggle.textContent).toBe('Setup & Person');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(doc.getElementById('reccies-toast').hidden).toBe(true);
  toggle.click();
  expect(doc.documentElement.classList.contains('is-setup-collapsed')).toBe(false);
  expect(toggle.textContent).toBe('Setup & Person');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(doc.getElementById('assignment-fields').closest('.reccies-person-card')).not.toBeNull();
  expect(doc.getElementById('assignment-fields').closest('#reccies-filter-body')).toBeNull();
 }finally{day3.dom.window.close();}

 const day1=create({},undefined,true,'2026-10-01T12:00:00');
 try{
  await flush();await flush();
  const doc=day1.win.document;
  expect(doc.documentElement.classList.contains('is-setup-collapsed')).toBe(false);
  expect(doc.getElementById('reccies-toast').hidden).toBe(false);
  expect(doc.getElementById('reccies-toast').textContent).toBe('Setup & Person is open for month-start/early recs. You can hide it anytime.');
  expect(day1.getData().reccieSetupTipMonth).toBe('2026-10');
 }finally{day1.dom.window.close();}

 const day6=create({},undefined,true,'2026-10-08T12:00:00');
 day6.getData().reccieSetupTipMonth='2026-10';
 try{
  await flush();await flush();
  const doc=day6.win.document;
  expect(doc.documentElement.classList.contains('is-setup-collapsed')).toBe(false);
  expect(doc.getElementById('reccies-toast').hidden).toBe(true);
 }finally{day6.dom.window.close();}
});

test('smart delta verification skips fresh ready campaigns, reveals Re-verify all, and streams mid-check progress',async()=>{
 const {dom,win,getData,emitMessage}=create({trackerStatus:'any'},undefined,true);
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.rows=[
   {...base,sourceRow:2,dNumber:'D03120200',campaignId:'CPFRESH',reccied:'No'},
   {...base,sourceRow:3,dNumber:'D03120201',campaignId:'CPSTALE',reccied:'No'}
  ];
  const freshAt=new Date(Date.now()-60000).toISOString();
  tracker.checks={2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:freshAt}};
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  let finishCheck;
  win.chrome.runtime.sendMessage.mockImplementation(req=>{
   if(req.operation==='check')return new Promise(resolve=>{finishCheck=resolve;});
   return Promise.resolve({status:'success',tracker});
  });
  doc.getElementById('check-rows').click();await flush();
  const checkCall=win.chrome.runtime.sendMessage.mock.calls.find(([r])=>r.operation==='check')[0];
  expect(checkCall.rowIds).toEqual([3]);
  emitMessage({action:'reccieVerifyProgress',revision:'test',completedCampaigns:1,totalCampaigns:1,partialResults:{3:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:freshAt}}});
  expect(doc.getElementById('check-rows').textContent).toBe('Verifying 1 of 1 campaigns');
  expect(doc.querySelectorAll('.badge.ready')).toHaveLength(2);
  tracker.checks[3]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:freshAt};
  tracker.lastCheckTiming={method:core.verificationMethod('workers-8'),concurrency:8,campaignsDetail:[],retries:0};
  finishCheck({status:'success',tracker});await flush();await flush();
  expect(doc.getElementById('reverify-all').hidden).toBe(false);
  expect(doc.getElementById('message').textContent).toContain('1 already verified');
  win.chrome.runtime.sendMessage.mockClear();
  doc.getElementById('check-rows').click();await flush();
  expect(win.chrome.runtime.sendMessage).not.toHaveBeenCalled();
  expect(doc.getElementById('message').textContent).toContain('verified ready within the last 10 minutes');
  doc.getElementById('reverify-all').click();await flush();
  const forceCall=win.chrome.runtime.sendMessage.mock.calls.find(([r])=>r.operation==='check')[0];
  expect(forceCall.rowIds).toEqual([2,3]);
  finishCheck({status:'success',tracker});await flush();
 }finally{dom.window.close();}
});

test('background sync toggle defaults on and shared team cache is requested only when viewing others or teams',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({operation:'syncIfStale',url:liveSource.url}));
  const toggle=doc.getElementById('background-sync');
  expect(toggle.checked).toBe(true);
  toggle.checked=false;toggle.dispatchEvent(new win.Event('change'));await flush();
  expect(getData().reccieAutomation.backgroundSync).toBe(false);
  getData().reccieConfirmedWriterIdentity='harry.barnes@wppmedia.com';
  tracker.importedAt=new Date().toISOString();
  win.chrome.runtime.sendMessage.mockClear();
  doc.getElementById('check-rows').click();await flush();await flush();
  const selfCall=win.chrome.runtime.sendMessage.mock.calls.find(([r])=>r.operation==='check')[0];
  expect(selfCall.useSharedCache).toBeUndefined();
  win.chrome.runtime.sendMessage.mockClear();
  tracker.checks={};
  doc.getElementById('person').value='__all__';doc.getElementById('person').dispatchEvent(new win.Event('change'));
  doc.getElementById('check-rows').click();await flush();await flush();
  const allCall=win.chrome.runtime.sendMessage.mock.calls.find(([r])=>r.operation==='check')[0];
  expect(allCall.useSharedCache).toBe(true);
 }finally{dom.window.close();}
});

test('background tracker update arriving while busy is stashed and applied when busy clears',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'outstanding'},liveSource,true);
 const notifyStorage=(changes,area)=>win.chrome.storage.onChanged.addListener.mock.calls.forEach(([fn])=>fn(changes,area));
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.importedAt=new Date().toISOString();
  let finishCheck;
  win.chrome.runtime.sendMessage.mockImplementation(req=>{
   if(req.operation==='check')return new Promise(resolve=>{finishCheck=resolve;});
   return Promise.resolve({status:'success',tracker});
  });
  doc.getElementById('check-rows').click();await flush();
  const updated=structuredClone(tracker);
  updated.rows[0].reccied='Yes';
  updated.checks={2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-12-07T10:56:00Z'}};
  updated.lastAutoUpdate={at:'2026-12-07T10:56:01Z',saved:1,pending:0,error:'',eligible:1};
  notifyStorage({reccieTracker:{oldValue:tracker,newValue:updated}},'local');await flush();
  expect(doc.getElementById('rows').textContent).toContain('D03120200');
  const staleResult=structuredClone(tracker);
  staleResult.lastCheckTiming={method:core.verificationMethod('workers-8'),concurrency:8,campaignsDetail:[],retries:0};
  finishCheck({status:'success',tracker:staleResult});await flush();
  expect(doc.getElementById('post-verify-banner').hidden).toBe(true);
  expect(doc.getElementById('rows').textContent).not.toContain('D03120200');
 }finally{dom.window.close();}
});

test('pinned bottom auto-save banner shows saving, stays pinned on complete until dismissed, and shows errors',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 const notifyStorage=(changes,area)=>win.chrome.storage.onChanged.addListener.mock.calls.forEach(([fn])=>fn(changes,area));
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.importedAt=new Date().toISOString();
  win.chrome.runtime.sendMessage.mockImplementation(async req=>{
   if(req.operation==='check'){
    tracker.checks[2]={state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL',checkedAt:'2026-12-07T10:55:00Z'};
    tracker.lastCheckTiming={method:core.verificationMethod('workers-8'),concurrency:8,campaignsDetail:[],retries:0};
    return {status:'success',tracker};
   }
   return {status:'success',tracker};
  });
  doc.getElementById('check-rows').click();await flush();await flush();
  notifyStorage({reccieAutomationLastRun:{newValue:{at:'2026-12-07T10:55:10Z',state:'saving',mode:'main',month:'2026-09',rowIds:[2],message:'Saving 1 D numbers; 0 remaining.'}}},'local');await flush();
  const banner=doc.getElementById('reccies-auto-banner');
  expect(doc.getElementById('background-progress').hidden).toBe(true);
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-saving')).toBe(true);
  expect(banner.textContent).toContain('Auto-saving 1 D number');
  expect(doc.getElementById('post-verify-mark').hidden).toBe(true);
  expect(doc.querySelector('.post-verify-sub').textContent).toBe('Auto-saving to the tracker...');

  const saved=structuredClone(tracker);
  saved.rows[0].reccied='Yes';
  saved.lastAutoUpdate={at:'2026-12-07T10:55:15Z',saved:1,pending:0,error:'',eligible:1};
  notifyStorage({reccieTracker:{oldValue:tracker,newValue:saved}},'local');await flush();
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-complete')).toBe(true);
  expect(banner.textContent).toContain('Auto-saved 1 D number to Yes');
  const dismiss=banner.querySelector('.reccies-auto-dismiss');
  expect(dismiss).not.toBeNull();
  dismiss.click();await flush();
  expect(banner.hidden).toBe(true);

  const errored=structuredClone(saved);
  errored.lastAutoUpdate={at:'2026-12-07T10:56:00Z',saved:0,pending:0,error:'Tracker write failed.'};
  notifyStorage({reccieTracker:{oldValue:saved,newValue:errored}},'local');await flush();
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-error')).toBe(true);
  expect(banner.textContent).toContain('Tracker write failed.');
  banner.querySelector('.reccies-auto-dismiss').click();await flush();
  expect(banner.hidden).toBe(true);
 }finally{dom.window.close();}
});

test('instant verified Mark Yes closes dialog immediately and drives the pinned bottom banner',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  tracker.importedAt=new Date().toISOString();
  tracker.checks={2:{state:'ready',reconciled:'1',buyStatus:'SUCCESSFUL'}};
  let finishSave;
  win.chrome.runtime.sendMessage.mockImplementation(req=>{
   if(req.operation==='autoCommitTrackerWrite')return new Promise(resolve=>{finishSave=resolve;});
   return Promise.resolve({status:'success',tracker});
  });
  doc.querySelector('.tracker-mark-yes').click();await flush();await flush();
  const confirmButton=[...doc.querySelectorAll('dialog.tracker-write-dialog button')].find(b=>b.textContent==='Confirm update');
  confirmButton.click();await flush();
  expect(doc.querySelector('dialog.tracker-write-dialog:not(.is-closing)')).toBeNull();
  const banner=doc.getElementById('reccies-auto-banner');
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-saving')).toBe(true);
  finishSave({status:'success',write:{requestId:'id1',state:'complete',results:[{dNumber:'D03120200',state:'updated',after:'Yes',confirmed:true}]}});await flush();
  expect(banner.classList.contains('is-complete')).toBe(true);
  expect(banner.textContent).toContain('Saved 1 D number to Yes');
 }finally{dom.window.close();}
});

test('multi-select quick note presets open guarded edit preview with appended phrase',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  win.chrome.runtime.sendMessage.mockImplementation(async req=>{
   if(req.operation==='previewTrackerEdit')return {status:'success',write:{requestId:'01234567-89ab-cdef-0123-456789abcdef',kind:'edit',results:[{dNumber:'D03120200',state:'eligible',before:'No',after:'No',commentsAfter:'Waiting on Supplier Spend'}]}};
   return {status:'success',tracker};
  });
  doc.getElementById('toggle-multi-select').click();
  doc.querySelector('.multi-select-checkbox').click();
  doc.querySelector('[data-preset="Waiting on Supplier Spend"]').click();await flush();await flush();
  expect(win.chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
   operation:'previewTrackerEdit',
   edits:[{sourceRow:2,reccied:'No',comments:'Waiting on Supplier Spend'}]
  }));
  expect(doc.querySelector('dialog.tracker-write-dialog')).not.toBeNull();
 }finally{dom.window.close();}
});

test('team workload summary defaults off, swaps Team progress vs Tracker progress on open/minimise, and filters by click',async()=>{
 const {dom,win,getData}=create({person:'Harry',assignment:'group',trackerStatus:'any'},undefined,true,'2026-10-08T12:00:00');
 try{
  const tracker=getData().reccieTracker;
  tracker.rows=[
   {...base,sourceRow:2,group:"Jett's Group",ops:'Jett',reccied:'No'},
   {...base,sourceRow:3,dNumber:'D03120201',group:"Jett's Group",ops:'Jett',reccied:'No'},
   {...base,sourceRow:4,dNumber:'D03120202',group:"Jett's Group",ops:'Jett',reccied:'Yes'},
   {...base,sourceRow:5,dNumber:'D03120203',group:"Sarah's Group",ops:'Sarah',reccied:'No'},
   {...base,sourceRow:6,dNumber:'D03120204',group:"Harry's Group",ops:'Harry',reccied:'Yes'},
   {...base,sourceRow:7,dNumber:'D03120205',group:"Alex's Group",ops:'Alex',reccied:'No'},
   {...base,sourceRow:8,dNumber:'D03120206',group:"Alex's Group",ops:'Alex',reccied:'No'},
   {...base,sourceRow:9,dNumber:'D03120207',group:"Alex's Group",ops:'Alex',reccied:'No'}
  ];
  await flush();await flush();
  const doc=win.document;
  const toggle=doc.getElementById('show-team-workload');
  expect(toggle.checked).toBe(false);
  expect(doc.getElementById('reccie-team-breakdown').hidden).toBe(true);
  expect(doc.getElementById('reccie-tracker-progress-title').textContent).toBe('Tracker progress');

  doc.getElementById('person').value="Jett's Group";
  doc.getElementById('person').dispatchEvent(new win.Event('change'));
  toggle.checked=true;toggle.dispatchEvent(new win.Event('change'));await flush();
  expect(getData().reccieTeamWorkloadEnabled).toBe(true);
  const breakdown=doc.getElementById('reccie-team-breakdown');
  expect(breakdown.hidden).toBe(false);
  expect(doc.getElementById('reccie-tracker-progress-title').textContent).toBe('Team progress');
  expect(doc.getElementById('reccie-tracker-progress-label').textContent).toContain('2 / 8 marked Yes');
  expect(doc.getElementById('reccie-progress-remaining').textContent).toBe('');
  expect(breakdown.querySelector('.reccie-team-head-meta').textContent).toContain('6 left across 4 groups');
  expect(breakdown.querySelectorAll('.reccie-team-row')).toHaveLength(3);
  breakdown.querySelector('.reccie-team-expand').click();
  expect(breakdown.querySelectorAll('.reccie-team-row')).toHaveLength(4);
  const firstRow=breakdown.querySelector('.reccie-team-row');
  expect(firstRow.querySelector('.reccie-team-bar > span').classList.contains('is-behind')).toBe(true);
  expect(firstRow.querySelector('.reccie-team-pct').textContent).toBe('0%');
  firstRow.click();
  expect(doc.getElementById('person').value).toBe("Alex's Group");
  breakdown.querySelector('.reccie-team-head').click();
  expect(doc.getElementById('reccie-tracker-progress-title').textContent).toBe('Tracker progress');
  expect(doc.getElementById('reccie-tracker-progress-label').textContent).toContain('0 / 3 marked Yes');
 }finally{dom.window.close();}
});

test('clicking the auto-save pill opens the activity log, filters by D number, and dismisses cleanly',async()=>{
 const liveSource={type:'google',url:'https://docs.google.com/spreadsheets/d/1QxX7yZvfh75ENyvPG7xD_5ldLuoLwUsTZ6z0edkpORU/edit?gid=405487495'};
 const {dom,win,getData}=create({trackerStatus:'any'},liveSource,true);
 const notifyStorage=(changes,area)=>win.chrome.storage.onChanged.addListener.mock.calls.forEach(([fn])=>fn(changes,area));
 try{
  await flush();await flush();
  const doc=win.document,tracker=getData().reccieTracker;
  const saved=structuredClone(tracker);
  saved.rows[0].reccied='Yes';
  saved.lastAutoUpdate={at:'2026-12-07T16:40:00Z',saved:1,pending:0,error:'',eligible:1,dNumbers:['D03120200'],campaignId:'CP3G9KS'};
  notifyStorage({
   reccieTracker:{oldValue:tracker,newValue:saved},
   reccieActivityLog:{newValue:[{at:'2026-12-07T16:40:00Z',trigger:'Actualise confirm',mode:'main',month:'2026-09',campaignId:'CP3G9KS',dNumbers:['D03120200'],status:'Saved 1 Yes',tone:'green',detail:'Marked 1 D number Yes in tracker.'}]}
  },'local');await flush();

  const banner=doc.getElementById('reccies-auto-banner');
  const logPanel=doc.getElementById('reccies-activity-log');
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-complete')).toBe(true);
  expect(logPanel.hidden).toBe(true);

  banner.click();await flush();
  expect(logPanel.hidden).toBe(false);
  expect(logPanel.textContent).toContain('Against This Notice');
  expect(logPanel.textContent).toContain('D03120200');
  expect(logPanel.textContent).toContain('Actualise confirm');

  const filterBtn=logPanel.querySelector('.reccies-activity-filter');
  expect(filterBtn).not.toBeNull();
  filterBtn.click();await flush();
  expect(doc.getElementById('search').value).toBe('D03120200');
  expect(logPanel.hidden).toBe(true);

  banner.querySelector('.reccies-auto-dismiss').click();await flush();
  expect(banner.hidden).toBe(true);
  expect(logPanel.hidden).toBe(true);

  const historyBtn=doc.querySelector('.titleline #open-activity-log');
  expect(historyBtn).not.toBeNull();
  historyBtn.click();await flush();
  expect(logPanel.hidden).toBe(false);
  historyBtn.click();await flush();
  expect(logPanel.hidden).toBe(true);

  const confirmedOnly=structuredClone(saved);
  confirmedOnly.lastAutoUpdate={at:'2026-12-07T16:45:00Z',saved:0,confirmed:1,pending:0,error:'',eligible:1,dNumbers:['D03120200'],campaignId:'CP3G9KS'};
  notifyStorage({reccieTracker:{oldValue:saved,newValue:confirmedOnly}},'local');await flush();
  expect(banner.hidden).toBe(false);
  expect(banner.classList.contains('is-complete')).toBe(true);
  expect(banner.textContent).toContain('Confirmed 1 D number Yes in tracker');

  getData().reccieTeamWorkloadEnabled=true;
  doc.getElementById('show-team-workload').checked=true;
  doc.getElementById('show-team-workload').dispatchEvent(new win.Event('change'));await flush();
  const doneEl=doc.querySelector('.reccie-team-done');
  expect(doneEl).not.toBeNull();
  expect(doneEl.textContent).toContain('Done');
  expect(doneEl.classList.contains('is-celebrating')).toBe(true);
  expect(getData().reccieDoneCelebrated['2026-09:ops:harry']).toBe(true);
  doc.getElementById('show-by').dispatchEvent(new win.Event('change'));await flush();
  expect(doc.querySelector('.reccie-team-done')?.classList.contains('is-celebrating')).toBe(false);
 }finally{dom.window.close();}
});

test('first-time Done breakdown launches confetti across panel once per month and person',async()=>{
 const {dom,win,getData}=create({reccieRole:'ops',recciePerson:'Harry',reccieProgressBarsEnabled:true,reccieTeamWorkloadEnabled:false},undefined,true);
 getData().reccieTracker.rows=[
  {sourceRow:2,dNumber:'D03120200',campaignId:'CP3G9KS',campaignName:'Campaign',month:'2026-09',buyer:'Alex',ops:'Harry',group:'Direct',client:'Client',supplier:'Supplier',order:'O1',comments:'',reccied:'Yes',issue:''}
 ];
 try{
  await flush();await flush();
  const fireMock=jest.fn(async()=>({}));
  win.confetti={create:jest.fn(()=>fireMock)};
  getData().reccieTeamWorkloadEnabled=true;
  const toggle=win.document.getElementById('show-team-workload');
  toggle.checked=true;
  toggle.dispatchEvent(new win.Event('change'));
  await flush();
  expect(win.confetti.create).toHaveBeenCalledTimes(1);
  const [canvas,opts]=win.confetti.create.mock.calls[0];
  expect(canvas.className).toBe('reccie-confetti-canvas');
  expect(opts).toEqual({resize:true,useWorker:false});
  expect(fireMock).toHaveBeenCalledTimes(3);
  await flush();
  expect(win.document.querySelector('.reccie-confetti-canvas')).toBeNull();
  win.document.getElementById('show-by').dispatchEvent(new win.Event('change'));
  await flush();
  expect(win.confetti.create).toHaveBeenCalledTimes(1);
 }finally{dom.window.close();}
});

test('export controls copy campaign list and export UTF-8 BOM CSV for shown rows',async()=>{
 const {dom,win,getData}=create({reccieRole:'ops',recciePerson:'Harry'},undefined,true);
 getData().reccieTracker.rows=[
  {sourceRow:2,dNumber:'D03120200',campaignId:'CP3G9KS',campaignName:'Camp One',month:'2026-09',buyer:'Alex',ops:'Harry',group:'Direct',client:'Client A',supplier:'Supplier A',order:'O1',comments:'',reccied:'No',issue:''},
  {sourceRow:3,dNumber:'D03120201',campaignId:'CP3G9KS',campaignName:'Camp One',month:'2026-09',buyer:'Alex',ops:'Harry',group:'Direct',client:'Client A',supplier:'Supplier A',order:'O2',comments:'',reccied:'No',issue:''},
  {sourceRow:4,dNumber:'D03120202',campaignId:'CP9Z1AB',campaignName:'Camp Two',month:'2026-09',buyer:'Alex',ops:'Harry',group:'Direct',client:'Client B',supplier:'Supplier B',order:'O3',comments:'=1+1',reccied:'No',issue:''}
 ];
 try{
  await flush();await flush();
  const doc=win.document;
  const exportControls=doc.getElementById('export-controls');
  const exportBtn=doc.getElementById('export-list');
  const exportMenu=doc.getElementById('export-menu');
  expect(exportControls.hidden).toBe(false);
  expect(exportControls.closest('.reccies-results-meta')).not.toBeNull();

  const writeText=jest.fn(async()=>{});
  Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{writeText}});
  exportBtn.click();
  expect(exportMenu.hidden).toBe(false);
  expect(exportBtn.getAttribute('aria-expanded')).toBe('true');
  doc.getElementById('export-copy-list').click();
  await flush();
  expect(exportMenu.hidden).toBe(true);
  expect(writeText).toHaveBeenCalledWith('Camp One (CP3G9KS) - D03120200, D03120201\nCamp Two (CP9Z1AB) - D03120202');

  let capturedBlob=null;
  let capturedDownload='';
  win.URL.createObjectURL=jest.fn(blob=>{capturedBlob=blob;return 'blob:reccies-csv';});
  win.URL.revokeObjectURL=jest.fn();
  const origClick=win.HTMLAnchorElement.prototype.click;
  win.HTMLAnchorElement.prototype.click=function(){capturedDownload=this.download;};
  try{
   exportBtn.click();
   doc.getElementById('export-excel-file').click();
   await flush();
  }finally{
   win.HTMLAnchorElement.prototype.click=origClick;
  }
  expect(capturedDownload).toBe('reccies-2026-09.csv');
  expect(capturedBlob).not.toBeNull();
  const bytes=new Uint8Array(await capturedBlob.arrayBuffer());
  expect(Array.from(bytes.slice(0,3))).toEqual([0xEF,0xBB,0xBF]);
  const csvText=new TextDecoder().decode(bytes.slice(3));
  expect(csvText).toContain('D Number,Campaign Name,Campaign ID');
  expect(csvText).toContain('D03120200,Camp One,CP3G9KS');
  expect(csvText).toContain("'=1+1");

  doc.getElementById('search').value='NO_MATCH_999';
  doc.getElementById('search').dispatchEvent(new win.Event('input'));
  await flush();
  expect(exportControls.hidden).toBe(true);
 }finally{dom.window.close();}
});
