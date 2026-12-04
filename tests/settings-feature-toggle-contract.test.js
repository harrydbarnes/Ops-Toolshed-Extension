const fs = require('fs');
const { readScript } = require('./helpers/read-script');
const path = require('path');
const { JSDOM } = require('jsdom');
const { FEATURE_SETTINGS_DEFAULTS } = require('../settings');

const settingsHtml = fs.readFileSync(path.resolve(__dirname, '../settings.html'), 'utf8');
const settingsScript = readScript(path.resolve(__dirname, '../settings.js'));
const popupShortcutScript = readScript(path.resolve(__dirname, '../popup-shortcuts.js'));
const utilsScript = readScript(path.resolve(__dirname, '../utils.js'));
const registryScript = readScript(path.resolve(__dirname, '../feature-settings-registry.js'));

const FEATURE_TOGGLE_KEYS = {
    abwFinanceSyncToggle: 'abwFinanceSyncEnabled',
    legacyPrismaRedirectToggle: 'legacyPrismaRedirectEnabled',
    logoToggle: 'logoReplaceEnabled',
    appLearnReplaceToggle: 'appLearnReplaceEnabled',
    bannerUsernameToggle: 'bannerUsernameEnabled',
    appSwitcherToggleToggle: 'appSwitcherToggleEnabled',
    loadingFactsToggle: 'loadingFactsEnabled',
    helpGuidesToggle: 'helpGuidesEnabled',
    prismaLoginAssistantToggle: 'prismaLoginAssistantEnabled',
    countPlacementsSelectedToggle: 'countPlacementsSelectedEnabled',
    approverSidebarEnhancementsToggle: 'approverSidebarEnhancementsEnabled',
    approverSubmittedRecipientDisplayToggle: 'approverSubmittedRecipientDisplayEnabled',
    approvalTrackingToggle: 'approvalTrackingEnabled',
    approvalBannerIndicatorToggle: 'approvalBannerIndicatorEnabled',
    approvalToastNotificationToggle: 'approvalToastNotificationEnabled',
    actualiseBulkExportToggle: 'actualiseBulkExportEnabled',
    campaignTabTitleToggle: 'campaignTabTitleEnabled',
    planToBuyRedirectToggle: 'planToBuyRedirectEnabled',
    ordersShortcutToggle: 'ordersShortcutEnabled',
    actualiseShortcutToggle: 'actualiseShortcutEnabled',
    actualiseNavbarToggle: 'actualiseNavbarEnabled',
    campaignHistoryToggle: 'campaignHistoryEnabled',
    campaignHistoryLoggingToggle: 'campaignHistoryLoggingEnabled',
    actualiseMonthAssuranceToggle: 'actualiseMonthAssuranceEnabled',
    quickCampaignActionsToggle: 'quickCampaignActionsEnabled',
    campaignNameQuickCopyToggle: 'campaignNameQuickCopyEnabled',
    campaignHeaderQuickCopyToggle: 'campaignHeaderQuickCopyEnabled',
    campaignDateShortcutToggle: 'campaignDateShortcutEnabled',
    orderIdCopyToggle: 'orderIdCopyEnabled',
    maxCampaignBudgetToggle: 'maxCampaignBudgetEnabled',
    swapAccountsToggle: 'swapAccountsEnabled',
    autoCopyUrlToggle: 'autoCopyUrlEnabled',
    addCampaignShortcutToggle: 'addCampaignShortcutEnabled',
    hidingSectionsToggle: 'hidingSectionsEnabled',
    automateFormFieldsToggle: 'automateFormFieldsEnabled',
    rememberAccountSwitchUrlToggle: 'rememberAccountSwitchUrlEnabled',
    approverWidgetPlacementToggle: 'approverWidgetPlacementEnabled',
    dstAssuranceToggle: 'dstAssuranceEnabled',
    budgetWidgetOptimisedToggle: 'budgetWidgetOptimisedEnabled',
    productCodeLimitWarningToggle: 'productCodeLimitWarningEnabled',
    campaignPoAutofillToggle: 'campaignPoAutofillEnabled',
    newOrderUiOptimisationToggle: 'newOrderUiOptimisationEnabled',
    seeCommentsOnLockedBuysToggle: 'alwaysShowCommentsEnabled',
    gmiChatShortcutToggle: 'gmiChatShortcutEnabled',
    fontSizeToggle: 'fontSizeToggleEnabled',
    resizableChatToggle: 'resizableChatToggleEnabled',
    moeChatMediaAutoSelectToggle: 'moeChatMediaAutoSelectEnabled',
    blockAppLearnPopupsToggle: 'blockAppLearnPopupsEnabled',
    actualiseScrollRestoreToggle: 'actualiseScrollRestoreEnabled',
    orderGridScrollSyncToggle: 'orderGridScrollSyncEnabled',
    statsCollectorToggle: 'statsCollectorEnabled',
    diagnosticsModeToggle: 'diagnosticsModeEnabled'
};

function readStorage(store, keys) {
    if (Array.isArray(keys)) {
        return Object.fromEntries(keys.filter(key => key in store).map(key => [key, store[key]]));
    }
    if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
    if (keys && typeof keys === 'object') return { ...keys, ...store };
    return { ...store };
}

async function createSettingsPage(ignoredProductCodes = [], initialSyncSettings = {}, initialLocalSettings = {}) {
    const dom = new JSDOM(settingsHtml, {
        url: 'chrome-extension://test/settings.html#features',
        runScripts: 'outside-only'
    });
    const { window } = dom;
    const syncStore = { ...FEATURE_SETTINGS_DEFAULTS, ...initialSyncSettings };
    let diagnosticsState = false;
    const localStore = {
        ...(ignoredProductCodes.length ? { productCodeLimitWarningIgnored: [...ignoredProductCodes] } : {}),
        ...initialLocalSettings
    };

    window.chrome = {
        runtime: {
            id: 'test-extension',
            lastError: null,
            getURL: value => `chrome-extension://test/${value}`,
            onMessage: { addListener: jest.fn() },
            sendMessage: jest.fn(async request => {
                if (request?.action === 'GET_DIAGNOSTIC_REPORT') {
                    return {
                        status: 'success',
                        report: {
                            active: diagnosticsState,
                            expiresAt: diagnosticsState ? '2026-09-11T10:00:00.000Z' : null,
                            events: []
                        }
                    };
                }
                if (request?.action === 'SET_DIAGNOSTICS_MODE') {
                    diagnosticsState = request.enabled === true;
                    return {
                        status: 'success',
                        enabled: diagnosticsState,
                        expiresAt: diagnosticsState ? '2026-09-11T10:00:00.000Z' : null
                    };
                }
                return { status: 'success' };
            })
        },
        storage: {
            sync: {
                get: jest.fn((keys, callback) => {
                    const result = readStorage(syncStore, keys);
                    callback?.(result);
                    return Promise.resolve(result);
                }),
                set: jest.fn((values, callback) => {
                    Object.assign(syncStore, values);
                    callback?.();
                    return Promise.resolve();
                })
            },
            local: {
                get: jest.fn((keys, callback) => {
                    const result = readStorage(localStore, keys);
                    callback?.(result);
                    return Promise.resolve(result);
                }),
                set: jest.fn((values, callback) => {
                    Object.assign(localStore, values);
                    callback?.();
                    return Promise.resolve();
                }),
                remove: jest.fn((keys, callback) => {
                    const keysToRemove = Array.isArray(keys) ? keys : [keys];
                    keysToRemove.forEach(key => delete localStore[key]);
                    callback?.();
                    return Promise.resolve();
                })
            },
            onChanged: { addListener: jest.fn() }
        },
        tabs: {
            create: jest.fn(),
            query: jest.fn((_query, callback) => callback([])),
            sendMessage: jest.fn().mockResolvedValue({})
        },
        sidePanel: { open: jest.fn().mockResolvedValue(undefined) },
        windows: { WINDOW_ID_CURRENT: -2 }
    };
    window.alert = jest.fn();
    window.console.log = jest.fn();
    window.eval(readScript(path.resolve(__dirname, '../loading-facts-preview.js')));
    window.eval(registryScript);
    window.eval(popupShortcutScript);
    window.eval(utilsScript);
    window.eval(settingsScript);
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    window.chrome.storage.sync.set.mockClear();

    return { dom, window, localStore, syncStore };
}

describe('Settings feature toggle contract', () => {
    test.each(['callback', 'throw', 'reject'])('restores a checkbox after a %s storage failure and allows retry', async failure => {
        const { dom, window, syncStore } = await createSettingsPage();
        const control = window.document.getElementById('helpGuidesToggle');
        const initial = control.checked;
        window.chrome.storage.sync.set.mockImplementationOnce((_values, callback) => {
            if (failure === 'throw') throw new Error('Storage unavailable');
            if (failure === 'reject') return Promise.reject(new Error('Storage unavailable'));
            window.chrome.runtime.lastError = { message: 'Storage unavailable' };
            callback();
            delete window.chrome.runtime.lastError;
        });
        control.click();
        await Promise.resolve();
        expect(control.checked).toBe(initial);
        expect(control.disabled).toBe(false);
        expect(window.document.querySelector('#toast-notification .toast-message').textContent).toContain('Could not save');
        control.click();
        expect(syncStore.helpGuidesEnabled).toBe(!initial);
        dom.window.close();
    });

    test('restores the saved appearance after a failed segmented-control save and allows retry', async () => {
        const { dom, window, syncStore } = await createSettingsPage();
        const control = window.document.getElementById('uiThemeSegmented');
        const original = control.querySelector('[aria-pressed="true"]');
        const alternative = [...control.querySelectorAll('button[data-value]')].find(button => button !== original);
        window.chrome.storage.sync.set.mockImplementationOnce((_values, callback) => {
            window.chrome.runtime.lastError = { message: 'Storage unavailable' };
            callback();
            delete window.chrome.runtime.lastError;
        });
        alternative.click();
        expect(original.getAttribute('aria-pressed')).toBe('true');
        expect(alternative.getAttribute('aria-pressed')).toBe('false');
        expect(window.document.querySelector('#toast-notification .toast-message').textContent).toContain('Could not save');
        alternative.click();
        expect(syncStore.uiTheme).toBe(alternative.dataset.value);
        dom.window.close();
    });

    test.each([
        ['logoToggle', 'logoReplaceEnabled'],
        ['timesheetReminderToggle', 'timesheetReminderEnabled'],
        ['statsCollectorToggle', 'statsCollectorEnabled']
    ])('restores the special %s control when its save fails', async (id, key) => {
        const initial = id === 'statsCollectorToggle' ? false : true;
        const { dom, window, syncStore } = await createSettingsPage([], { [key]: initial });
        const control = window.document.getElementById(id);
        window.chrome.storage.sync.set.mockImplementationOnce((_values, callback) => {
            window.chrome.runtime.lastError = { message: 'Storage unavailable' };
            callback();
            delete window.chrome.runtime.lastError;
        });
        control.click();
        expect(control.checked).toBe(initial);
        expect(syncStore[key]).toBe(initial);
        expect(window.document.querySelector('#toast-notification .toast-message').textContent).toContain('Could not save');
        dom.window.close();
    });

    test('restores reminder frequency after storage fails', async () => {
        const { dom, window } = await createSettingsPage([], { prismaReminderFrequency: 'daily' });
        const control = window.document.getElementById('prismaReminderFrequency');
        const original = control.value;
        const alternative = [...control.options].find(option => option.value !== original);
        window.chrome.storage.sync.set.mockImplementationOnce((_values, callback) => {
            window.chrome.runtime.lastError = { message: 'Storage unavailable' };
            callback();
            delete window.chrome.runtime.lastError;
        });
        control.value = alternative.value;
        control.dispatchEvent(new window.Event('change', { bubbles: true }));
        expect(control.value).toBe(original);
        expect(window.document.querySelector('#toast-notification .toast-message').textContent).toContain('Could not save');
        dom.window.close();
    });

    test('every visible Features checkbox has a default and persists from its real UI control', async () => {
        const { dom, window } = await createSettingsPage();
        const toggles = Array.from(
            window.document.querySelectorAll('#features input[type="checkbox"]')
        ).filter(toggle => !toggle.hasAttribute('data-popup-shortcut-option'));
        const visibleToggleIds = toggles.map(toggle => toggle.id).sort();

        expect(visibleToggleIds).toEqual(Object.keys(FEATURE_TOGGLE_KEYS).sort());

        for (const toggle of toggles) {
            const storageKey = FEATURE_TOGGLE_KEYS[toggle.id];
            expect(FEATURE_SETTINGS_DEFAULTS).toHaveProperty(storageKey);

            window.chrome.storage.sync.set.mockClear();
            toggle.checked = false;
            toggle.click();

            if (toggle.id === 'diagnosticsModeToggle') {
                expect(window.chrome.runtime.sendMessage).toHaveBeenCalledWith({
                    action: 'SET_DIAGNOSTICS_MODE',
                    enabled: true
                });
            } else {
                expect(window.chrome.storage.sync.set).toHaveBeenCalledWith(
                    { [storageKey]: true },
                    expect.any(Function)
                );
            }
        }

        for (let index = 0; index < 5; index += 1) await Promise.resolve();
        dom.window.close();
    });

    test('popup shortcut options use their shared defaults and save selection and custom links', async () => {
        const { dom, window, syncStore } = await createSettingsPage();
        const reccies = window.document.querySelector('[data-popup-shortcut-option="reccies"]');
        const officeDays = window.document.querySelector('[data-popup-shortcut-option="myOfficeDays"]');
        expect(reccies.getAttribute('aria-pressed')).toBe('true');
        expect(officeDays.getAttribute('aria-pressed')).toBe('false');
        expect(reccies.draggable).toBe(true);
        expect(window.document.querySelector('[data-popup-shortcut-drop-zone="off"]')).not.toBeNull();
        expect(FEATURE_SETTINGS_DEFAULTS.popupShortcuts).toContain('reccies');
        expect(FEATURE_SETTINGS_DEFAULTS.popupShortcuts).not.toContain('myOfficeDays');

        const editor = window.document.getElementById('popup-shortcut-editor');
        const transfer = {
            shortcutId: '',
            setData: jest.fn((_type, value) => { transfer.shortcutId = value; }),
            getData: jest.fn(() => transfer.shortcutId)
        };
        const dragStart = new window.Event('dragstart', { bubbles: true });
        Object.defineProperty(dragStart, 'dataTransfer', { value: transfer });
        reccies.dispatchEvent(dragStart);
        const drop = new window.Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: transfer });
        editor.querySelector('[data-popup-shortcut-drop-zone="off"]').dispatchEvent(drop);
        await Promise.resolve();
        expect(syncStore.popupShortcuts).not.toContain('reccies');
        expect(editor.querySelector('[data-popup-shortcut-drop-zone="off"] [data-popup-shortcut-option="reccies"]')).not.toBeNull();

        editor.querySelector('[data-popup-shortcut-drop-zone="off"] [data-popup-shortcut-option="reccies"]').click();
        await Promise.resolve();
        expect(syncStore.popupShortcuts).toContain('reccies');

        editor.querySelector('[data-popup-shortcut-option="myOfficeDays"]').click();
        expect(syncStore.popupShortcuts).toContain('myOfficeDays');
        expect(window.chrome.storage.sync.set).toHaveBeenCalledWith(
            { popupShortcuts: expect.arrayContaining(['reccies', 'myOfficeDays']) },
            expect.any(Function)
        );

        editor.querySelector('[name="shortcutName"]').value = 'Team Hub';
        editor.querySelector('[name="shortcutUrl"]').value = 'javascript:alert(1)';
        editor.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        expect(syncStore.popupCustomShortcuts).toEqual([]);
        expect(editor.querySelector('.popup-shortcut-status').dataset.state).toBe('error');

        editor.querySelector('[name="shortcutUrl"]').value = 'https://example.com/team';
        editor.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        expect(syncStore.popupCustomShortcuts).toEqual([{ name: 'Team Hub', url: 'https://example.com/team', enabled: true }]);
        expect(editor.querySelector('[data-popup-custom-shortcut="0"]').textContent).toBe('Team Hub');

        editor.querySelector('[data-popup-custom-shortcut="0"]').click();
        await Promise.resolve();
        expect(syncStore.popupCustomShortcuts[0].enabled).toBe(false);
        const disabledCustom = editor.querySelector('[data-popup-shortcut-drop-zone="off"] [data-popup-custom-shortcut="0"]');
        expect(disabledCustom).not.toBeNull();
        disabledCustom.click();
        await Promise.resolve();
        expect(syncStore.popupCustomShortcuts[0].enabled).toBe(true);

        dom.window.close();
    });

    test('keeps only the Prisma redirect control available in Navigation while popup Features are off', async () => {
        const { dom, window } = await createSettingsPage();
        const navigationSettings = window.document.getElementById('navigation-settings');
        const appearanceSettings = window.document.getElementById('appearance-settings');
        const redirectToggle = window.document.getElementById('legacyPrismaRedirectToggle');
        const redirectRow = redirectToggle.closest('.toggle-container');
        const campaignTabTitleRow = window.document.getElementById('campaignTabTitleToggle').closest('.toggle-container');
        const remindersTab = window.document.getElementById('tab-reminders');
        const remindersPanel = window.document.getElementById('reminders');
        const onStorageChange = window.chrome.storage.onChanged.addListener.mock.calls[0][0];

        expect(window.document.getElementById('settingsFeaturesMasterToggle')).toBeNull();
        onStorageChange({ allFeaturesDisabled: { newValue: true } }, 'sync');
        expect(appearanceSettings.inert).toBe(true);
        expect(appearanceSettings.getAttribute('aria-disabled')).toBe('true');
        expect(appearanceSettings.classList.contains('is-feature-mode-off')).toBe(true);
        expect(navigationSettings.inert).toBe(false);
        expect(campaignTabTitleRow.inert).toBe(true);
        expect(campaignTabTitleRow.getAttribute('aria-disabled')).toBe('true');
        expect(redirectRow.inert).toBe(false);
        expect(remindersTab.disabled).toBe(true);
        expect(remindersPanel.inert).toBe(true);
        expect(redirectToggle.disabled).toBe(false);

        redirectToggle.click();
        expect(window.chrome.storage.sync.set).toHaveBeenCalledWith(
            { legacyPrismaRedirectEnabled: false },
            expect.any(Function)
        );

        onStorageChange({ allFeaturesDisabled: { newValue: false } }, 'sync');
        expect(appearanceSettings.inert).toBe(false);
        expect(appearanceSettings.classList.contains('is-feature-mode-off')).toBe(false);
        expect(campaignTabTitleRow.inert).toBe(false);
        expect(remindersTab.disabled).toBe(false);
        dom.window.close();
    });

    test('resets ignored Product Code Limit Warning dismissals from its contextual action', async () => {
        const { dom, window, localStore } = await createSettingsPage(['d|b97|81']);
        window.chrome.tabs.query.mockImplementation((_query, callback) => callback([{ id: 42 }]));

        const resetButton = window.document.getElementById('resetProductCodeWarningIgnoredButton');
        const status = window.document.getElementById('productCodeWarningIgnoredStatus');
        expect(resetButton).not.toBeNull();
        expect(resetButton.disabled).toBe(false);
        expect(status.textContent).toContain('1 ignored');

        resetButton.click();
        const confirmation = window.document.getElementById('confirmation-popup');
        expect(confirmation.textContent).toContain('previously ignored');
        confirmation.querySelector('#confirm-action-btn').click();
        await Promise.resolve();

        expect(window.chrome.storage.local.remove).toHaveBeenCalledWith(
            'productCodeLimitWarningIgnored',
            expect.any(Function)
        );
        expect(localStore.productCodeLimitWarningIgnored).toBeUndefined();
        expect(window.chrome.tabs.sendMessage).toHaveBeenCalledWith(
            42,
            { action: 'resetProductCodeLimitWarningIgnores' }
        );
        expect(status.textContent).toContain('No ignored');
        expect(window.document.getElementById('toast-notification').classList).toContain('show');

        dom.window.close();
    });

    test('keeps Prisma sign-in details in local browser storage and reveals them only when enabled', async () => {
        const { dom, window, localStore } = await createSettingsPage();
        const toggle = window.document.getElementById('prismaLoginAssistantToggle');
        const options = window.document.getElementById('prisma-login-assistant-options');
        const email = window.document.getElementById('prismaLoginAssistantEmail');
        const organisation = window.document.getElementById('prismaLoginAssistantOrganisation');

        expect(options.hidden).toBe(true);
        toggle.click();
        expect(options.hidden).toBe(false);

        email.value = 'person@example.com';
        organisation.value = 'Example Organisation';
        email.dispatchEvent(new window.Event('change'));

        expect(localStore).toMatchObject({
            prismaLoginAssistantEnabledLocal: true,
            prismaLoginAssistantEmail: 'person@example.com',
            prismaLoginAssistantOrganisation: 'Example Organisation'
        });
        dom.window.close();
    });

    test('restores the Prisma sign-in assistant enabled state after Settings reload', async () => {
        const { dom, window } = await createSettingsPage([], { prismaLoginAssistantEnabled: true }, {
            prismaLoginAssistantEnabledLocal: true
        });
        const toggle = window.document.getElementById('prismaLoginAssistantToggle');
        const options = window.document.getElementById('prisma-login-assistant-options');

        expect(toggle.checked).toBe(true);
        expect(options.hidden).toBe(false);
        dom.window.close();
    });

    test('enables temporary Diagnostics Mode through the background lifecycle manager', async () => {
        const { dom, window } = await createSettingsPage();
        const toggle = window.document.getElementById('diagnosticsModeToggle');

        toggle.click();
        for (let index = 0; index < 20; index += 1) await Promise.resolve();

        expect(window.chrome.runtime.sendMessage).toHaveBeenCalledWith({
            action: 'SET_DIAGNOSTICS_MODE',
            enabled: true
        });
        expect(toggle.checked).toBe(true);
        const statusText = window.document.getElementById('diagnosticsModeStatus').textContent;
        expect(statusText).toContain('Chrome restarts');
        expect(statusText).not.toMatch(/:\d{2}:\d{2}/);
        dom.window.close();
    });

    test('keeps diagnostics data actions visually subordinate and disabled without saved events', async () => {
        const { dom, window } = await createSettingsPage();
        const panel = window.document.querySelector('.diagnostics-mode-panel');
        const exportButton = window.document.getElementById('exportDiagnosticsButton');
        const clearButton = window.document.getElementById('clearDiagnosticsButton');

        expect(panel).not.toBeNull();
        expect(panel.previousElementSibling?.querySelector('#diagnosticsModeToggle')).not.toBeNull();
        expect(exportButton.getAttribute('aria-label')).toBe('Export diagnostic data');
        expect(exportButton.disabled).toBe(true);
        expect(clearButton.disabled).toBe(true);

        dom.window.close();
    });
});

test('loading facts appearance restores, saves, previews and follows external changes', async () => {
    const {dom,window,syncStore} = await createSettingsPage([], {loadingFactsUI:'old'});
    try {
        const control = window.document.getElementById('loadingFactsUI');
        const old = control.querySelector('[data-value="old"]');
        const newer = control.querySelector('[data-value="new"]');
        const tooltip = window.document.getElementById('loading-facts-option-preview');
        expect(old.getAttribute('aria-pressed')).toBe('true');
        newer.dispatchEvent(new window.Event('pointerenter'));
        expect(tooltip.hidden).toBe(false);
        expect(tooltip.querySelector('.facts-preview-new')).not.toBeNull();
        newer.focus();
        expect(newer.getAttribute('aria-describedby')).toBe(tooltip.id);
        newer.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
        expect(tooltip.hidden).toBe(true);
        newer.click();
        expect(syncStore.loadingFactsUI).toBe('new');
        newer.dispatchEvent(new window.KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}));
        expect(syncStore.loadingFactsUI).toBe('old');
        expect(tooltip.querySelector('.facts-preview-old')).not.toBeNull();
        const changed = window.chrome.storage.onChanged.addListener.mock.calls[0][0];
        changed({loadingFactsUI:{newValue:'new'}}, 'sync');
        expect(newer.getAttribute('aria-pressed')).toBe('true');
    } finally { dom.window.close(); }
});

test('Reccies appearance selector preserves the boolean preference, keyboard choice and sync updates',async()=>{
    const {dom,window,syncStore}=await createSettingsPage();
    try{
        const control=window.document.getElementById('recciesAppearanceSegmented');
        const v1=control.querySelector('[data-value=v1]'),v2=control.querySelector('[data-value=v2]');
        expect(v2.getAttribute('aria-pressed')).toBe('true');expect(FEATURE_SETTINGS_DEFAULTS.recciesV2Enabled).toBe(true);
        v1.click();expect(syncStore.recciesV2Enabled).toBe(false);expect(v1.getAttribute('aria-pressed')).toBe('true');
        v1.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
        expect(syncStore.recciesV2Enabled).toBe(true);expect(window.document.activeElement).toBe(v2);
        const changed=window.chrome.storage.onChanged.addListener.mock.calls[0][0];changed({recciesV2Enabled:{newValue:false}},'sync');
        expect(v1.getAttribute('aria-pressed')).toBe('true');
        window.document.getElementById('resetFeatureSettingsButton').click();
        [...window.document.querySelectorAll('button')].find(button=>button.textContent==='Restore defaults').click();
        expect(syncStore.recciesV2Enabled).toBe(true);expect(v2.getAttribute('aria-pressed')).toBe('true');
    }finally{dom.window.close();}
});
test('Reccies appearance restores an existing V1 choice',async()=>{
    const {dom,window}=await createSettingsPage([],{recciesV2Enabled:false});
    try{expect(window.document.querySelector('#recciesAppearanceSegmented [data-value=v1]').getAttribute('aria-pressed')).toBe('true');}finally{dom.window.close();}
});
