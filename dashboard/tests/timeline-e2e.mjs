import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.MAPBENCH_TEST_CHROME });
try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addStyleTag({ path: 'dashboard/style.css' });
    const code = await readFile('dashboard/timeline.js', 'utf8');
    await page.addScriptTag({ type: 'module', content: code + '\nwindow.fixture = { measurementTimeline, comparableRepeats, windowStats, frameIntervals };' });
    await page.waitForFunction(() => window.fixture);
    const stats = await page.evaluate(() => {
        const { measurementTimeline, comparableRepeats, windowStats, frameIntervals } = window.fixture;
        const frames = { source: 'fixture', complete: true, startMs: 0, endMs: 1000, frameMs: [100, 100, 200, 350, 400] };
        const samples = [{ atMs: 100, intervalMs: 100, targetCpuPercent: 10, ramMiB: 100 },
            { atMs: 400, intervalMs: 300, targetCpuPercent: 50, gpu3dPercent: 75, ramMiB: 200 }];
        const run = (n, group = 'same') => ({ id: n, frameTimeline: frames, configuredDurationMs: 1000, resourceIntervals: samples,
            repetition: { group, eligible: true, repetitions: 3, repetition: n } });
        const one = run(1), two = run(2), three = run(3);
        three.frameTimeline = { ...frames, frameMs: [50, 150, 250, 350] };
        const runs = [three, one, two, run(2, 'other')];
        const peers = comparableRepeats(one, runs);
        document.body.replaceChildren(measurementTimeline({ frames, samples, durationMs: 1000, peers, repetition: one.repetition, language: 'tr' }));
        const trace = { frames, samples, gaps: frameIntervals(frames) };
        const many = { ...frames, frameMs: Array.from({ length: 21 }, (_, i) => i * 12) };
        return { full: windowStats(trace, 0, 1000, 100), inside: windowStats(trace, 210, 300, 100),
            outside: windowStats(trace, 600, 800, 100), duplicates: comparableRepeats(one, [...runs, two]).length,
            partial: comparableRepeats({ ...one, frameTimeline: { ...frames, complete: false } }, runs).length,
            p95: windowStats({ ...trace, frames: many, gaps: frameIntervals(many) }, 0, 1000, 100).p95 };
    });
    assert.deepEqual(stats.full, { count: 5, fps: 5, long: 1, share: 50, longest: 150, p95: null, cpu: 40, gpu: 75, ram: 175 });
    assert.equal(stats.inside.share, 100);
    assert.equal(stats.inside.longest, null);
    assert.match(await page.locator('.time-stats').first().textContent(), /En uzun kare aralığı 150 ms/);
    assert.equal(stats.inside.fps, 0);
    assert.equal(stats.outside.share, null);
    assert.equal(stats.outside.ram, null);
    assert.equal(stats.duplicates, 1);
    assert.equal(stats.partial, 0);
    assert.equal(stats.p95, 12);
    const summary = page.locator('.time-summary');
    assert.match(await summary.innerText(), /2\/3/);
    await page.locator('.time-controls select').selectOption('150');
    assert.match(await summary.innerText(), /0\/3/);
    const lane = page.locator('.time-lane svg').nth(1);
    await lane.scrollIntoViewIfNeeded();
    const { x, y, width } = await lane.boundingBox();
    await page.mouse.move(x + width * .6, y + 12);
    await page.mouse.down();
    await page.mouse.move(x + width * .2, y + 12);
    await page.mouse.up();
    const widths = await page.locator('.time-band').evaluateAll(nodes => nodes.map(n => +n.getAttribute('width')));
    assert.ok(widths.length >= 3 && widths.every(n => Math.abs(n - 400) <= 2));
    const start = page.locator('.time-controls input').first();
    await start.fill('0.1');
    await start.press('Enter');
    assert.match(await summary.innerText(), /^0,1 s/);
    await page.locator('.time-controls button').click();
    assert.equal(await start.inputValue(), '0');
    await page.setViewportSize({ width: 360, height: 840 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.argv[2]) {
        await page.setViewportSize({ width: 1250, height: 1040 });
        await page.goto(pathToFileURL(process.argv[2]).href);
        await page.waitForSelector('.time-stats');
        console.log(await page.locator('.time-stats').allTextContents());
        if (process.argv[3]) await page.locator('.measurement-timeline').screenshot({ path: process.argv[3] });
        await page.locator('#language').selectOption('en');
        await page.locator('.time-controls input').first().fill('4');
        await page.locator('.time-controls input').first().press('Enter');
        assert.match(await summary.innerText(), /^4 s/);
        await page.setViewportSize({ width: 375, height: 840 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    console.log('PASS Frame gaps, sample weighting, aligned repeats, range drag, keyboard and mobile.');
} finally {
    await browser.close();
}
