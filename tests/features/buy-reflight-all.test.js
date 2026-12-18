/**
 * @jest-environment ./tests/jsdom-environment.cjs
 */
const path = require('path');
const { readScript } = require('../helpers/read-script');

const FEATURE_PATH = path.resolve(__dirname, '../../features/buy-reflight-all.js');

function buildDom({ pendingCount = 2, menuLabelPrefix = 'Redistribute', withToolbar = true } = {}) {
    const rows = Array.from({ length: pendingCount }, (_, idx) => `
        <tr>
            <td id="plannedCost-${idx}" class="cell-invalid mo-hot-cell mo-menu">
                <i class="fa fa-warning distribution-error-icon"></i>
                £100.00
                <i class="fa fa-caret-down mo-menu-caret has-action" data-row="${idx}" data-col="8"></i>
            </td>
        </tr>
    `).join('');

    const toolbarHtml = withToolbar ? `
        <div id="cm-prisma-online-toolbar">
            <mo-toolbar>
                <mo-toolbar-item label="Cost refresh" icon-name="cost-refresh"></mo-toolbar-item>
                <mo-toolbar-item label="Actualize" icon-name="actualize"></mo-toolbar-item>
                <mo-search-box slot="right"></mo-search-box>
            </mo-toolbar>
        </div>
    ` : '';

    document.body.innerHTML = `
        ${toolbarHtml}
        <div id="grid-container_hot">
            <div class="ht_master">
                <table><tbody>${rows}</tbody></table>
            </div>
        </div>
    `;

    // Wire native-like dropdown behaviour on cell carets
    document.querySelectorAll('.mo-menu-caret.has-action').forEach(caret => {
        caret.addEventListener('click', () => {
            document.querySelectorAll('.hot-bs-dropdown').forEach(d => d.remove());
            const cell = caret.closest('td');
            const wrapper = document.createElement('div');
            wrapper.className = 'hot-bs-dropdown dropdown open';
            wrapper.innerHTML = `
                <ul class="dropdown-menu show">
                    <li role="presentation" class="disabled"><a role="menuitem" href="JavaScript: void(0)">Difference: £100.00</a></li>
                    <li role="presentation" class="divider"></li>
                    <li class="dropdown-submenu">
                        <a href="JavaScript: void(0)">${menuLabelPrefix} evenly to</a>
                        <ul class="dropdown-menu distribution-month-container hot-bs-dropdown">
                            <li class="disabled"><a class="distribution-select-all">Select all</a></li>
                            <li class="disabled"><div class="distribution-month-list"><label><input type="checkbox" name="Dec 26"><span>Dec 26</span></label></div></li>
                            <li class="disabled mo"><span><button class="btn distribute-save-button disabled" disabled>OK</button><button class="btn distribute-cancel-button">Cancel</button></span></li>
                        </ul>
                    </li>
                    <li class="dropdown-submenu">
                        <a href="JavaScript: void(0)">${menuLabelPrefix} as weighted to</a>
                        <ul class="dropdown-menu distribution-month-container hot-bs-dropdown">
                            <li class="disabled"><a class="distribution-select-all">Select all</a></li>
                            <li class="disabled"><div class="distribution-month-list"><label><input type="checkbox" name="Dec 26"><span>Dec 26</span></label></div></li>
                            <li class="disabled mo"><span><button class="btn distribute-save-button disabled" disabled>OK</button><button class="btn distribute-cancel-button">Cancel</button></span></li>
                        </ul>
                    </li>
                    <li role="presentation"><a role="menuitem" href="JavaScript: void(0)">Revert change</a></li>
                </ul>
            `;
            document.body.appendChild(wrapper);

            wrapper.querySelectorAll('.distribution-month-container').forEach(container => {
                const selectAll = container.querySelector('.distribution-select-all');
                const saveBtn = container.querySelector('.distribute-save-button');
                const cancelBtn = container.querySelector('.distribute-cancel-button');
                const checkbox = container.querySelector('input[type="checkbox"]');

                selectAll.addEventListener('click', () => {
                    checkbox.checked = true;
                    saveBtn.disabled = false;
                    saveBtn.classList.remove('disabled');
                });
                // Prisma binds redistribution save to mousedown on .distribute-save-button
                saveBtn.addEventListener('mousedown', () => {
                    if (saveBtn.disabled || saveBtn.classList.contains('disabled')) return;
                    cell.classList.remove('cell-invalid');
                    cell.querySelector('.distribution-error-icon')?.remove();
                    wrapper.remove();
                });
                cancelBtn.addEventListener('click', () => {
                    wrapper.remove();
                });
            });
        });
    });
}

describe('buy-reflight-all feature', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        delete window.buyReflightAllFeature;
        window.eval(readScript(FEATURE_PATH));
    });

    afterEach(() => {
        window.buyReflightAllFeature?.destroy?.();
        document.body.innerHTML = '';
    });

    test('injects Redistribute all, weighted and Redistribute all, evenly with dividers above Revert change for both Reflight and Redistribute labels', () => {
        for (const prefix of ['Redistribute', 'Reflight']) {
            buildDom({ pendingCount: 1, menuLabelPrefix: prefix });
            window.buyReflightAllFeature.init();

            document.querySelector('#plannedCost-0 .mo-menu-caret').click();
            window.buyReflightAllFeature.apply();
            // Verify idempotency on second apply
            window.buyReflightAllFeature.apply();

            const menu = document.querySelector('ul.dropdown-menu.show');
            const children = Array.from(menu.children);
            const revertIdx = children.findIndex(li => /Revert change/i.test(li.textContent));
            expect(revertIdx).toBeGreaterThanOrEqual(4);

            expect(children[revertIdx - 4].classList.contains('divider')).toBe(true);
            expect(children[revertIdx - 3].textContent.trim()).toBe('Redistribute all, weighted');
            expect(children[revertIdx - 2].textContent.trim()).toBe('Redistribute all, evenly');
            expect(children[revertIdx - 1].classList.contains('divider')).toBe(true);
            expect(menu.querySelectorAll('.toolshed-reflight-all-item')).toHaveLength(2);

            window.buyReflightAllFeature.destroy();
        }
    });

    test('hides Redistribute all toolbar button when no pending cells exist and shows it immediately after Actualise when pending cells appear', () => {
        buildDom({ pendingCount: 0 });
        window.buyReflightAllFeature.init();

        expect(document.getElementById('toolshed-reflight-all-btn')).toBeNull();

        buildDom({ pendingCount: 2 });
        window.buyReflightAllFeature.apply();
        const actualise = document.querySelector('mo-toolbar-item[icon-name="actualize"]');
        const enabledBtn = document.getElementById('toolshed-reflight-all-btn');
        expect(enabledBtn).not.toBeNull();
        expect(actualise.nextElementSibling).toBe(enabledBtn);
        expect(enabledBtn.textContent).toBe('Redistribute all');
        expect(enabledBtn.disabled).toBe(false);
    });

    test('clicking toolbar button opens Weighted/Evenly popover and Escape closes it', () => {
        buildDom({ pendingCount: 2 });
        window.buyReflightAllFeature.init();

        const btn = document.getElementById('toolshed-reflight-all-btn');
        btn.click();

        const popover = document.getElementById('toolshed-reflight-all-popover');
        expect(popover).not.toBeNull();
        const options = Array.from(popover.querySelectorAll('button')).map(b => b.textContent);
        expect(options).toEqual(['Weighted', 'Evenly']);

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.getElementById('toolshed-reflight-all-popover')).toBeNull();
    });

    test('runs weighted reflight across all pending cells from dropdown menu', async () => {
        buildDom({ pendingCount: 3, menuLabelPrefix: 'Redistribute' });
        window.buyReflightAllFeature.init();

        document.querySelector('#plannedCost-0 .mo-menu-caret').click();
        window.buyReflightAllFeature.apply();

        const weightedLink = document.querySelector('[data-toolshed-reflight-mode="weighted"]');
        weightedLink.click();

        // Wait for async loop
        await new Promise(resolve => setTimeout(resolve, 450));

        expect(window.buyReflightAllFeature.getPendingCells()).toHaveLength(0);
        expect(document.getElementById('toolshed-reflight-all-btn').textContent).toBe('Redistributed 3');

        // After the completion badge timeout, the button disappears because 0 pending cells remain
        await new Promise(resolve => setTimeout(resolve, 1850));
        expect(document.getElementById('toolshed-reflight-all-btn')).toBeNull();
    });

    test('runs evenly reflight from toolbar popover and avoids infinite loop when save stays disabled', async () => {
        buildDom({ pendingCount: 2, menuLabelPrefix: 'Reflight' });
        window.buyReflightAllFeature.init();

        // Override caret on cell 1 so OK button remains disabled
        const secondCaret = document.querySelector('#plannedCost-1 .mo-menu-caret');
        const clone = secondCaret.cloneNode(true);
        secondCaret.replaceWith(clone);
        clone.addEventListener('click', () => {
            document.querySelectorAll('.hot-bs-dropdown').forEach(d => d.remove());
            const wrapper = document.createElement('div');
            wrapper.className = 'hot-bs-dropdown dropdown open';
            wrapper.innerHTML = `
                <ul class="dropdown-menu show">
                    <li class="dropdown-submenu">
                        <a href="JavaScript: void(0)">Reflight evenly to</a>
                        <ul class="dropdown-menu distribution-month-container hot-bs-dropdown">
                            <li class="disabled"><a class="distribution-select-all">Select all</a></li>
                            <li class="disabled mo"><span><button class="btn distribute-save-button disabled" disabled>OK</button><button class="btn distribute-cancel-button">Cancel</button></span></li>
                        </ul>
                    </li>
                </ul>
            `;
            document.body.appendChild(wrapper);
            wrapper.querySelector('.distribute-cancel-button').addEventListener('click', () => wrapper.remove());
        });

        document.getElementById('toolshed-reflight-all-btn').click();
        document.querySelector('#toolshed-reflight-all-popover [data-toolshed-reflight-mode="evenly"]').click();

        await new Promise(resolve => setTimeout(resolve, 450));

        // Cell 0 succeeded, cell 1 was attempted once and cancelled cleanly
        expect(window.buyReflightAllFeature.getPendingCells()).toHaveLength(1);
        expect(document.querySelectorAll('ul.dropdown-menu.show')).toHaveLength(0);
    });

    test('exports initialize() for content.js lifecycle and wires working click handlers', async () => {
        buildDom({ pendingCount: 1, menuLabelPrefix: 'Redistribute' });
        expect(typeof window.buyReflightAllFeature.initialize).toBe('function');

        window.buyReflightAllFeature.initialize();

        // Toolbar button click opens popover
        document.getElementById('toolshed-reflight-all-btn').click();
        expect(document.getElementById('toolshed-reflight-all-popover')).not.toBeNull();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

        // Dropdown item click triggers redistribution
        document.querySelector('#plannedCost-0 .mo-menu-caret').click();
        window.buyReflightAllFeature.apply();
        document.querySelector('[data-toolshed-reflight-mode="weighted"]').click();

        await new Promise(resolve => setTimeout(resolve, 250));
        expect(window.buyReflightAllFeature.getPendingCells()).toHaveLength(0);
    });
});
