import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const chrome = process.env.MAPBENCH_TEST_CHROME;
if (!chrome) throw new Error('Set MAPBENCH_TEST_CHROME to the Chrome executable.');

const origin = 'http://benchmark.test/test/';
const fixtureDate = new Date().toISOString();
const run = (id, computerName, target, targetVersion, scenarioVersion = '1.0.0') => ({
    id, computerName, target, targetVersion, scenario: 'panzoom', scenarioVersion,
    recordedUtc: fixtureDate, status: 'complete', cpuPercent: 8, ramMiB: 340,
    effectiveFps: 20, effectiveFpsMethod: 'ocr',
});
const runs = [
    { ...run('old', 'Old station', 'viewer', '1.0.0'), sprintId: 'period-a', sprintName: 'Period A' },
    {
        ...run('current', 'Current station', 'viewer', '2.0.0'),
        sprintId: 'period-b', sprintName: 'Period B',
        effectiveFps: null, effectiveFpsReason: 'hud_ocr_target_unresponsive',
    },
    {
        ...run('other', 'Other station', 'legacy', '3.0.0', '2.0.0'),
        effectiveFps: null, effectiveFpsReason: 'hud_ocr_frame_progress_unverified',
    },
];
let targets = [
    { id: 'viewer', version: '1.0.0', name: 'Historical viewer', kind: 'native',
        capabilities: ['panzoom'], scenarios: [{ id: 'panzoom', version: '1.0.0' }], current: false, runCount: 1 },
    { id: 'viewer', version: '2.0.0', name: 'Desktop viewer', kind: 'java',
        capabilities: ['panzoom', 'timed'], scenarios: [{ id: 'panzoom', version: '1.0.0' }], current: true, runCount: 1 },
    { id: 'legacy', version: '3.0.0', name: 'legacy', kind: null,
        capabilities: [], scenarios: [], current: false, runCount: 1 },
];
let scenarios = [{ id: 'panzoom', version: '1.0.0', name: 'Camera motion', currentBundle: true }];
let bundle = { url: 'download?sha256=' + 'a'.repeat(64), name: 'studio.zip', version: '1.0.0', sha256: 'a'.repeat(64), bytes: 512 * 1024 ** 2 };
const files = new Map([
    ['benchmark-studio.ico', ['benchmark-studio.ico', 'image/x-icon']],
    ['', ['index.html', 'text/html']], ['app.js', ['app.js', 'text/javascript']],
    ['i18n.js', ['i18n.js', 'text/javascript']], ['style.css', ['style.css', 'text/css']],
    ['computers.js', ['computers.js', 'text/javascript']], ['computers.css', ['computers.css', 'text/css']],
    ['timeline.js', ['timeline.js', 'text/javascript']],
    ['summary.js', ['summary.js', 'text/javascript']], ['summary.css', ['summary.css', 'text/css']],
    ['summary-activity.js', ['summary-activity.js', 'text/javascript']],
    ['summary-activity.css', ['summary-activity.css', 'text/css']],
]);

const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1240, height: 860 } });
    const errors = [];
    let listRequests = 0;
    let releaseRequests = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route(origin + '**', async route => {
        const path = new URL(route.request().url()).pathname.slice('/test/'.length);
        if (path === 'api/session') return route.fulfill({ json: { user: null, modules: [] } });
        if (path === 'api/contexts') return route.fulfill({ json: { contexts: [{ id: 'shared', name: 'Shared benchmark' }] } });
        if (path === 'api/client-bundles') return route.fulfill({ status: 404, json: { code: 'not_found' } });
        if (path === 'api/benchmark-periods') return route.fulfill({ json: { activePeriodId: null, periods: [] } });
        if (path === 'api/runs') {
            listRequests += 1;
            return route.fulfill({ json: { runs, bundle } });
        }
        if (path === 'api/release') {
            releaseRequests += 1;
            return route.fulfill({ json: { bundle } });
        }
        if (path === 'api/scenarios') return route.fulfill({ json: { scenarios } });
        if (path === 'api/targets') return route.fulfill({ json: { targets } });
        assert.ok(files.has(path), 'Unexpected dashboard request ' + path);
        const [name, contentType] = files.get(path);
        const body = await readFile(new URL('../' + name, import.meta.url));
        return route.fulfill({ body, contentType });
    });

    await page.goto(origin + '#measurements');
    const scenarioFilter = page.getByLabel('Scenario', { exact: true });
    await scenarioFilter.waitFor();
    await page.setViewportSize({ width: 320, height: 800 });
    const advanced = page.locator('#method-filter');
    assert.ok(await advanced.isHidden(), 'Secondary filters should not push results off a narrow screen');
    const expand = page.getByRole('button', { name: /More filters/ });
    await expand.press('Enter');
    await advanced.selectOption({ index: 1 });
    const selectedMethod = await advanced.inputValue();
    assert.ok(selectedMethod);
    await expand.press('Space');
    assert.equal(await expand.getAttribute('aria-expanded'), 'false');
    assert.ok(await advanced.isHidden());
    assert.match(await expand.innerText(), /1/);
    assert.match(await page.locator('#extra-summary').innerText(), /FPS method.*OCR/);
    await page.reload();
    await advanced.waitFor();
    assert.equal(await advanced.inputValue(), selectedMethod);
    await page.locator('#extra-summary .filter-chip').click();
    assert.equal(await advanced.inputValue(), '');
    await page.locator('#overview-chart .metric').filter({ hasText: 'CPU' }).click();
    await page.locator('#chart-sort').selectOption('desc');
    await page.reload();
    await page.locator('#chart-sort').waitFor();
    assert.equal(await page.locator('#chart-sort').inputValue(), 'desc');
    assert.equal(await page.locator('#overview-chart .metric[aria-pressed=true]').innerText(), 'CPU');
    await page.locator('#compare-runs').click();
    await page.locator('.pick-run').nth(0).check();
    await page.locator('.pick-run').nth(1).check();
    assert.ok(await page.locator('.pick-run').nth(2).isDisabled());
    await page.locator('#compare-runs').click();
    assert.equal(await page.locator('.run-comparison tbody tr').count(), 13);
    assert.match(await page.locator('.run-comparison tbody tr').first().innerText(), /Complete/);
    assert.match(await page.locator('.compare-warning').innerText(), /versions differ/);
    assert.ok(await page.locator('#dialog').evaluate(d => d.scrollWidth <= d.clientWidth + 1));
    await page.keyboard.press('Escape');
    await page.locator('#language').click();
    await page.locator('[data-language=tr]').click();
    await page.locator('#cancel-compare').waitFor();
    assert.equal(await page.locator('.pick-run:checked').count(), 2);
    await page.locator('#language').click();
    await page.locator('[data-language=en]').click();
    await page.locator('#cancel-compare').click();
    await page.locator('#overview-chart .metric').filter({ hasText: 'FPS' }).click();
    await page.locator('#chart-sort').selectOption('newest');
    await expand.click();
    await advanced.selectOption(selectedMethod);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await advanced.inputValue(), '');
    assert.ok(await page.locator('#extra-summary').isHidden());
    await page.setViewportSize({ width: 1440, height: 900 });
    await scenarioFilter.selectOption('panzoom');
    const targetNav = page.getByRole('link', { name: 'Target applications' });
    await targetNav.focus();
    await targetNav.press('Enter');
    const current = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Desktop viewer' }) });
    await current.getByText('Current bundle', { exact: true }).waitFor();
    await current.getByText('Java desktop', { exact: true }).waitFor();
    await current.getByText(/Pan and zoom · Timed workload/).waitFor();
    const disclosure = current.getByText('Compatible scenarios (1)', { exact: true });
    await disclosure.press('Enter');
    await current.getByText('Camera motion · Version 1.0.0').waitFor();
    await page.getByRole('button', { name: 'View measurements for Desktop viewer · 2.0.0' }).click();

    const targetFilter = page.getByLabel('Target', { exact: true });
    const versionFilter = page.getByLabel('Target version', { exact: true });
    await versionFilter.waitFor();
    assert.equal(await targetFilter.inputValue(), 'viewer');
    assert.equal(await versionFilter.inputValue(), '2.0.0');
    assert.equal(await scenarioFilter.inputValue(), 'panzoom');
    assert.equal(await page.locator('#rows tr').count(), 1);
    assert.match(await page.locator('#rows').innerText(), /Desktop viewer · Version 2.0.0/);
    assert.match(await page.locator('#overview-chart').innerText(), /The target window stopped responding during FPS measurement./);
    await versionFilter.selectOption('1.0.0');
    assert.match(await page.locator('#rows').innerText(), /Historical viewer · Version 1.0.0/);
    assert.match(await page.locator('#overview-chart').innerText(), /Historical viewer · Version 1.0.0/);
    assert.equal(new URL(page.url()).searchParams.get('targetVersion'), '1.0.0');
    await page.reload();
    assert.equal(await versionFilter.inputValue(), '1.0.0');
    assert.equal(await scenarioFilter.inputValue(), 'panzoom');
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#target-version-filter')?.value === '2.0.0');
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('#target-version-filter')?.value === '1.0.0');
    await targetFilter.selectOption('legacy');
    assert.equal(await versionFilter.inputValue(), '');
    assert.match(await page.locator('#overview-chart').innerText(), /Scene updates could not be verified. The scene may have frozen./);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await targetFilter.inputValue(), '');
    assert.equal(await versionFilter.inputValue(), '');
    assert.ok(await versionFilter.isDisabled());
    assert.equal(await page.locator('#rows tr').count(), 3);

    await page.goto(origin + '?target=legacy#measurements');
    await page.locator('#rows tr').first().waitFor();
    assert.equal(await targetFilter.inputValue(), 'legacy');
    assert.equal(await scenarioFilter.inputValue(), '');
    assert.equal(await page.locator('#rows tr').count(), 1);

    await page.goto(origin + '?target=viewer&scenario=panzoom&computer=Old+station#measurements');
    await page.locator('#rows tr').first().waitFor();
    assert.equal(await targetFilter.inputValue(), 'viewer');
    assert.equal(await scenarioFilter.inputValue(), 'panzoom');
    assert.equal(await page.locator('#computer-filter').inputValue(), '');
    assert.equal(await page.locator('#rows tr').count(), 2);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await targetFilter.inputValue(), '');
    assert.equal(await scenarioFilter.inputValue(), '');

    const filterNotice = page.locator('#view [role="alert"]');
    const clearLink = filterNotice.getByRole('button', { name: 'Clear filters' });
    for (const query of [
        'target=gone&targetVersion=2.0.0', 'scenario=gone&scenarioVersion=1.0.0',
        'target=viewer&targetVersion=gone', 'scenario=panzoom&scenarioVersion=gone',
        'targetVersion=2.0.0', 'scenarioVersion=1.0.0', 'scenario=panzoom&sprint=period-a&compare=gone',
        'profile=gone', 'method=gone', 'gpu=gone', 'render=gone', 'date=gone', 'screen=gone', 'status=gone',
        'computerName=gone', 'sprint=gone',
    ]) {
        const stale = origin + '?' + query + '#measurements';
        await page.goto(stale);
        await clearLink.waitFor();
        assert.equal(page.url(), stale);
        assert.equal(await page.locator('#rows, #overview-chart').count(), 0);
    }
    await page.goto(origin + '?context=shared&target=invalid&scenario=invalid&ref=qa#measurements');
    await filterNotice.getByText('Target', { exact: true }).waitFor();
    await filterNotice.getByText('Scenario', { exact: true }).waitFor();
    await clearLink.press('Enter');
    await page.locator('#rows tr').first().waitFor();
    assert.equal(new URL(page.url()).search, '?context=shared&ref=qa');
    await page.goBack();
    await clearLink.waitFor();
    await page.goForward();
    await page.locator('#rows tr').first().waitFor();
    assert.equal(await targetFilter.inputValue(), '');
    assert.equal(await scenarioFilter.inputValue(), '');
    assert.equal(await page.locator('#rows tr').count(), 3);

    await page.goto(origin + '?scenario=panzoom&scenarioVersion=2.0.0#measurements');
    await page.locator('#rows').getByText('Other station', { exact: true }).waitFor();
    assert.ok(await page.locator('#selected-scenario').isHidden(), 'Do not show a different catalog version');
    await page.goto(origin + '?target=viewer&scenario=panzoom&scenarioVersion=2.0.0#measurements');
    await page.locator('#rows').getByText('No runs match these filters.').waitFor();
    assert.equal(await filterNotice.count(), 0, 'Valid filters can have an empty intersection');
    await page.goto(origin + '?scenario=panzoom&sprint=period-a&compare=period-b#measurements');
    await page.locator('#rows tr').first().waitFor();
    assert.equal(await page.locator('#compare-sprint').inputValue(), 'period-b');
    assert.equal(await page.locator('#rows tr').count(), 2);
    await page.goto(origin + '?scenario=panzoom&sprint=period-a#measurements');
    const sprintFilter = page.getByLabel('Benchmark period', { exact: true });
    await page.locator('#rows').getByText('Old station', { exact: true }).waitFor();
    assert.equal(await sprintFilter.inputValue(), 'period-a');
    await sprintFilter.selectOption('period-b');
    assert.equal(new URL(page.url()).searchParams.get('sprint'), 'period-b');
    await page.reload();
    await page.locator('#rows').getByText('Current station', { exact: true }).waitFor();
    assert.equal(await sprintFilter.inputValue(), 'period-b');
    await page.goBack();
    await page.locator('#rows').getByText('Old station', { exact: true }).waitFor();
    assert.equal(await sprintFilter.inputValue(), 'period-a');

    await targetNav.click();
    await current.waitFor();
    await disclosure.click();
    await current.getByText('Camera motion · Version 1.0.0').waitFor();
    const requestCount = listRequests;
    const beforePoll = releaseRequests;
    const longName = 'Offline Graphics Workbench for Scene Rendering and Performance Analysis';
    bundle = { url: 'download?sha256=' + 'b'.repeat(64), name: 'studio-large.zip', version: '2.0.0', sha256: 'b'.repeat(64), bytes: 4.25 * 1024 ** 3 };
    targets = targets.map(target => ({ ...target, current: false }));
    targets.push({ id: 'viewer', version: '3.0.0', name: longName, kind: 'web', capabilities: ['icons'],
        scenarios: [{ id: 'panzoom', version: '2.0.0' }], current: true, runCount: 0 });
    scenarios = scenarios.map(scenario => ({ ...scenario, currentBundle: false }));
    scenarios.push({ id: 'panzoom', version: '2.0.0', name: 'Advanced rendering', currentBundle: true });
    const newTarget = page.locator('article').filter({ has: page.getByRole('heading', { name: longName }) });
    await newTarget.getByText('Current bundle', { exact: true }).waitFor({ timeout: 10000 });
    assert.ok(releaseRequests > beforePoll);
    assert.equal(listRequests, requestCount, 'A release check fetched measurements.');
    assert.equal(await page.locator('#release-meta').innerText(), 'v2.0.0 · 4.3 GiB');
    assert.ok(await current.getByText('Camera motion · Version 1.0.0').isVisible());
    assert.equal(await page.locator('.target-card a[download]').count(), 0);
    await current.getByText('Historical version').waitFor();
    await newTarget.getByText('Compatible scenarios (1)').click();
    await newTarget.getByText('Advanced rendering · Version 2.0.0').waitFor();
    await newTarget.getByRole('button', { name: /View measurements/ }).click();
    await versionFilter.waitFor();
    assert.equal(await versionFilter.inputValue(), '3.0.0');
    await page.getByText('No runs match these filters.', { exact: true }).first().waitFor();
    assert.equal(await versionFilter.evaluate(select => select === document.activeElement), true);

    scenarios[0].periods = [{ name: 'Pilot', id: 'period-a', runCount: 2 }];
    scenarios[1].periods = [];
    await page.locator('nav [data-view="scenarios"]').click();
    const historical = page.locator('.scenario-card').filter({ hasText: 'Historical reference' });
    await historical.getByText('2 runs', { exact: true }).waitFor();
    assert.equal(await page.locator('.scenario-card a[download], .scenario-card .scenario-periods').count(), 0);
    assert.equal(await page.locator('.scenario-card').getByRole('button', { name: 'View measurements' }).count(), 1);
    await historical.getByRole('button', { name: 'Scenario details' }).press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Pilot' }).waitFor();
    assert.equal(await dialog.locator('a[download]').count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Downloads', exact: true }).click();
    const download = page.getByRole('link', { name: 'Download for Windows' });
    assert.equal(await download.getAttribute('href'), origin + bundle.url);
    assert.equal(await page.locator('a[download]').count(), 1);
    assert.ok(await page.locator('.download-integrity').isHidden());
    await page.getByText('File details').press('Enter');
    await page.getByText(bundle.sha256, { exact: true }).waitFor();

    await targetNav.click();
    await newTarget.waitFor();
    const screenshots = process.env.MAPBENCH_TEST_SCREENSHOTS;
    if (screenshots) {
        await mkdir(screenshots, { recursive: true });
        await page.screenshot({ path: join(screenshots, 'target-applications.png'), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 845 });
    await page.getByRole('button', { name: 'Language' }).click();
    await page.getByRole('button', { name: 'Türkçe' }).click();
    await page.getByRole('heading', { name: 'Hedef uygulamalar' }).waitFor();
    await newTarget.getByText('Web uygulaması').waitFor();
    assert.equal(await page.locator('#release-meta').innerText(), 'v2.0.0 · 4,3 GiB');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS target application catalog, named versions, keyboard/mobile and Turkish, combined filters/reset, unknown OCR, live catalog and 4.25 GiB release.');
} finally {
    await browser.close();
}
