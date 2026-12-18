const { readScript } = require('./helpers/read-script');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const {
    FEATURE_SETTING_KEYS,
    initialiseFeaturesKillSwitch,
    generateUrlFromData,
    isValidDNumber,
    isValidCampaignId
} = require('../popup');
const featureSettingsRegistry = require('../feature-settings-registry');

describe('popup DOM initialization', () => {
    test('defaults the popup to Reccies, keeps myOffice Days selectable, and opens saved custom links', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        const createTab = jest.fn();
        const sendMessage = jest.fn((_message, callback) => callback({ status: 'success' }));
        const storedCustomShortcut = { name: 'Team <Hub>', url: 'https://example.com/team' };
        const disabledCustomShortcut = { name: 'Off-site tool', url: 'https://example.com/off', enabled: false };
        window.chrome = {
            runtime: {
                getManifest: () => ({ version: '1.9' }),
                getURL: file => `chrome-extension://test/${file}`,
                sendMessage,
                openOptionsPage: jest.fn()
            },
            tabs: { create: createTab },
            storage: {
                sync: {
                    get: (keys, callback) => callback(Array.isArray(keys)
                        ? {}
                        : { ...keys, popupCustomShortcuts: [storedCustomShortcut, disabledCustomShortcut] })
                },
                onChanged: { addListener: jest.fn() }
            }
        };
        window.console.log = jest.fn();
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

            expect(window.document.getElementById('recciesButton').hidden).toBe(false);
            expect(window.document.getElementById('officeHoursButton').hidden).toBe(true);
            const customButton = window.document.querySelector('[data-custom-popup-shortcut="true"]');
            expect(customButton.textContent).toBe('Team <Hub>');
            expect(window.document.querySelectorAll('[data-custom-popup-shortcut="true"]')).toHaveLength(1);
            customButton.click();
            expect(createTab).toHaveBeenCalledWith({ url: 'https://example.com/team' });

            window.document.getElementById('recciesButton').click();
            expect(sendMessage).toHaveBeenCalledWith({ action: 'openReccies', windowId: -2 }, expect.any(Function));
        } finally {
            window.close();
        }
    });

    test('handles Reccies startup and disabled states gracefully without logging console errors', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        let recciesCallback;
        const sendMessage = jest.fn((request, cb) => {
            if (request.action === 'openReccies') recciesCallback = cb;
        });
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => file, sendMessage },
            storage: { sync: { get: (keys, callback) => callback({}) } },
            windows: { WINDOW_ID_CURRENT: -2 }
        };
        window.alert = jest.fn();
        window.console.error = jest.fn();
        window.console.warn = jest.fn();
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

            window.document.getElementById('recciesButton').click();
            expect(sendMessage).toHaveBeenCalledWith({ action: 'openReccies', windowId: -2 }, expect.any(Function));

            recciesCallback({ status: 'error', code: 'FEATURES_STARTING', message: 'Ops Toolshed is starting. Reccies will be ready shortly.' });
            expect(window.console.error).not.toHaveBeenCalled();
            expect(window.alert).not.toHaveBeenCalled();

            recciesCallback({ status: 'error', code: 'FEATURES_DISABLED', message: 'Enable Ops Toolshed features to open Reccies.' });
            expect(window.console.error).not.toHaveBeenCalled();
            expect(window.console.warn).toHaveBeenCalledWith('[Popup] Reccies unavailable:', 'Enable Ops Toolshed features to open Reccies.');
            expect(window.alert).toHaveBeenCalledWith('Enable Ops Toolshed features to open Reccies.');
        } finally {
            window.close();
        }
    });

    test('renders the saved shortcut selection instead of the defaults', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => file, sendMessage: jest.fn() },
            tabs: { create: jest.fn() },
            storage: {
                sync: {
                    get: (keys, callback) => callback(Array.isArray(keys)
                        ? {}
                        : { ...keys, popupShortcuts: ['myOfficeDays'] })
                },
                onChanged: { addListener: jest.fn() }
            }
        };
        window.console.log = jest.fn();
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
            expect(window.document.getElementById('officeHoursButton').hidden).toBe(false);
            expect(window.document.getElementById('recciesButton').hidden).toBe(true);
        } finally {
            window.close();
        }
    });

    test('wires campaign and navigation actions from the real popup markup', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        const createTab = jest.fn();
        const openOptions = jest.fn();
        window.chrome = {
            runtime: {
                getManifest: () => ({ version: '1.9' }),
                getURL: file => `chrome-extension://test/${file}`,
                openOptionsPage: openOptions
            },
            tabs: { create: createTab },
            storage: {
                sync: { get: (keys, callback) => callback(Array.isArray(keys) ? {} : keys) },
                onChanged: { addListener: jest.fn() }
            }
        };
        window.console.log = jest.fn();
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

            window.document.getElementById('campaignId').value = 'CP3HFCC';
            window.document.getElementById('campaignDate').value = 'October 2026';
            window.document.getElementById('generateUrl').click();
            expect(createTab).toHaveBeenLastCalledWith({ url:
                'https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=prsm-cm-buy&campaign-id=CP3HFCC&route=actualize&mos=2026-10-01'
            });
            window.document.getElementById('prismaButton').click();
            expect(createTab).toHaveBeenLastCalledWith({ url:
                'https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=cm-dashboard&route=campaigns'
            });
            window.document.getElementById('menu-roadmap').click();
            expect(createTab).toHaveBeenLastCalledWith({ url: 'chrome-extension://test/toolshed.html' });
            window.document.getElementById('menu-settings').click();
            expect(openOptions).toHaveBeenCalledTimes(1);
            expect(window.document.getElementById('version-link').textContent).toBe('r1.9');
        } finally {
            window.close();
        }
    });

    test('shows month examples after a hover delay and dismisses them', () => {
        jest.useFakeTimers();
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => file },
            tabs: { create: jest.fn() },
            storage: { sync: { get: (keys, callback) => callback({}) }, onChanged: { addListener: jest.fn() } }
        };
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
            const input = window.document.getElementById('campaignDate');
            const tip = window.document.getElementById('campaign-month-tooltip');
            input.dispatchEvent(new window.MouseEvent('mouseenter'));
            jest.advanceTimersByTime(499);
            expect(tip.hidden).toBe(true);
            jest.advanceTimersByTime(1);
            expect(tip.hidden).toBe(false);
            expect(input.getAttribute('aria-describedby')).toBe(tip.id);
            window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
            expect(tip.hidden).toBe(true);
            expect(input.hasAttribute('aria-describedby')).toBe(false);
            input.dispatchEvent(new window.Event('focus'));
            expect(tip.hidden).toBe(false);
            input.dispatchEvent(new window.Event('blur'));
            expect(tip.hidden).toBe(true);
            input.dispatchEvent(new window.MouseEvent('mouseenter'));
            input.dispatchEvent(new window.MouseEvent('mouseleave'));
            jest.advanceTimersByTime(500);
            expect(tip.hidden).toBe(true);
        } finally { window.close(); jest.useRealTimers(); }
    });

    test('routes D and O numbers from the combined field and ignores the month', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        const sendMessage = jest.fn((message, callback) => callback({ status: 'error', message: 'test' }));
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => file, sendMessage },
            tabs: { create: jest.fn() },
            storage: { sync: { get: (keys, callback) => callback({}) }, onChanged: { addListener: jest.fn() } }
        };
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
            const input = window.document.getElementById('campaignId');
            const month = window.document.getElementById('campaignDate');
            month.value = 'invalid';
            for (const [value, expected] of [['d12345678-r1', 'D12345678'], ['o-ab123', 'O-AB123']]) {
                input.value = value;
                input.dispatchEvent(new window.Event('input'));
                expect(month.disabled).toBe(true);
                window.document.getElementById('generateUrl').click();
                expect(sendMessage).toHaveBeenLastCalledWith({ action: 'performDNumberSearch', dNumber: expected }, expect.any(Function));
            }
            input.value = 'D123';
            window.document.getElementById('generateUrl').click();
            expect(window.document.getElementById('campaignIdError').textContent).toMatch(/Invalid format/);
            input.value = 'CP3HFCC';
            input.dispatchEvent(new window.Event('input'));
            expect(month.disabled).toBe(false);
        } finally { window.close(); }
    });

    test('ignores IME composition Enter keydowns on the campaign input', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        const sendMessage = jest.fn((message, callback) => callback({ status: 'success' }));
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => file, sendMessage },
            tabs: { create: jest.fn() },
            storage: { sync: { get: (keys, callback) => callback({}) }, onChanged: { addListener: jest.fn() } }
        };
        try {
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
            const input = window.document.getElementById('campaignId');
            input.value = 'D12345678';

            input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true }));
            input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, cancelable: true }));
            expect(sendMessage).not.toHaveBeenCalled();

            input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
            expect(sendMessage).toHaveBeenCalledWith({ action: 'performDNumberSearch', dNumber: 'D12345678' }, expect.any(Function));
        } finally { window.close(); }
    });

    test('wires launcher actions while settings reads are still pending and without the feature catalogue', () => {
        const dom = new JSDOM(fs.readFileSync(path.resolve(__dirname, '../popup.html'), 'utf8'), {
            runScripts: 'outside-only', url: 'chrome-extension://test/popup.html'
        });
        const { window } = dom;
        const createTab = jest.fn();
        window.chrome = {
            runtime: { getManifest: () => ({ version: '1.9' }), getURL: file => `chrome-extension://test/${file}` },
            tabs: { create: createTab },
            storage: { sync: { get: jest.fn() } }
        };
        window.console.log = jest.fn();
        try {
            expect(window.OpsToolshedFeatureSettings).toBeUndefined();
            window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
            window.eval(readScript(path.resolve(__dirname, '../popup.js')));
            window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
            window.document.getElementById('prismaButton').click();
            expect(createTab).toHaveBeenCalledWith({ url:
                'https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=cm-dashboard&route=campaigns'
            });
            expect(window.document.getElementById('version-link').textContent).toBe('r1.9');
        } finally {
            window.close();
        }
    });

    test('initializes the campaign URL button and handles its click', () => {
        const dom = new JSDOM(`<!doctype html>
            <button id="generateUrl">Generate</button>
            <input id="campaignId"><input id="campaignDate">
            <span id="campaignIdError" class="hidden"></span>`, { runScripts: 'outside-only' });
        const { window } = dom;
        window.chrome = { ...chrome, runtime: { ...chrome.runtime, getManifest: () => ({ version: '1.9.0' }) } };
        window.OpsToolshedFeatureSettings = featureSettingsRegistry;
        window.console.log = jest.fn();
        window.eval(readScript(path.resolve(__dirname, '../popup-shortcuts.js')));
        window.eval(readScript(path.resolve(__dirname, '../popup.js')));
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

        window.document.getElementById('generateUrl').click();

        const error = window.document.getElementById('campaignIdError');
        expect(error.textContent).toBe('Please enter a Campaign ID or D/O number.');
        expect(error.classList.contains('hidden')).toBe(false);
        dom.window.close();
    });
});

describe('Features master switch', () => {
    let dom;
    let originalDocument;
    let originalWindow;

    beforeEach(() => {
        originalDocument = global.document;
        originalWindow = global.window;
        dom = new JSDOM('<!doctype html><button id="featuresKillSwitch"><span></span></button>');
        global.document = dom.window.document;
        global.window = dom.window;
        chrome.storage.sync.remove.mockClear();
    });

    afterEach(() => {
        dom.window.close();
        global.document = originalDocument;
        global.window = originalWindow;
    });

    test('uses the complete shared feature registry', () => {
        expect(FEATURE_SETTING_KEYS).toEqual(featureSettingsRegistry.KEYS);
        expect(FEATURE_SETTING_KEYS).toEqual(expect.arrayContaining([
            'approvalTrackingEnabled',
            'campaignHistoryEnabled',
            'campaignHistoryLoggingEnabled',
            'productCodeLimitWarningEnabled',
            'planToBuyRedirectEnabled',
            'timesheetReminderEnabled'
        ]));
    });

    test('turning Features off changes only the master flag', () => {
        const stored = {
            allFeaturesDisabled: false,
            campaignHistoryEnabled: false,
            customReminders: [{ id: 'one', enabled: true }]
        };
        chrome.storage.sync.get.mockImplementation((_keys, callback) => callback({ ...stored }));
        chrome.storage.sync.set.mockImplementation((values, callback) => callback?.());

        initialiseFeaturesKillSwitch();
        document.getElementById('featuresKillSwitch').click();

        expect(chrome.storage.sync.set).toHaveBeenLastCalledWith(
            { allFeaturesDisabled: true },
            expect.any(Function)
        );
        expect(chrome.storage.sync.set.mock.calls.at(-1)[0]).not.toHaveProperty('campaignHistoryEnabled');
        expect(chrome.storage.sync.set.mock.calls.at(-1)[0]).not.toHaveProperty('customReminders');
    });

    test('turning Features on migrates an old backup before removing it', () => {
        const legacyBackup = { campaignHistoryEnabled: false, statsCollectorEnabled: true };
        chrome.storage.sync.get.mockImplementation((_keys, callback) => callback({
            allFeaturesDisabled: true,
            featureKillSwitchBackup: legacyBackup
        }));
        chrome.storage.sync.set.mockImplementation((values, callback) => callback?.());

        initialiseFeaturesKillSwitch();
        document.getElementById('featuresKillSwitch').click();

        expect(chrome.storage.sync.set).toHaveBeenLastCalledWith(
            { ...legacyBackup, allFeaturesDisabled: false },
            expect.any(Function)
        );
        expect(chrome.storage.sync.remove).toHaveBeenCalledWith('featureKillSwitchBackup');
    });

    test('keeps the switch On when the Off write fails', () => {
        chrome.storage.sync.get.mockImplementation((_keys, callback) => callback({
            allFeaturesDisabled: false,
            campaignHistoryEnabled: true
        }));
        chrome.storage.sync.set.mockImplementation((_values, callback) => {
            chrome.runtime.lastError = { message: 'sync failed' };
            callback?.();
            chrome.runtime.lastError = undefined;
        });
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        initialiseFeaturesKillSwitch();
        document.getElementById('featuresKillSwitch').click();

        expect(document.querySelector('#featuresKillSwitch span').textContent).toBe('Features on');
        expect(document.getElementById('featuresKillSwitch').disabled).toBe(false);
        consoleSpy.mockRestore();
    });

    test('retains a legacy backup when restoring it fails', () => {
        chrome.storage.sync.get.mockImplementation((_keys, callback) => callback({
            allFeaturesDisabled: true,
            featureKillSwitchBackup: { campaignHistoryEnabled: false }
        }));
        chrome.storage.sync.set.mockImplementation((_values, callback) => {
            chrome.runtime.lastError = { message: 'sync failed' };
            callback?.();
            chrome.runtime.lastError = undefined;
        });
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        initialiseFeaturesKillSwitch();
        document.getElementById('featuresKillSwitch').click();

        expect(chrome.storage.sync.remove).not.toHaveBeenCalledWith('featureKillSwitchBackup');
        expect(document.querySelector('#featuresKillSwitch span').textContent).toBe('Features off');
        consoleSpy.mockRestore();
    });
});

describe('generateUrlFromData', () => {
    const campaignId = 'TEST_CAMPAIGN';

    beforeAll(() => {
        // Set a fixed date for consistent testing, e.g., '2024-07-26'
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2024-07-26T10:00:00'));
    });

    afterAll(() => {
        jest.useRealTimers();
    });

    test('should return null if campaignId is not provided', () => {
        expect(generateUrlFromData('', 'July 25')).toBeNull();
        expect(generateUrlFromData(null, 'July 25')).toBeNull();
    });

    test('should generate a URL with the current month if date string is empty', () => {
        const expectedUrl = `https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=prsm-cm-buy&campaign-id=${campaignId}&route=actualize&mos=2024-07-01`;
        expect(generateUrlFromData(campaignId, '')).toBe(expectedUrl);
    });

    test('should return null for an completely invalid date string', () => {
        expect(generateUrlFromData(campaignId, 'invalid-date')).toBeNull();
    });

    // Test various valid date formats
    test.each(['00/26', '13/26', '00/2026', '13/2026', '2026-00', '2026-13', '2026-13-15'])('rejects invalid month %s', input => {
        expect(generateUrlFromData(campaignId, input)).toBeNull();
    });

    const testCases = [
        { input: 'July 25', expected: '2025-07-01' },
        { input: '07/25', expected: '2025-07-01' },
        { input: 'July 2025', expected: '2025-07-01' },
        { input: '07/2025', expected: '2025-07-01' },
        { input: '2025-07', expected: '2025-07-01' },
        { input: '2025-07-15', expected: '2025-07-01' },
        { input: 'Aug 24', expected: '2024-08-01' },
    ];

    testCases.forEach(({ input, expected }) => {
        test(`should correctly parse date format "${input}"`, () => {
            const expectedUrl = `https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=prsm-cm-buy&campaign-id=${campaignId}&route=actualize&mos=${expected}`;
            expect(generateUrlFromData(campaignId, input)).toBe(expectedUrl);
        });
    });

    test('should handle different campaign IDs correctly', () => {
        const newCampaignId = 'ANOTHER-ID-123';
        const expectedUrl = `https://go.mediaocean.com/campaign-management/#osAppId=prsm-cm-spa&osPspId=prsm-cm-buy&campaign-id=${encodeURIComponent(newCampaignId)}&route=actualize&mos=2024-07-01`;
        expect(generateUrlFromData(newCampaignId, '')).toBe(expectedUrl);
    });
});

describe('isValidDNumber', () => {
    test('should validate correct D-Numbers', () => {
        expect(isValidDNumber('D12345678')).toBe(true);
        expect(isValidDNumber('D00000000')).toBe(true);
    });

    test('should validate correct O-Numbers', () => {
        expect(isValidDNumber('O-ABC12')).toBe(true);
        expect(isValidDNumber('O-12345')).toBe(true);
    });

    test('should reject invalid formats', () => {
        expect(isValidDNumber('D123')).toBe(false); // Too short
        expect(isValidDNumber('D123456789')).toBe(false); // Too long
        expect(isValidDNumber('X12345678')).toBe(false); // Wrong prefix
        expect(isValidDNumber('O-ABC')).toBe(false); // O-number too short
        expect(isValidDNumber('')).toBe(false); // Empty
        expect(isValidDNumber(null)).toBe(false); // Null
    });
});

describe('isValidCampaignId', () => {
    test('should validate correct Campaign IDs', () => {
        expect(isValidCampaignId('CP383ML')).toBe(true);
        expect(isValidCampaignId('c123456')).toBe(true);
        expect(isValidCampaignId('Caaaaaa')).toBe(true);
    });

    test('should reject invalid formats', () => {
        expect(isValidCampaignId('CP383M')).toBe(false); // Too short
        expect(isValidCampaignId('CP383MLX')).toBe(false); // Too long
        expect(isValidCampaignId('XP383ML')).toBe(false); // Wrong prefix
        expect(isValidCampaignId('')).toBe(false); // Empty
        expect(isValidCampaignId(null)).toBe(false); // Null
    });
});
