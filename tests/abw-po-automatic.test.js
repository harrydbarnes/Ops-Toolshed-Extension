const { checkAutomaticPo, pollAutomaticPoChecks, retryPoWhenPrismaReady, startAutomaticPoPolling, stopAutomaticPoWatch } = require('../background/abw-po-automatic');

const booking = {
    client: 'CW7', product: '3', po: '61507', start: '01/10/2026', end: '31/12/2026',
    total: '105 000', plan: '101 631,7',
};
const row = {
    mediaCode: 'D', clientCode: 'CW7', productCode: '3', reference: '0000061507',
    status: 'Approved', startDate: '2026-10-01', endDate: '2026-12-31', currencyCode: 'GBP', amount: 105000,
};

test('automatically checks a normalized booking and its padded PO', async () => {
    const fetchRows = jest.fn().mockResolvedValue({ ok: true, json: async () => [row] });
    await expect(checkAutomaticPo(booking, 'context', fetchRows)).resolves.toBe('checked');
    expect(JSON.parse(fetchRows.mock.calls[0][1].body)).toEqual({
        clientBusinessKey: 'UK|A1|D|CW7', mediaCode: 'D', productCode: '3', startDate: '2026-10-01', endDate: '2026-12-31',
    });
    fetchRows.mockResolvedValueOnce({ ok: true, json: async () => [{ ...row, amount: 101631 }] });
    await expect(checkAutomaticPo(booking, 'context', fetchRows)).resolves.toBe('review');
});

test('returns sign-in or incomplete input states without opening a tab', async () => {
    const fetchRows = jest.fn().mockResolvedValue({ ok: false, status: 403 });
    await expect(checkAutomaticPo(booking, undefined, fetchRows)).resolves.toBe('signin');
    await expect(checkAutomaticPo({ ...booking, plan: '' }, 'context', fetchRows)).resolves.toBe('unavailable');
    expect(fetchRows).not.toHaveBeenCalled();
    await expect(checkAutomaticPo(booking, 'context', fetchRows)).resolves.toBe('signin');
});

test('checks client-wide allocations with or without a briefed product', async () => {
    const clientWide = { ...row, productCode: null };
    const fetchRows = jest.fn().mockResolvedValue({ ok: true, json: async () => [clientWide] });
    await expect(checkAutomaticPo({ ...booking, product: '' }, 'context', fetchRows)).resolves.toBe('checked');
    expect(JSON.parse(fetchRows.mock.calls[0][1].body).productCode).toBe('');
    fetchRows.mockResolvedValueOnce({ ok: true, json: async () => [] });
    await expect(checkAutomaticPo(booking, 'context', fetchRows)).resolves.toBe('checked');
    expect(JSON.parse(fetchRows.mock.calls.at(-1)[1].body).productCode).toBe('');
});

test('returns the job verdict through the native host without opening a tab', async () => {
    const previousChrome = global.chrome;
    const previousFetch = global.fetch;
    const native = jest.fn()
        .mockResolvedValueOnce({ jobs: [{ id: 'test-job', booking }] })
        .mockResolvedValueOnce({ ok: true });
    const create = jest.fn();
    global.chrome = {
        runtime: { sendNativeMessage: native },
        tabs: {
            query: jest.fn().mockResolvedValue([{ url: 'https://go.mediaocean.com/campaign-management/?_ctx=test-context' }]),
            create,
        },
    };
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [row] });
    try {
        await pollAutomaticPoChecks();
        expect(native.mock.calls).toEqual([
            ['net.insidemedia.abw.po_check', { action: 'poll', poProgress: true }],
            ['net.insidemedia.abw.po_check', { action: 'complete', id: 'test-job', status: 'checked' }],
        ]);
        expect(create).not.toHaveBeenCalled();
    } finally {
        global.chrome = previousChrome;
        global.fetch = previousFetch;
    }
});

test('dispatches financeJobs through the native host', async () => {
    const previousChrome = global.chrome;
    const native = jest.fn()
        .mockResolvedValueOnce({
            jobs: [],
            financeJobs: [{ id: 'fin-1', kind: 'prisma_orders_sync', payload: { includeAccepted: true } }],
        })
        .mockResolvedValueOnce({ ok: true });
    global.chrome = {
        runtime: { sendNativeMessage: native },
        tabs: {
            query: jest.fn().mockResolvedValue([
                { id: 42, url: 'https://go.mediaocean.com/campaign-management/?_ctx=test-context#ptb-ctx=orderSummary&showOrders=true' },
            ]),
        },
        scripting: {
            executeScript: jest.fn().mockResolvedValue([
                { result: { orders: [{ orderVer: 'O-D35356S-R1', status: 'ACCEPTED', orderTotal: 1200 }] } },
            ]),
        },
    };
    try {
        await pollAutomaticPoChecks();
        expect(native).toHaveBeenNthCalledWith(2, 'net.insidemedia.abw.po_check', {
            action: 'complete_finance',
            id: 'fin-1',
            result: {
                ok: true,
                orders: [{ orderVer: 'O-D35356S-R1', status: 'ACCEPTED', orderTotal: 1200 }],
                context: 'test-context',
            },
        });
    } finally {
        global.chrome = previousChrome;
    }
});

test('tries the signed-in tab before prompting to sign in after a worker authentication response', async () => {
    const fetchRows = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const fromTab = jest.fn().mockResolvedValue([row]);
    await expect(checkAutomaticPo(booking, 'context', fetchRows, fromTab)).resolves.toBe('checked');
    expect(fromTab).toHaveBeenCalledTimes(1);
});

test('waits for Prisma context and retries the same job as soon as its tab becomes ready', async () => {
    const originalChrome = global.chrome;
    const originalFetch = global.fetch;
    const job = { id: 'parked-booking', booking };
    const native = jest.fn(async (_host, request) => request.action === 'poll'
        ? { jobs: [job], poProgress: true } : { ok: true });
    const tabs = jest.fn().mockResolvedValue([]);
    global.chrome = { runtime: { sendNativeMessage: native }, tabs: { query: tabs } };
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [row] });
    try {
        await pollAutomaticPoChecks();
        expect(native.mock.calls.map(([, request]) => request.status)).toEqual([undefined, 'needs_prisma']);
        expect(global.fetch).not.toHaveBeenCalled();
        const tab = { url: 'https://go.mediaocean.com/campaign-management/?_ctx=new-session' };
        tabs.mockResolvedValue([tab]);
        retryPoWhenPrismaReady(tab);
        await new Promise(resolve => setImmediate(resolve));
        expect(native.mock.calls.map(([, request]) => request.status))
            .toEqual([undefined, 'needs_prisma', undefined, 'checking', 'checked']);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
        global.chrome = originalChrome;
        global.fetch = originalFetch;
    }
});

test('a native wake polls immediately and the Chrome alarm remains available', async () => {
    const originalChrome = global.chrome;
    let receive;
    const port = {
        onMessage: { addListener: callback => { receive = callback; } },
        onDisconnect: { addListener: jest.fn() },
        postMessage: jest.fn(),
        disconnect: jest.fn(),
    };
    const native = jest.fn().mockResolvedValue({ jobs: [] });
    global.chrome = {
        runtime: { connectNative: jest.fn().mockReturnValue(port), sendNativeMessage: native },
        alarms: { get: jest.fn(), create: jest.fn() },
    };
    try {
        await startAutomaticPoPolling();
        expect(global.chrome.alarms.create).toHaveBeenCalledWith(expect.any(String), { periodInMinutes: 0.5 });
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ action: 'watch' }));
        receive({ watch: true, changed: true });
        await new Promise(resolve => setImmediate(resolve));
        expect(native).toHaveBeenCalledTimes(2);
        expect(port.postMessage).toHaveBeenCalledTimes(2);
    } finally {
        stopAutomaticPoWatch();
        global.chrome = originalChrome;
    }
});

test('retries a denied context after the same Prisma tab finishes signing in', async () => {
    const originalChrome = global.chrome;
    const originalFetch = global.fetch;
    const job = { id: 'denied-booking', booking };
    const tab = { url: 'https://go.mediaocean.com/campaign-management/?_ctx=same-session' };
    const native = jest.fn(async (_host, request) => request.action === 'poll'
        ? { jobs: [job], poProgress: true } : { ok: true });
    global.chrome = { runtime: { sendNativeMessage: native }, tabs: { query: async () => [tab] } };
    global.fetch = jest.fn()
        .mockResolvedValueOnce({ ok: false, status: 401 })
        .mockResolvedValueOnce({ ok: true, json: async () => [row] });
    try {
        await pollAutomaticPoChecks();
        await pollAutomaticPoChecks();
        expect(global.fetch).toHaveBeenCalledTimes(1);
        retryPoWhenPrismaReady(tab, true);
        await new Promise(resolve => setImmediate(resolve));
        expect(native.mock.calls.map(([, request]) => request.status).filter(Boolean))
            .toEqual(['checking', 'signin', 'checking', 'checked']);
    } finally {
        global.chrome = originalChrome;
        global.fetch = originalFetch;
    }
});

test('retries when Prisma finishes navigating while a check is in flight', async () => {
    const previousChrome = global.chrome;
    const previousFetch = global.fetch;
    const job = { id: 'signin-during-lookup', booking };
    const tab = { url: 'https://go.mediaocean.com/campaign-management/?_ctx=test-context' };
    const native = jest.fn(async (_host, request) => request.action === 'poll'
        ? { jobs: [job], poProgress: true } : { ok: true });
    let resolveFirstLookup;
    let notifyStarted;
    const started = new Promise(resolve => { notifyStarted = resolve; });
    global.chrome = { runtime: { sendNativeMessage: native }, tabs: { query: async () => [tab] } };
    global.fetch = jest.fn().mockImplementationOnce(() => new Promise(resolve => {
        resolveFirstLookup = resolve;
        notifyStarted();
    })).mockResolvedValueOnce({ ok: true, json: async () => [row] });
    try {
        const checking = pollAutomaticPoChecks();
        await started;
        retryPoWhenPrismaReady(tab, true);
        resolveFirstLookup({ ok: false, status: 401 });
        await checking;
        await new Promise(resolve => setImmediate(resolve));
        const verdicts = native.mock.calls.map(([, request]) => request.status).filter(Boolean);
        expect(verdicts).toEqual(['checking', 'signin', 'checking', 'checked']);
    } finally {
        global.chrome = previousChrome;
        global.fetch = previousFetch;
    }
});

test('uses MX whole pounds without hiding a genuine plan shortfall', async () => {
    const lookup = async () => ({ ok: true, json: async () => [{ ...row, amount: 14044 }] });
    await expect(checkAutomaticPo({ ...booking, total: '14044.76', plan: '14044.76' }, 'context', lookup)).resolves.toBe('checked');
    await expect(checkAutomaticPo({ ...booking, total: '14044.76', plan: '29044.76' }, 'context', lookup)).resolves.toBe('review');
});

test('accepts headroom for distinct campaigns on the same shared PO allocation', async () => {
    const shared = [{ ...row, amount: 200000, estimateCode: '108' }, { ...row, amount: 200000, estimateCode: '118' }];
    const check = rows => checkAutomaticPo({ ...booking, total: '11445', plan: '11445' }, 'context',
        async () => ({ ok: true, json: async () => rows }));
    await expect(check(shared)).resolves.toBe('checked');
    await expect(check([shared[0], shared[0]])).resolves.toBe('review');
    await expect(check(shared.map(entry => ({ ...entry, status: 'Pending' })))).resolves.toBe('review');
});

test('dispatches inline watch jobs and reuses a persistent RPC port without extra poll spawns', async () => {
    const previousChrome = global.chrome;
    const previousFetch = global.fetch;
    const job = { id: 'inline-watch-job', booking };
    const tab = { url: 'https://go.mediaocean.com/campaign-management/?_ctx=test-context' };
    const ports = [];
    const sendNativeMessage = jest.fn();
    const makePort = () => {
        const messageListeners = [];
        const disconnectListeners = [];
        const port = {
            posted: [],
            onMessage: { addListener: fn => messageListeners.push(fn) },
            onDisconnect: { addListener: fn => disconnectListeners.push(fn) },
            postMessage: jest.fn(msg => {
                port.posted.push(msg);
                if (ports.indexOf(port) === 1) {
                    queueMicrotask(() => messageListeners.forEach(fn => fn({ ok: true })));
                }
            }),
            emitMessage: msg => messageListeners.forEach(fn => fn(msg)),
            disconnect: jest.fn(),
        };
        ports.push(port);
        return port;
    };
    const { startAutomaticPoPolling, stopAutomaticPoWatch } = await import('../background/abw-po-automatic.js');
    global.chrome = {
        alarms: { get: async () => ({ name: 'abw-automatic-po-check' }) },
        runtime: { connectNative: jest.fn(makePort), sendNativeMessage },
        tabs: { query: async () => [tab] },
    };
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => [row] }));
    try {
        await startAutomaticPoPolling();
        // Initial watch opens ports[0]; initial poll before rpc ack uses sendNativeMessage.
        expect(ports.length).toBe(1);
        ports[0].emitMessage({ watch: true, changed: true, rpc: true, jobs: [job], poProgress: true });
        await new Promise(resolve => setTimeout(resolve, 10));
        // rpcPort (ports[1]) is opened once and reused for both progress and complete.
        expect(ports.length).toBe(2);
        expect(sendNativeMessage).toHaveBeenCalledTimes(1);
        expect(ports[0].posted[0]).toEqual({ action: 'watch', includeJobs: true, poProgress: true });
        expect(ports[1].posted.map(msg => [msg.action, msg.status]).filter(([, s]) => s))
            .toEqual([['progress', 'checking'], ['complete', 'checked']]);
    } finally {
        stopAutomaticPoWatch();
        global.chrome = previousChrome;
        global.fetch = previousFetch;
    }
});
