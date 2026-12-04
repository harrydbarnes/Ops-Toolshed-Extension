(() => {
    const cents = value => Math.round(Number(value) * 100);
    const productCode = row => String(row.productCode ?? '').trim().toUpperCase();
    const allocationKey = row => JSON.stringify([
        row.serial, row.startDate, row.endDate, row.amount, row.currencyCode, row.status, row.isMultiline, row.name, productCode(row),
    ]);
    function compareAmounts(amount, booking) {
        const mx = cents(amount);
        const total = cents(booking.total);
        const plan = cents(booking.plan);
        const sameReportedPounds = value => Number.isInteger(amount) && Math.trunc(value / 100) * 100 === mx;
        return {
            difference: mx - total,
            room: mx - plan,
            totalMatches: mx === total || sameReportedPounds(total),
            planCovered: mx >= plan || sameReportedPounds(plan),
        };
    }

    const lookupBody = ({ media, client, product, start, end }) => JSON.stringify({
        clientBusinessKey: ['UK', 'A1', media, client].join('|'),
        mediaCode: media,
        productCode: product || '',
        startDate: start,
        endDate: end,
    });

    function compare(rows, booking) {
        const { media, client, product, po } = booking;
        const candidates = rows.filter(row => row && row.mediaCode === media && row.clientCode === client);
        let matches = candidates.filter(row => String(row.reference) === po);
        let alternateReference;
        if (!matches.length && /^\d{1,10}$/.test(po)) {
            const variant = po.length === 10 ? po.replace(/^0+(?=\d)/, '') : po.padStart(10, '0');
            if (variant !== po) {
                matches = candidates.filter(row => String(row.reference) === variant);
                if (matches.length) alternateReference = variant;
            }
        }

        const anyProduct = matches.some(row => !productCode(row));
        const allowedProducts = [...new Set(matches.map(productCode).filter(Boolean))].sort();
        const eligible = matches.filter(row => !productCode(row) || productCode(row) === product);
        const issues = new Set();
        if (!matches.length) issues.add('PO not found for the booking codes and dates');
        else if (!eligible.length) issues.add(product ? 'Briefed product is outside the PO allocation' : 'Choose a product from the PO allocation');
        if (eligible.length) matches = eligible;
        const campaignCodes = new Map();
        for (const row of matches) {
            const code = String(row.estimateCode ?? '').trim();
            if (!code) continue;
            const key = allocationKey(row);
            if (!campaignCodes.has(key)) campaignCodes.set(key, new Set());
            campaignCodes.get(key).add(code);
        }
        const sharedAllocations = new Set([...campaignCodes].filter(([, codes]) => codes.size > 1).map(([key]) => key));
        const shared = matches.some(row => sharedAllocations.has(allocationKey(row)));
        for (const row of matches) {
            if (!/^approved$/i.test(row.status)) issues.add('PO approval is unverified');
            if (row.isMultiline) issues.add('Verify the applicable allocation line in MX');
            if (!row.startDate || !row.endDate || row.startDate > booking.start || row.endDate < booking.end) {
                issues.add('PO date coverage is unverified or incomplete');
            }
            if (row.currencyCode !== 'GBP' || !Number.isFinite(row.amount)) {
                issues.add('MX amount or currency cannot be compared');
            } else {
                const amounts = compareAmounts(row.amount, booking);
                const sharedAllocation = sharedAllocations.has(allocationKey(row));
                if (!amounts.totalMatches && !(sharedAllocation && amounts.difference > 0)) {
                    issues.add('MX amount differs from the Wrike PO total');
                }
                if (!amounts.planCovered) issues.add('Media plan exceeds the MX amount');
            }
        }
        return { matches, alternateReference, anyProduct, allowedProducts, productEligible: eligible.length > 0, shared, status: issues.size ? 'review' : 'checked', issues: [...issues] };
    }

    globalThis.abwPoVerdict = { allocationKey, compare, compareAmounts, lookupBody, productCode };
})();
