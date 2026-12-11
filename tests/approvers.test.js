const { JSDOM } = require('jsdom');
const fs = require('fs');
const { approversData } = require('../approvers-data');

test('full name search and copy failure preserve the selection for retry', async () => {
    const dom = new JSDOM(fs.readFileSync(require.resolve('../approvers.html'), 'utf8'));
    const original = global.document;
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = jest.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined);
    try {
        global.document = dom.window.document;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        chrome.storage.local.get.mockResolvedValue({});
        chrome.storage.local.set.mockResolvedValue();
        require('../approvers');
        await new Promise(resolve => setImmediate(resolve));
        const first = approversData[0];
        const search = document.querySelector('#search-input');
        search.value = `  ${first.firstName}   ${first.lastName}  `;
        search.dispatchEvent(new dom.window.Event('input'));
        document.querySelector('.approver-card').click();
        const copy = document.querySelector('#copy-save-button');
        jest.useFakeTimers({ doNotFake: ["setImmediate"] });
        copy.click();
        await new Promise(resolve => setImmediate(resolve));
        expect(writeText).toHaveBeenCalledWith(first.email);
        expect(chrome.storage.local.set).not.toHaveBeenCalled();
        expect(document.querySelector('.toast-message').textContent).toMatch(/Could not copy/);
        copy.click();
        await new Promise(resolve => setImmediate(resolve));
        expect(chrome.storage.local.set).toHaveBeenCalledWith({ favoriteApprovers: [first.id] });
    } finally {
        jest.useRealTimers();
        global.document = original;
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else delete navigator.clipboard;
        dom.window.close();
    }
});
