import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const chrome = process.env.MAPBENCH_TEST_CHROME;
if (!chrome) throw new Error('Set MAPBENCH_TEST_CHROME to the Chrome executable.');

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');
const ticks = [0, 25, 50, 75, 100];
const runs = [4.54, 0, null].map((cpuPercent, index) => ({
    id: String(index + 1), computerName: 'Test station ' + (index + 1),
    status: 'complete', target: 'web', scenario: 'icons', recordedUtc: '2026-11-25T10:00:00Z',
    cpuPercent, sampleCount: 4, ramMiB: [382, 0, null][index], sprintId: 'a', sprintName: 'Period A',
}));
const higherRam = { ...runs[0], id: '4', computerName: 'Test station 4', cpuPercent: null,
    ramMiB: 4096, sprintId: 'b', sprintName: 'Period B' };
const largeRam = { ...runs[0], id: '5', computerName: 'Large RAM station',
    cpuPercent: null, ramMiB: 24_000_000, scenario: 'large-ram' };
const series = [0, null, 9, 4].map((cpuPercent, index) => ({
    atMs: (index + 1) * 1000, cpuPercent, ramMiB: [300, 385, null, 0][index],
}));

async function assertTicks(section, format) {
    const axis = section.locator('.cpu-ticks');
    await axis.waitFor();
    assert.deepEqual(await axis.locator('span').allTextContents(), ticks.map(format));
    const positions = await axis.locator('span').evaluateAll(labels => labels.map(label => {
        const { x, y } = label.getBoundingClientRect();
        return { x, y };
    }));
    assert.ok(positions.every((point, index) => Math.abs(point.y - positions[0].y) < 1 &&
        (index === 0 || point.x > positions[index - 1].x)), 'Ticks run from 0 to 100 on one line');
}

async function assertReadings(section, missingTrack) {
    const read = text => section.locator('.chart-value', { hasText: new RegExp('^' + text + '$') });
    const average = read('4\\.54%');
    const zero = read('0%');
    const unavailable = read('Unavailable').first();
    await average.waitFor();
    await zero.waitFor();
    await unavailable.waitFor();
    const width = locator => locator.evaluate(node => parseFloat(node.parentNode.querySelector('.chart-bar').style.width));
    assert.ok(Math.abs(await width(average) - 4.54) < 0.001);
    assert.equal(await width(zero), 0);
    assert.equal(await unavailable.locator('..').locator(missingTrack).count(), 1);
    assert.equal(await unavailable.locator('..').locator('.chart-bar').count(), 0);
}

async function assertRamTicks(section, ticks, visibleTicks = ticks) {
    const axis = section.locator('.ram-ticks');
    await axis.waitFor();
    assert.deepEqual(await axis.locator('span').allTextContents(), ticks);
    const geometry = await axis.evaluate(node => {
        const track = node.closest('.chart-body').querySelector('.chart-track').getBoundingClientRect();
        const labels = [...node.children].map(label => {
            const { left, right } = label.getBoundingClientRect();
            return { left, right, text: label.textContent, visible: getComputedStyle(label).visibility === 'visible' };
        });
        return { width: track.width, left: track.left, right: track.right, labels };
    });
    const visible = geometry.labels.filter(label => label.visible);
    assert.deepEqual(visible.map(label => label.text), visibleTicks);
    assert.ok(visible.every((label, index) => index === 0 || label.left >= visible[index - 1].right), 'RAM axis labels do not overlap');
    assert.ok(Math.abs(visible[0].left - geometry.left) < 1);
    assert.ok(Math.abs(visible.at(-1).right - geometry.right) < 1);
    const midpoint = geometry.labels[2];
    assert.ok(Math.abs((midpoint.left + midpoint.right) / 2 - (geometry.left + geometry.width / 2)) < 1);
}

async function assertSampleTicks(page, ticks) {
    await page.waitForFunction(last => window.sampleLabels.some(label => label.text === last), ticks.at(-1));
    const labels = await page.evaluate(() => window.sampleLabels.slice(0, 5));
    assert.deepEqual(labels.map(label => label.text), ticks);
    assert.ok(labels.every((label, index) => label.x > label.width &&
        (index === 0 || label.y < labels[index - 1].y)), 'Canvas tick labels fit and follow the vertical scale');
}

const browser = await chromium.launch({ executablePath: chrome, headless: true });
const errors = [];
try {
    const hosted = await browser.newPage({ locale: 'en-US', viewport: { width: 1200, height: 900 } });
    hosted.on('pageerror', error => errors.push(error.message));
    await hosted.addInitScript(() => {
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        window.sampleLabels = [];
        CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
            if (this.canvas.classList.contains('sample-chart')) window.sampleLabels.push({ text, x, y, width: this.measureText(text).width });
            return fillText.call(this, text, x, y);
        };
    });
    const address = 'http://benchmark.test/test/';
    const files = new Map([['', ['index.html', 'text/html']], ['app.js', ['app.js', 'text/javascript']],
        ['benchmark-studio.ico', ['benchmark-studio.ico', 'image/x-icon']],
        ['i18n.js', ['i18n.js', 'text/javascript']], ['style.css', ['style.css', 'text/css']],
        ['computers.js', ['computers.js', 'text/javascript']], ['computers.css', ['computers.css', 'text/css']],
        ['timeline.js', ['timeline.js', 'text/javascript']],
        ['summary.js', ['summary.js', 'text/javascript']], ['summary.css', ['summary.css', 'text/css']],
        ['summary-activity.js', ['summary-activity.js', 'text/javascript']],
        ['summary-activity.css', ['summary-activity.css', 'text/css']]]);
    const responses = new Map([['api/session', { user: null }], ['api/runs', { runs: [...runs, higherRam, largeRam] }], ['api/scenarios', { scenarios: [] }],
        ['api/contexts', { contexts: [{ id: 'shared', name: 'Shared benchmark' }] }],
        ['api/client-bundles', { revision: null, bundles: [] }],
        ['api/runs/1', { ...runs[0], series }], ['api/runs/3', {
            ...runs[2], series: series.map(sample => ({ ...sample, cpuPercent: null, ramMiB: null })),
            availability: { cpu: 'cpu_normalization_denominator_unavailable' },
        }], ['api/runs/4', {
            ...higherRam, series: series.map((sample, index) => ({ ...sample, ramMiB: [6144, 0, null, 1024][index] })),
        }]]);
    await hosted.route(address + '**', async route => {
        const path = new URL(route.request().url()).pathname.slice('/test/'.length);
        if (responses.has(path)) return route.fulfill({ json: responses.get(path) });
        const [file, contentType] = files.get(path) || [];
        return file ? route.fulfill({ body: await readFile(new URL('../' + file, import.meta.url)), contentType }) : route.abort();
    });
    await hosted.goto(address + '#measurements');
    const chart = hosted.locator('#overview-chart');
    await chart.getByRole('button', { name: 'CPU', exact: true }).focus();
    await hosted.keyboard.press('Enter');
    await assertTicks(chart, tick => tick + '%');
    await assertReadings(chart, '.chart-track.no-value');
    await chart.getByText('100% represents the combined capacity of all logical processors.', { exact: true }).waitFor();
    await hosted.locator('#computer-filter').selectOption('Test station 1');
    await assertTicks(chart, tick => tick + '%');
    const row = chart.getByRole('button', { name: /Test station 1/ });
    await row.focus();
    await hosted.keyboard.press('Enter');
    const dialog = hosted.getByRole('dialog');
    const cpuChart = dialog.getByRole('img', { name: 'CPU utilization by elapsed time on a 0–100% scale' });
    await cpuChart.waitFor();
    const summary = dialog.locator('#' + await cpuChart.getAttribute('aria-describedby'));
    assert.match(await summary.textContent(), /3 of 4 samples.*Run average 4\.54%/);
    await hosted.waitForFunction(() => window.sampleLabels.some(label => label.text === '100%'));
    assert.deepEqual(await hosted.evaluate(() => window.sampleLabels.slice(0, 5).map(label => label.text)), ticks.map(tick => tick + '%'));
    await hosted.evaluate(() => { window.sampleLabels.length = 0; });
    await dialog.getByRole('button', { name: 'RAM', exact: true }).focus();
    await hosted.keyboard.press('Enter');
    const mbTicks = ['0 MB', '125 MB', '250 MB', '375 MB', '500 MB'];
    await assertSampleTicks(hosted, mbTicks);
    await dialog.getByText('Private working set (MB) · 3 of 4 samples', { exact: true }).waitFor();
    await dialog.getByText('Sample table', { exact: true }).click();
    assert.deepEqual(await dialog.locator('tbody td:last-child').allTextContents(), ['314.6 MB', '403.7 MB', '—', '0 MB']);
    await hosted.keyboard.press('Escape');
    assert.ok(await row.evaluate(node => node === document.activeElement));
    await hosted.locator('#computer-filter').selectOption('Test station 3');
    await chart.getByRole('button', { name: /Test station 3/ }).click();
    await dialog.getByText('No samples contain this metric.', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.sample-chart').isVisible(), false);
    await dialog.getByRole('button', { name: 'RAM', exact: true }).click();
    await dialog.getByText('Private working set (MB) · 0 of 4 samples', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.sample-chart').isVisible(), false);
    await hosted.keyboard.press('Escape');
    await hosted.locator('#computer-filter').selectOption('');
    await hosted.locator('#scenario-filter').selectOption('icons');
    await hosted.locator('#sprint-filter').selectOption('a');
    await chart.getByRole('button', { name: 'RAM', exact: true }).focus();
    await hosted.keyboard.press('Enter');
    await assertRamTicks(chart, mbTicks);
    assert.deepEqual(await chart.locator('.chart-value').allTextContents(), ['400.6 MB', '0 MB', 'Unavailable']);
    const firstRun = chart.getByRole('button', { name: /Test station 1/ });
    const percentWidth = () => firstRun.locator('.chart-bar').evaluate(node => parseFloat(node.style.width));
    assert.ok(Math.abs(await percentWidth() - 400.556032 / 500 * 100) < 0.001);
    await hosted.locator('#compare-sprint').selectOption('b');
    const gbTicks = ['0 GB', '1.25 GB', '2.5 GB', '3.75 GB', '5 GB'];
    await assertRamTicks(chart, gbTicks);
    assert.deepEqual(await chart.locator('.chart-value').allTextContents(), ['0.401 GB', '0 GB', 'Unavailable', '4.295 GB']);
    assert.ok(Math.abs(await percentWidth() - 0.400556032 / 5 * 100) < 0.001);

    await hosted.setViewportSize({ width: 390, height: 844 });
    await hosted.locator('#language').click();
    await hosted.getByRole('button', { name: 'Türkçe' }).click();
    const trGbTicks = ['0 GB', '1,25 GB', '2,5 GB', '3,75 GB', '5 GB'];
    await assertRamTicks(chart, trGbTicks);
    await chart.getByText('4,295 GB', { exact: true }).waitFor();
    await hosted.setViewportSize({ width: 320, height: 844 });
    await assertRamTicks(chart, trGbTicks, ['0 GB', '2,5 GB', '5 GB']);
    assert.ok(await hosted.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await chart.getByRole('button', { name: /Test station 4/ }).focus();
    await hosted.keyboard.press('Enter');
    await dialog.getByRole('button', { name: 'RAM', exact: true }).focus();
    await hosted.evaluate(() => { window.sampleLabels.length = 0; });
    await hosted.keyboard.press('Enter');
    await assertSampleTicks(hosted, ['0 GB', '2 GB', '4 GB', '6 GB', '8 GB']);
    await dialog.getByText('Özel çalışma kümesi (GB) · 4 örneğin 3 tanesi', { exact: true }).waitFor();
    await dialog.locator('summary').click();
    assert.deepEqual(await dialog.locator('tbody td:last-child').allTextContents(), ['6,442 GB', '0 GB', '—', '1,074 GB']);
    await hosted.keyboard.press('Escape');
    assert.ok(await chart.getByRole('button', { name: /Test station 4/ }).evaluate(node => node === document.activeElement));
    await chart.getByRole('button', { name: 'CPU', exact: true }).click();
    await assertTicks(chart, tick => '%' + tick);
    await chart.getByText('%4,54', { exact: true }).waitFor();
    assert.ok(await hosted.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await hosted.setViewportSize({ width: 390, height: 844 });
    await hosted.locator('#scenario-filter').selectOption('large-ram');
    await chart.getByRole('button', { name: 'RAM', exact: true }).click();
    await assertRamTicks(chart, ['0 GB', '10.000 GB', '20.000 GB', '30.000 GB', '40.000 GB'],
        ['0 GB', '20.000 GB', '40.000 GB']);
    assert.deepEqual(await chart.locator('.chart-value').allTextContents(), ['25.165,824 GB']);
    assert.ok(await hosted.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    const offline = await browser.newPage({ locale: 'en-US', viewport: { width: 1200, height: 900 }, offline: true });
    offline.on('pageerror', error => errors.push(error.message));
    const [template, style, dictionary, app] = await Promise.all(['index.html', 'style.css', 'i18n.js', 'app.js']
        .map(file => read('local-dashboard/' + file)));
    // Match the exported page's CSP hash after the HTML parser normalizes line endings.
    const script = (dictionary + '\n' + await read('dashboard/timeline.js') + '\n' + app).replaceAll('\r\n', '\n');
    const snapshot = runs.map(run => ({
        ...run, computer: run.computerName, application: {}, displayed: {}, visible: {},
        configuredDurationMs: 4000,
        frameTimeline: {version: 1, startMs: 0, endMs: 2000, complete: false, frameMs: []},
        probeChecks: [{startMs: 0, endMs: 1300, outcome: 'timeout'}],
        gpuAdapters: [], memoryModules: [], screen: [], client: [], viewport: [],
        ramBytes: run.ramMiB === null ? null : run.ramMiB * 1048576,
    }));
    await offline.setContent(template.replace('@@LOCAL_STYLE@@', () => style)
        .replace('@@RESULT_DATA@@', () => JSON.stringify({ language: 'en', skipped: 0, runs: snapshot }))
        .replace('@@LOCAL_SCRIPT@@', () => script)
        .replace('@@SCRIPT_HASH@@', createHash('sha256').update(script).digest('base64')));
    const history = offline.locator('#history');
    await offline.getByText('Longest observed gap including window edges · 2 s', { exact: true }).waitFor();
    await offline.getByText(/Frame observation was partial/).waitFor();
    await offline.locator('#metric').selectOption('cpu');
    await assertTicks(history, tick => tick + '%');
    await assertReadings(history, '.chart-track.missing');
    await history.getByText(/2 of 3 runs measured.*all logical processors/).waitFor();
    const zero = history.getByRole('button', { name: /Test station 2/ });
    await zero.focus();
    await offline.keyboard.press('Enter');
    await offline.locator('#metrics .cpu .value', { hasText: /^0%$/ }).waitFor();
    await offline.locator('#metric').selectOption('ram');
    assert.equal(await history.locator('#cpu-axis').isVisible(), false);
    await offline.locator('#metric').selectOption('cpu');
    await offline.setViewportSize({ width: 390, height: 844 });
    await offline.locator('#language').selectOption('tr');
    await offline.getByText('Pencere sınırları dahil en uzun karesiz süre · 2 s', { exact: true }).waitFor();
    await assertTicks(history, tick => '%' + tick);
    await history.getByText('%4,54', { exact: true }).waitFor();
    assert.ok(await offline.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS hosted and offline CPU capacity charts and hosted adaptive MB/GB scales, gaps, conversion, keyboard, EN/TR and narrow viewport.');
} finally {
    await browser.close();
}
