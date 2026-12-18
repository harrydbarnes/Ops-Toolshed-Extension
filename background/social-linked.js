// Cache ownership only. Always validate the actual line against a fresh plan.
const owners = new Map();
function failure(reason) {
    return Object.assign(Error(reason),{linkReason:reason});
}
async function checkedRead(task, label) {
    try { return await task; }
    catch (error) {
        const status = /^Prisma returned HTTP (\d{3})/.exec(error.message)?.[1];
        throw failure(label + (status ? ' (HTTP '+status+')' : error.name==='TimeoutError'?' (timed out)':''));
    }
}
const validCP = cp => /^CP[A-Z0-9]{3,20}$/.test(cp);
const validRef = ref => typeof ref === 'string' && /^P[A-Z0-9]{1,24}$/.test(ref);

export function linkedReader(root, prisma, readPlan, evidence) {
    const plans = new Map();
    const campaigns = new Map([[root.publicId,root]]);
    async function resolve(ref) {
        const key = root.agencyId + ':' + ref;
        let cp = owners.get(key)?.until > Date.now() && owners.get(key).cp;
        if (!cp) {
            const hit = await checkedRead(prisma('/campaign-service/secure/campaign/home/search/'+ref),'Search unavailable for '+ref);
            if (hit.status !== 'SUCCESSFUL' || hit.excludedPlacement !== false ||
                !validCP(hit.campaignId) || !Array.isArray(hit.matchedFields?.placementNumber) || !hit.matchedFields.placementNumber.includes(ref)) throw failure('No exact active placement match for '+ref);
            cp = hit.campaignId;
        }
        if (!root.agencyId || cp === root.publicId) throw failure(ref+' is missing from this plan');
        if (!plans.has(cp)) plans.set(cp,readPlan(cp));
        const plan = await checkedRead(plans.get(cp),'Could not read '+cp);
        if (plan.campaign.agencyId !== root.agencyId || plan.campaign.publicId !== cp) throw failure('Agency mismatch for '+cp);
        const matches = plan.bookings.filter(b=>b.placementNumber === ref);
        if (matches.length !== 1) {
            owners.delete(key);
            throw failure('No unique active line for '+ref+' in '+cp);
        }
        if (owners.size >= 500) owners.delete(owners.keys().next().value);
        owners.set(key,{cp,until:Date.now()+3600000});
        campaigns.set(cp,plan.campaign);
        return { ...matches[0], prismaId:cp };
    }
    async function combine(group, refs, origins) {
        const bookings = group.bookings.map(b=>({...b,prismaId:root.publicId}));
        const prismaOrigins = [...origins];
        const extra = refs.filter(ref=>!bookings.some(b=>b.placementNumber===ref));
        for (const ref of extra) {
            const b = await resolve(ref);
            if (b.accountId!==group.accountId || b.campaignId!==group.campaignId ||
                b.currency!==bookings[0].currency) {
                const mismatch = b.accountId!==group.accountId ? 'Meta account' :
                    b.campaignId!==group.campaignId ? 'Meta campaign ID' : 'Currency';
                throw failure(mismatch+' differs on '+ref);
            };
            bookings.push(b);
        }
        for (const cp of new Set(bookings.slice(group.bookings.length).map(b=>b.prismaId))) {
            const subset = bookings.filter(b=>b.prismaId===cp);
            const details = await evidence({...group,bookings:subset},campaigns.get(cp));
            if (!Array.isArray(details.links) || !refs.every(ref=>details.links.includes(ref)) ||
                !details.links.every(ref=>refs.includes(ref))) throw failure('Could not confirm the same links from '+cp);
            prismaOrigins.push(...details.prismaOrigins);
        }
        return { group:{...group,bookings}, evidence:{links:refs,prismaOrigins} };
    }
    return { campaigns,combine };
}

export function planLinks(result, links, force) {
    if (!Array.isArray(links) || !links.length || !links.every(validRef)) return;
    const local = new Set(result.bookings.map(b=>b.placementNumber));
    const refs = [...new Set(links)];
    const extra = refs.filter(ref=>!local.has(ref));
    if (!extra.length) return;
    const complete = local.size===result.bookings.length && [...local].every(ref=>refs.includes(ref));
    const monthlyGap = result.months?.some(r=>r.status==='Actualised' && r.meta!=null && r.actual!=null &&
        Math.abs(Math.round(r.meta*100)-Math.round(r.actual*100))>1);
    const check = force || result.findings.length || result.upweightReview || result.deliveryReview ||
        result.outsideSpend>0 || monthlyGap || result.metaBudget==null ||
        result.notes.some(n=>n.startsWith('Flight dates differ'));
    result.linkScope = {extra, state:!complete?'incomplete':check?'checking':'deferred'};
    result.warnings = result.warnings.filter(w=>!w.startsWith('Linked Prisma placement coverage') && !w.startsWith('Possible shared Meta campaign'));
    result.findings = result.findings.filter(f=>!/^Meta (spend exceeds|lifetime budget is|has spend outside|flight extends)|^Flight dates differ:/.test(f));
    result.sharedWith = [];
    if (!complete) result.warnings.push('Prisma returned inconsistent placement links. Showing this campaign only.');
    return complete && check ? refs : null;
}
