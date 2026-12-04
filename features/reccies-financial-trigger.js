(function(){
    'use strict';
    if(window.opsReccieFinancialTrigger)return;window.opsReccieFinancialTrigger=true;
    const candidates=new Map(),changes=new Map(),pending=new Set();let observer=null,scanTimer=null;
    const active=()=>window.opsToolshedExtensionState?.isActive();
    const context=()=>{const p=new URLSearchParams(location.hash.slice(1));return {campaignId:p.get('campaign-id'),month:p.get('mos')?.slice(0,7),actualise:p.get('ptb-ctx')==='actualize'};};
    function visibleRows(){
        const ctx=context();if(!ctx.actualise||!/^20\d\d-(0[1-9]|1[0-2])$/.test(ctx.month||''))return [];
        return [...document.querySelectorAll('#grid-container_hot button.ok-to-pay-buy[data-row-status-value]')].map(button=>{
            const cell=button.closest('td[id^="okToPay-"]'),rowKey=cell?.id.slice('okToPay-'.length);
            if(!/^\d+$/.test(rowKey||''))return null;
            const grid=button.closest('#grid-container_hot');
            const placementId=(button.closest('tr')?.querySelector(`[id="placementNumber-${rowKey}"]`)||grid?.querySelector(`.ht_clone_left [id="placementNumber-${rowKey}"]`))?.textContent.trim(),value=button.getAttribute('data-row-status-value');
            return /^P[A-Z0-9]{3,20}$/.test(placementId||'')&&['0','1'].includes(value)?{...ctx,placementId,value}:null;
        }).filter(Boolean);
    }
    const key=row=>`${row.campaignId}/${row.month}/${row.placementId}`;
    function scan(){
        scanTimer=null;if(!active())return;
        for(const row of visibleRows()){
            const id=key(row),before=candidates.get(id);if(!before)continue;
            if(before.value===row.value)changes.delete(id);
            else changes.set(id,{...row,before:before.value});
        }
    }
    function queueScan(){if(scanTimer===null)scanTimer=setTimeout(scan,0);}
    function captureBefore(){
        for(const row of visibleRows()){const id=key(row);if(!candidates.has(id)&&candidates.size<1000)candidates.set(id,row);}
        observer?.disconnect();const grid=document.getElementById('grid-container_hot');
        if(grid){observer=new MutationObserver(queueScan);observer.observe(grid,{childList:true,subtree:true,attributes:true,attributeFilter:['data-row-status-value']});}
    }
    function handleAction(event){
        if(!event.isTrusted||!active()||!context().actualise)return;
        if(event.type==='keydown'&&!['Enter',' '].includes(event.key))return;
        const path=event.composedPath();
        if(path.some(node=>node?.matches?.('td[id^="okToPay-"],td[id^="payableActualCost"],td[id^="payableActualUnits"],td[id^="actualizationIsActualized"]'))){captureBefore();return;}
        const confirm=path.find(node=>node?.id==='confirm-button');
        if(!confirm||confirm.matches('.mo-btn-disabled,[disabled],[aria-disabled="true"]'))return;
        const modal=confirm.closest('.buyConfirmationDialogModal');
        if(!modal?.querySelector('#BuyConfirmationDialog-header-title')?.textContent.startsWith('Confirm financial update'))return;
        scan();const ctx=context(),eligible=new Set();
        for(const row of modal.querySelectorAll('.detailRow')){
            if(row.querySelector('.not-ready-buys')||/no changes since/i.test(row.textContent))continue;
            const cells=row.querySelectorAll('.mo-flex-table-cell'),id=cells[3]?.textContent.trim(),date=cells[1]?.textContent.trim().match(/^(\d{2})\/(\d{2})\/(20\d{2})$/);
            if(/^P[A-Z0-9]{3,20}$/.test(id||'')&&date)eligible.add(`${date[3]}-${date[2]}/${id}`);
        }
        const groups=new Map();
        for(const [id,row]of changes){
            if(row.campaignId!==ctx.campaignId||pending.has(id)||!eligible.has(`${row.month}/${row.placementId}`))continue;
            if(!groups.has(row.month))groups.set(row.month,[]);groups.get(row.month).push(row.placementId);
        }
        if(groups.size){
            const selected=[...changes].filter(([id,row])=>!pending.has(id)&&row.campaignId===ctx.campaignId&&groups.get(row.month)?.includes(row.placementId));
            selected.forEach(([id])=>pending.add(id));
            chrome.runtime.sendMessage({action:'reccieFinancialUpdate',changes:[...groups].map(([month,placementIds])=>({month,placementIds}))}).then(result=>{
                if(result?.status==='success'&&result.scheduled!==false)for(const [id,row]of selected){if(changes.get(id)===row){candidates.set(id,row);changes.delete(id);}}
            }).catch(()=>{}).finally(()=>selected.forEach(([id])=>pending.delete(id)));
        }
    }
    document.addEventListener('click',handleAction,true);
    document.addEventListener('keydown',handleAction,true);
    window.addEventListener('message',event=>{
        if(event.source!==window||event.origin!==window.location.origin||!active())return;
        if(event.data?.source!=='ops-toolshed-actualise-month-bridge'||event.data?.type!=='ops-toolshed-actualise-reccie-records')return;
        const detail=event.data.detail;if(!detail||typeof detail!=='object')return;
        chrome.runtime?.sendMessage?.({action:'recciePassiveActualise',...detail}).catch(()=>{});
    });
    window.opsToolshedExtensionState?.subscribe?.(enabled=>{if(!enabled){observer?.disconnect();candidates.clear();changes.clear();if(scanTimer!==null)clearTimeout(scanTimer);scanTimer=null;}});
    window.addEventListener('hashchange',()=>{observer?.disconnect();});
})();
