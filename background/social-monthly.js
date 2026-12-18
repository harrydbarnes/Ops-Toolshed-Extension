import { buildReccieQuery } from './reccie-query.js';

function placementRows(data, month) {
    if (data.status != null && data.status !== 0) throw Error('Actualise unavailable');
    const rows = new Map();
    function visit(node) {
        if (node.nodes?.length) return node.nodes.forEach(visit);
        const f = Object.fromEntries((node.fields || []).map(field => [field.id, field.value]));
        if (!f.placementNumber || String(f.month).slice(0,7) !== month) return;
        const key = String(f.placementNumber);
        rows.set(key, rows.has(key) ? null : f);
    }
    data.nodes.forEach(visit);
    return rows;
}

function periods(booking) {
    const months = [];
    let cursor = new Date(booking.start.slice(0,7)+'-01T00:00:00Z');
    while (cursor.toISOString().slice(0,7) <= booking.end.slice(0,7)) {
        months.push(cursor.toISOString().slice(0,7));
        if (months.length > 60) throw Error('Long flight');
        cursor.setUTCMonth(cursor.getUTCMonth()+1);
    }
    return months;
}

export function monthlyReader(campaign, prisma, known, owners = new Map()) {
    const cache = new Map();
    async function read(month, cp) {
        const owner = cp ? owners.get(cp) : campaign;
        if (!owner) return new Map();
        const key = owner.id + ':' + month;
        if (!cache.has(key)) {
            cache.set(key, prisma('/campaign-service/secure/campaign/'+owner.id+'/queryservice/mediaplan/hybrid/actualize',
                {method:'PUT',body:JSON.stringify(buildReccieQuery(month))})
                .then(data => placementRows(data,month)).catch(() => new Map()));
        }
        return cache.get(key);
    }
    return async (result, daily) => {
        const links = result.linkScope ? [] : Object.entries(known).filter(([cp,r]) => cp !== campaign.publicId && /^CP[A-Z0-9]+$/.test(cp) &&
            r.agencyId === campaign.agencyId && (r.latestPrisma?.bookings || [...(r.results||[]),...(r.linkFailures||[])]).some(item =>
                item.accountId === result.accountId && item.campaignId === result.campaignId)).map(([cp])=>cp);
        result.sharedWith = links;
        if (links.length) {
            result.warnings.push('Possible shared Meta campaign with '+links.join(', ')+'. Check the combined bookings first.');
            result.findings = result.findings.filter(s=>!/^Meta (spend exceeds|lifetime budget is|has spend outside|flight extends)/.test(s));
        }
        const byMonth = new Map();
        for (const b of result.bookings) for (const month of periods(b)) {
            if (!byMonth.has(month)) byMonth.set(month,[]);
            byMonth.get(month).push(b);
        }
        const spend = new Map();
        for (const day of daily) {
            const month = day.date_start.slice(0,7);
            spend.set(month,(spend.get(month)||0)+Math.round(Number(day.spend)*100));
            if (Number(day.spend)>0 && !byMonth.has(month)) byMonth.set(month,[]);
        }
        const rows = [];
        for (const month of [...byMonth.keys()].sort()) {
            const bookings = byMonth.get(month);
            const grids = new Map();
            for (const cp of new Set(bookings.map(b=>b.prismaId))) grids.set(cp, await read(month,cp));
            const placements = bookings.map(b=>{
                const f = grids.get(b.prismaId).get(b.placementNumber);
                const amount = f?.payableActualCost;
                const valid = f && (!f.supplierCurrencyCode || f.supplierCurrencyCode===b.currency) &&
                    (typeof amount==='number'||typeof amount==='string' && /^-?\d+(\.\d+)?$/.test(amount)) && Number.isFinite(Number(amount));
                const flag = String(f?.actualizationIsActualized).toLowerCase();
                return {prismaId:b.prismaId,number:b.placementNumber,actual:valid?Number(amount):null,
                    status:['true','1','yes','y'].includes(flag)?'Actualised':['false','0','no','n'].includes(flag)?'Pending':'Unverified'};
            });
            const status = !placements.length?'Outside booking':placements.some(p=>p.status==='Pending')?'Pending':
                placements.every(p=>p.status==='Actualised')?'Actualised':'Unverified';
            const actual = placements.length && placements.every(p=>p.actual!=null)?placements.reduce((n,p)=>n+Math.round(p.actual*100),0)/100:null;
            const meta = spend.has(month)?spend.get(month)/100:null;
            const delta = actual!=null && meta!=null && status==='Actualised' && !links.length && result.coverage &&
                result.prismaCurrency===result.currency && ['GBP','USD','EUR','AUD','CAD','NZD'].includes(result.currency)
                ? Math.round(meta*100)-Math.round(actual*100):null;
            rows.push({month,placements,status,actual,meta,delta});
            if (Math.abs(delta)>1) result.findings.push('Monthly spend '+month+' · Meta '+result.currency+' '+(Math.abs(delta)/100).toFixed(2)+(delta>0?' above':' below')+' Prisma actual.');
        }
        result.months = rows;
    };
}
