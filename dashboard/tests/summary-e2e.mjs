import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const chrome = process.env.MAPBENCH_TEST_CHROME;
if (!chrome) throw new Error('Set MAPBENCH_TEST_CHROME to the Chrome executable.');

const address = 'http://benchmark.test/test/';
const renderSize = { width: 1920, height: 1080 };
const fallbackSize = { width: 1366, height: 768 };
const targets = [
    { id: 'web', version: '3.4.0', name: 'Web viewer', kind: 'web' },
    { id: 'java', version: '4.2.0', name: 'Java viewer', kind: 'java' },
    { id: 'java', version: '2.8.0', name: 'Java viewer', kind: 'java' },
    { id: 'native', version: '1.0.0', name: 'Native preview', kind: 'native' },
    { id: 'atlas-renderer', version: '2.0.0', name: 'Atlas Renderer', kind: 'java' },
    { id: 'canvas-viewer', version: '1.0.3', name: 'Canvas Viewer', kind: 'web' },
    { id: 'vector-viewer', version: '1.0.3', name: 'Vector Viewer', kind: 'java' },
];
const scenarios = [
    { id: 'panzoom', version: '2.0.0', name: 'Camera motion', translations: { tr: { name: 'Kamera hareketi' } } },
    { id: 'panzoom', version: '1.0.0', name: 'Camera motion' },
    { id: 'icons', version: '1.0.0', name: 'Moving sprites' },
    { id: 'icons', version: '1.1.0', name: 'Moving sprites' },
    { id: 'particles', version: '1.0.0', name: '50,000 particles' },
    { id: 'frame-outcomes', version: '1.0.0', name: 'Custom frame outcomes' },
    { id: 'observed-fps', version: '1.0.0', name: 'Observed frame rate' },
    { id: 'resource-load', version: '1.0.0', name: 'Resource load test' },
    { id: 'outline', version: '1.0.0', name: 'Outline update' },
    { id: 'device-comparison', version: '1.0.0', name: 'Device comparison test' },
    { id: 'standalone-pairs', version: '1.0.0', name: 'Standalone shared suites' },
    { id: 'pairing-reasons', version: '1.0.0', name: 'Pairing reasons' },
    { id: 'three-targets', version: '1.0.0', name: 'Three target applications' },
    { id: 'six-targets', version: '1.0.0', name: 'Six target applications' },
];
const geforce = 'NVIDIA GeForce RTX 4070';
const radeon = 'AMD Radeon RX 7800 XT';
const intel = 'Intel Iris Xe Graphics';
const run = (id, application, effectiveFps, gpu, fields = {}) => {
    const info = targets[application];
    const now = '2026-11-25T10:00:00Z';
    return {
        id, target: info.id, targetVersion: info.version, targetKind: info.kind, visible: true,
        scenario: 'panzoom', scenarioVersion: '2.0.0', effectiveFps, effectiveFpsMethod: 'ocr',
        gpu, gpuStatus: gpu ? 'observed' : 'unverified', computerName: 'QA workstation A',
        recordedUtc: now, status: 'complete', displayChanged: false, screen: renderSize,
        viewport: renderSize, client: renderSize, sampleCount: 6, sprintId: 'qa-period-nov',
        benchmarkTiming: { warmupMs: 5000, durationMs: 15000, captureMs: 7500 },
        hudFps: { count: 6, attempts: 8, windowMs: 10000 },
        sprintName: 'November acceptance', ...fields,
    };
};
const workstationB = { computerName: 'QA workstation B', sprintId: null, sprintName: null };
const workstationC = { computerName: 'QA workstation C' };
const rendererRun = (id, application, fps, gpu, fields = {}) => run(id, application, fps, gpu, {
    scenario: 'icons', scenarioVersion: '1.1.0', ...fields,
});
const particle = (id, effectiveFpsReason, fields = {}) => run(id, 0, null, intel, {
    scenario: 'particles', scenarioVersion: '1.0.0', effectiveFpsReason,
    status: 'partial', hudFps: { count: 0, attempts: 9, windowMs: 8500 }, ...fields,
});
const frameOutcome = (id, computerName, fps, fields = {}) => run(id, 0, fps, intel, {
    scenario: 'frame-outcomes', scenarioVersion: '1.0.0', effectiveFpsMethod: 'custom',
    effectiveFpsSource: 'scene_draw_complete', computerName, hudFps: null,
    benchmarkTiming: { warmupMs: 0, durationMs: 600000, captureMs: 0 }, ...fields,
});
const observedScenario = {
    scenario: 'observed-fps', effectiveFpsSource: 'opengl_swap_complete',
    benchmarkTiming: { warmupMs: 5000, durationMs: 20000, captureMs: 10000 }, durationMs: 20000, effectiveFpsWindowMs: 20000,
};
const resourceStats = (meanPercent, peakPercent, count = 4) => ({ meanPercent, peakPercent, count, validMs: count * 1000 });
const gpuLoad = {
    logicalProcessors: ['0:0', '0:1'], assessment: 'gpu_likely',
    summary: { logicalCpu: [resourceStats(14.67, 32, 3), resourceStats(40, 55)],
        targetThread: resourceStats(27.5, 35), gpu3d: resourceStats(97, 100),
        pairedSamples: 4, pairedMs: 4000, gpuLimitedMs: 4000, cpuLimitedMs: 0, bothBusyMs: 0 },
};
const resourceRun = (id, computerName, fields) => run(id, 0, 5, geforce, {
    scenario: 'resource-load', scenarioVersion: '1.0.0', computerName, cpuPercent: 12.4,
    benchmarkTiming: { warmupMs: 0, durationMs: 4000, captureMs: 2000 }, ...fields,
});
const pairedRun = (id, application, fps, deviceComparisonKey, fields = {}) => run(id, application, fps, geforce, {
    scenario: 'device-comparison', scenarioVersion: '1.0.0', deviceComparisonKey,
    effectiveFpsMethod: 'presentmon', effectiveFpsSource: 'PresentMon.v2.ETW',
    effectiveFpsScope: 'target_window_pid_single_swap_chain', effectiveFpsVersion: '2.6.0', ...fields,
});
const customDraws = { effectiveFpsMethod: 'custom', effectiveFpsSource: 'scene_draw_complete', effectiveFpsScope: 'target_application_report' };
const customSwaps = { ...customDraws, effectiveFpsSource: 'opengl_swap_complete' };
const standalonePair = { ...customDraws, scenario: 'standalone-pairs', scenarioVersion: '1.0.0', sprintId: null, sprintName: null,
    deviceComparisonKey: 'standalone-suite-a', applicationComparisonKey: 'standalone-same-settings',
    deviceComparisonEvidence: { suite: 'suite-a', fields: { binding: 'scope-a-binding' } } };
const differentBindings = { ...standalonePair, scenario: 'pairing-reasons' };
const threeTargets = {
    scenario: 'three-targets', scenarioVersion: '1.0.0', deviceComparisonKey: 'three-target-intel',
    applicationComparisonKey: 'three-target-intel',
    ...customSwaps, benchmarkTiming: { warmupMs: 3000, durationMs: 4000, captureMs: 3000 },
};
const sixTargets = { scenario: 'six-targets', scenarioVersion: '1.0.0' };
const runs = [
    run('standalone-web', 0, 30, intel, { ...standalonePair, effectiveFpsSource: 'example_canvas_ready' }),
    run('standalone-java', 1, 40, intel, { ...standalonePair, effectiveFpsSource: 'example_window_painted' }),
    run('standalone-other-suite', 3, 50, intel, { ...standalonePair, deviceComparisonKey: 'standalone-suite-b',
        deviceComparisonEvidence: { suite: 'suite-b', fields: { binding: 'scope-b-binding' } } }),
    run('standalone-retry', 0, 900, intel, { ...standalonePair, benchmarkRetry: true, recordedUtc: '2026-11-26T10:00:00Z' }),
    run('binding-web', 0, 22, intel, differentBindings),
    run('binding-java', 1, 33, intel, { ...differentBindings, deviceComparisonKey: 'standalone-suite-a-different',
        deviceComparisonEvidence: { suite: 'suite-a', fields: { binding: 'scope-a-another-binding' } } }),
    run('binding-unverified-gpu', 3, 44, intel, { ...differentBindings, deviceComparisonKey: null,
        comparisonBlocker: 'gpu_unverified',
        deviceComparisonEvidence: { suite: 'suite-a', reason: 'gpu_unverified' } }),
    run('atlas-renderer-intel', 4, 60, intel, { ...threeTargets, cpuPercent: 12.5, ramMiB: 512 }),
    run('canvas-intel', 5, 24.75, intel, {
        ...threeTargets, effectiveFpsSource: 'web_frame_complete', cpuPercent: 0, ramMiB: 0,
    }),
    run('vector-viewer-intel', 6, 58.25, intel, { ...threeTargets, effectiveFpsSource: 'jogl_display_complete', ramMiB: 384 }),
    run('atlas-renderer-intel-earlier', 4, 55, intel, {
        ...threeTargets, recordedUtc: '2026-11-12T10:00:00Z', status: 'partial', cpuPercent: 25, ramMiB: 832,
        sprintId: null, sprintName: null, applicationComparisonKey: 'earlier-period-intel',
    }),
    run('atlas-renderer-intel-later', 4, 56, intel, {
        ...threeTargets, recordedUtc: '2026-11-26T10:00:00Z', deviceComparisonKey: 'atlas-renderer-intel-retry', cpuPercent: 12.5, ramMiB: 512,
    }),
    run('canvas-other-gpu', 5, 99, geforce, {
        ...threeTargets, recordedUtc: '2026-11-26T10:00:00Z', deviceComparisonKey: 'canvas-other-gpu',
        applicationComparisonKey: 'canvas-other-gpu', cpuPercent: 0, ramMiB: 0,
    }),
    run('canvas-other-settings', 5, 800, intel, {
        ...threeTargets, recordedUtc: '2026-11-26T10:00:00Z',
        deviceComparisonKey: 'canvas-other-settings', applicationComparisonKey: 'canvas-other-settings',
    }),
    run('atlas-renderer-selected-retry', 4, 900, intel, {
        ...threeTargets, recordedUtc: '2026-11-26T11:00:00Z', benchmarkRetry: true,
        benchmarkPeriod: { bundleId: 'atlas-renderer' }, cpuPercent: 12.5, ramMiB: 512,
    }),
    run('web-quick', 0, 190, geforce, { benchmarkTiming: { warmupMs: 3000, durationMs: 4000, captureMs: 3000 } }),
    run('web-rtx-repeat', 0, 102.2, geforce, { ...workstationC, recordedUtc: '2026-11-25T10:00:00.000000250Z', cpuPercent: 60 }),
    run('web-rtx-best', 0, 116.4, geforce, { gpuStatus: 'verified', recordedUtc: '2026-11-25T10:00:00.000000100Z', cpuPercent: 20 }),
    run('java-rtx', 1, 88.5, geforce),
    run('legacy-rtx', 2, 52.7, geforce),
    run('legacy-rtx-last-no-hud', 2, null, geforce, {
        recordedUtc: '2026-11-26T10:00:00Z', hudFps: null, effectiveFpsReason: 'hud_ocr_not_recorded',
    }),
    run('web-radeon', 0, 109.2, radeon, { ...workstationB, cpuPercent: 0, ramMiB: 500 }),
    run('java-radeon', 1, 111.1, radeon, workstationB),
    run('legacy-radeon', 2, 47.3, radeon, workstationB),
    run('web-intel', 0, 57.2, intel, { ...workstationC, cpuPercent: 90, ramMiB: 1000 }),
    run('java-intel', 1, 42.9, intel, workstationC),
    run('legacy-intel', 2, 23.5, intel, workstationC),
    run('native-zero', 3, 0, intel, workstationC),
    run('unknown', 1, null, radeon, {
        gpuStatus: 'verified', recordedUtc: '2026-11-26T11:00:00Z', status: 'partial',
        effectiveFpsReason: 'hud_ocr_target_unresponsive', hudFps: { count: 0, attempts: 8, windowMs: 10000 },
    }),
    run('unverified-gpu', 2, 41.7, 'Unverified adapter', { gpuStatus: 'unverified' }),
    run('changed-display', 0, 999, 'Changing display adapter', { displayChanged: true }),
    run('failed', 0, 998, geforce, { status: 'failed', recordedUtc: '2026-11-26T12:00:00Z' }),
    run('unknown-size', 0, 997, geforce, { viewport: null, client: null, recordedUtc: '2026-11-26T12:00:00Z' }),
    run('presentmon', 0, 121, intel, { effectiveFpsMethod: 'presentmon', recordedUtc: '2026-11-26T12:20:00Z' }),
    run('custom-frames', 0, 996, intel, { effectiveFpsMethod: 'custom', effectiveFpsSource: 'opengl_swap_complete', effectiveFpsVersion: '1',
        hudFps: null, recordedUtc: '2026-11-26T14:00:00Z', ramMiB: 250, status: 'partial' }),
    run('custom-draws', 1, 990, intel, { effectiveFpsMethod: 'custom', effectiveFpsSource: 'scene_draw_complete', hudFps: null,
        recordedUtc: '2026-11-26T13:00:00Z' }),
    run('web-pre-ocr-only', 0, null, 'Archived adapter', { hudFps: null, effectiveFpsReason: 'hud_ocr_not_recorded' }),
    run('smaller-client', 0, 144, geforce, { viewport: null, client: fallbackSize, recordedUtc: '2026-11-26T12:00:00Z' }),
    run('full-size-window', 0, 155, geforce, { viewport: null, recordedUtc: '2026-11-26T12:00:00Z' }),
    run('old-scenario', 0, 166, geforce, { scenarioVersion: '1.0.0' }),
    run('other-scenario', 1, 198, geforce, { scenario: 'icons', scenarioVersion: '1.0.0' }),
    ...[1, 3, 4, 5, 6].map(application =>
        run(`wide-chart-${application}`, application, 10 + application, intel, { ...sixTargets, cpuPercent: 1, ramMiB: 64 })),
    ...[
        ['08', 10, 10, 128], ['09', 20, 0, null], ['10', 30, null, 256, customDraws],
        ['11', null, 30, 512], ['12', 40, 40, 0],
    ].map(([hour, fps, cpuPercent, ramMiB, frameSource]) => run(`history-${hour}`, 0, fps, intel, {
        ...sixTargets, ...frameSource, recordedUtc: `2026-11-24T${hour}:00:00Z`, cpuPercent, ramMiB,
    })),
    run('other-computer-reference', 0, 60, radeon, { ...sixTargets, computerName: workstationB.computerName }),
    rendererRun('chrome-nvidia-renderer', 0, 59.95, null, {
        renderGpu: geforce, renderGpuStatus: 'verified', activeGpuNames: [intel, geforce],
    }),
    rendererRun('chrome-intel-renderer', 0, 60.09, intel, { renderGpu: intel, renderGpuStatus: 'verified' }),
    rendererRun('chrome-renderer-unavailable', 0, 174, intel, { renderGpu: null, renderGpuStatus: 'unavailable' }),
    rendererRun('java-intel-renderer', 1, 36.14, intel, { renderGpu: intel, renderGpuStatus: 'verified' }),
    rendererRun('java-nvidia-renderer', 1, 39.08, null, {
        renderGpu: geforce, renderGpuStatus: 'verified', activeGpuNames: [intel, geforce],
    }),
    rendererRun('java-renderer-unavailable', 1, 127, intel, { renderGpu: null, renderGpuStatus: 'unavailable' }),
    run('unpublished', 0, 995, 'Private unpublished adapter', { visible: false }),
    particle('particle-overlay-only', 'hud_ocr_frame_progress_unverified'),
    particle('particle-late-freeze', 'hud_ocr_frame_progress_unverified', {
        computerName: 'QA hybrid workstation', gpu: null, gpuStatus: 'unverified', activeGpuNames: [intel, geforce],
    }),
    particle('particle-no-hud', 'hud_ocr_unreadable', { status: 'complete' }),
    particle('particle-early-exit', 'target_exited_early', { viewport: null, client: null, gpu: geforce }),
    particle('particle-zero', null, { effectiveFps: 0, status: 'complete' }),
    particle('particle-small', 'hud_ocr_target_window_changed', { viewport: null, client: fallbackSize }),
    frameOutcome('custom-sparse', 'QA sparse frames', 2 / 600, {
        effectiveFpsCount: 2, effectiveFpsWindowMs: 600000,
        frameTimes: { sampleCount: 1, p50Ms: 180000, p95Ms: null, p99Ms: null },
    }),
    frameOutcome('final-count', 'QA final count', 0.05, {
        ...observedScenario, effectiveFpsScope: 'target_application_report', effectiveFpsCount: 1,
    }),
    frameOutcome('trace-count', 'QA observed count', 0.1, {
        ...observedScenario, status: 'partial', effectiveFpsScope: 'observed_frame_lower_bound',
        effectiveFpsReason: 'custom_frame_report_missing', effectiveFpsCount: 2, recordedUtc: '2026-11-26T18:00:00Z',
        frameTimeline: { version: 1, source: 'opengl_swap_complete', frameMs: [1300, 1800], startMs: 30, endMs: 2300, complete: false },
    }),
    frameOutcome('custom-zero', 'QA zero frames', 0, { effectiveFpsCount: 0, effectiveFpsWindowMs: 600000 }),
    frameOutcome('custom-missing', 'QA missing report', null, { status: 'partial', effectiveFpsReason: 'custom_frame_report_missing' }),
    frameOutcome('custom-stalled', 'QA stalled renderer', null, {
        status: 'partial', effectiveFpsReason: 'custom_frame_report_missing', durationMs: 600000,
        cpuPercent: 8.47, cpuLogicalProcessors: 12, cpuSampleCount: 21, samplePeriodMs: 1000, captureAtMs: 10250,
        imageUrl: 'api/runs/custom-stalled/capture.png', gpu3dPeak: { percent: 74.5, activeSampleCount: 4 },
        targetLiveness: { source: 'chrome_cdp_renderer_main_thread', status: 'unresponsive', samples: 10, unresponsiveSamples: 9, reason: null },
    }),
    frameOutcome('custom-recovered', 'QA frame report with response failures', 0.5, {
        effectiveFpsCount: 300, effectiveFpsWindowMs: 600000, durationMs: 600000,
        targetLiveness: { source: 'chrome_cdp_renderer_main_thread', status: 'unresponsive', samples: 10, unresponsiveSamples: 3, reason: null },
        resourceLoad: { logicalProcessors: [], assessment: 'unresponsive', summary: {
            logicalCpu: [], targetThread: resourceStats(null, null, 0), gpu3d: resourceStats(null, null, 0),
            pairedSamples: 0, pairedMs: 0, gpuLimitedMs: 0, cpuLimitedMs: 0, bothBusyMs: 0,
        } },
    }),
    frameOutcome('custom-readiness-timeout', 'QA readiness timeout', null, { status: 'failed', effectiveFpsReason: 'target_ready_timeout' }),
    resourceRun('resource-gpu', 'QA verified GPU load', {
        resourceLoad: gpuLoad, resourceAssessment: 'gpu_likely', recordedUtc: '2026-11-25T11:00:00Z',
        frameTimeline: { version: 1, startMs: 100, endMs: 3500, frameMs: [200, 300, 2300, 2450], complete: false },
        probeChecks: [{ startMs: 0, endMs: 50, outcome: 'response' }, { startMs: 150, endMs: 1200, outcome: 'timeout' },
            { startMs: 1300, endMs: 1310, outcome: 'response' }, { startMs: 2000, endMs: 3300, outcome: 'timeout' }],
        series: Array.from({ length: 4 }, (_, index) => ({ atMs: (index + 1) * 1000, intervalMs: 1000, ramMiB: 256,
            cpuPercent: 12.4, cpuLogicalPercent: [[12, 32, null, 0][index], 25 + 10 * index],
            targetThreadPercent: 20 + 5 * index, gpu3dPercent: 94 + 2 * index })),
    }),
    resourceRun('resource-legacy', 'QA legacy resource record', { resourceLoad: null }),
    run('outline-quick', 0, null, geforce, { scenario: 'outline', scenarioVersion: '1.0.0', cpuPercent: 0, ramMiB: 125.5,
        benchmarkTiming: { warmupMs: 3000, durationMs: 4000, captureMs: 3000 }, effectiveFpsReason: 'hud_ocr_unreadable' }),
    run('outline-incomplete', 0, 390, geforce, { scenario: 'outline', scenarioVersion: '1.0.0',
        repetition: { group: 'outline', repetition: 1, repetitions: 3, eligible: true } }),
    pairedRun('device-a-web', 0, 55, 'batch-a', { cpuPercent: 18.25, ramMiB: 400 }),
    pairedRun('device-a-java', 1, 0, 'batch-a'),
    pairedRun('device-b-web', 0, 46, 'batch-b', { computerName: workstationB.computerName, ...customDraws }),
    pairedRun('device-b-java', 1, 39, 'batch-b', { computerName: workstationB.computerName, ...customSwaps }),
    pairedRun('device-b-native-failed', 3, null, 'batch-b', {
        computerName: workstationB.computerName, status: 'failed', effectiveFpsReason: 'target_exited_early',
    }),
    pairedRun('device-b-web-another-batch', 0, 150, 'batch-b-latest', {
        computerName: workstationB.computerName, recordedUtc: '2026-11-25T12:00:00Z',
    }),
    pairedRun('device-historical', 3, 80, null),
    pairedRun('device-other-size', 2, 65, 'batch-other-size', { viewport: fallbackSize }),
    ...[10, 48, 195].map((fps, index) => pairedRun('device-repeat-web-' + index, 0, fps, 'batch-repeat', {
        repetition: { group: 'device-repeat-web', repetition: index + 1, repetitions: 3, eligible: true },
        frameTimeline: { version: 1, source: 'presentmon', complete: true, startMs: 0, endMs: 15000,
            frameMs: index === 0 ? [10, 60, 110] : [10, 60, 250] },
    })),
    ...[75, 60].map((fps, index) => pairedRun('device-repeat-java-' + index, 1, fps, 'batch-repeat', {
        recordedUtc: `2026-11-25T10:00:0${index}Z`,
        repetition: { group: 'device-repeat-java', repetition: index + 1, repetitions: 3, eligible: true },
    })),
];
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
const admin = { user: 'qa-admin', role: 'admin', modules: [], csrf: 'qa-token' };
const guest = { user: null, modules: [] };

const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
    const page = await browser.newPage({ locale: 'tr-TR', viewport: { width: 1440, height: 1000 } });
    const errors = [];
    const fetches = [];
    let identity = guest;
    let publicHardware = false;
    let hasRuns = true;
    let holdGuestReload;
    page.on('pageerror', error => errors.push(error.message));
    const exposed = item => {
        if (publicHardware || identity === admin) return item;
        const { resourceLoad, resourceAssessment, frameTimeline, probeChecks, series, ...visible } = item;
        return { ...visible, gpu: null, renderGpu: null, renderGpuStatus: null, activeGpuNames: null, gpu3dPeak: null, cpuLogicalProcessors: null,
            series: series?.map(({ atMs, cpuPercent, ramMiB }) => ({ atMs, cpuPercent, ramMiB })) };
    };
    await page.route(address + '**', async route => {
        const path = new URL(route.request().url()).pathname.slice('/test/'.length);
        if (path === 'api/session') return route.fulfill({ json: identity });
        if (path === 'api/contexts') return route.fulfill({ json: { contexts: [{ id: 'shared', name: 'Shared benchmark' }] } });
        if (path === 'api/client-bundles') return route.fulfill({ json: { revision: null, bundles: [] } });
        if (path === 'api/benchmark-periods') return route.fulfill({ json: { activePeriodId: null, periods: [] } });
        if (path === 'api/login') {
            identity = admin;
            return route.fulfill({ json: admin });
        }
        if (path === 'api/logout') {
            identity = guest;
            return route.fulfill({ json: guest });
        }
        if (path === 'api/runs') {
            const visible = hasRuns ? runs.filter(item => item.visible).map(item => {
                const { resourceLoad, frameTimeline, probeChecks, series, ...summary } = exposed(item);
                return summary;
            }) : [];
            if (holdGuestReload && identity === guest) await holdGuestReload;
            return route.fulfill({ json: { runs: visible, bundle: null } });
        }
        if (path === 'api/runs/custom-stalled/capture.png') {
            return route.fulfill({ contentType: 'image/png', body: Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD4sAAAAASUVORK5CYII=', 'base64',
            ) });
        }
        if (path.startsWith('api/runs/')) {
            const id = decodeURIComponent(path.slice('api/runs/'.length));
            fetches.push(id);
            const item = runs.find(item => item.id === id && item.visible);
            assert.ok(item, 'Run details must only request visible runs');
            const visible = exposed(item);
            return route.fulfill({ json: { ...visible, series: visible.series || [] } });
        }
        if (path === 'api/targets') return route.fulfill({ json: { targets } });
        if (path === 'api/scenarios') return route.fulfill({ json: { scenarios } });
        if (path === 'api/release') return route.fulfill({ json: { bundle: null } });
        assert.ok(files.has(path), 'Unexpected dashboard request ' + path);
        const [name, contentType] = files.get(path);
        const body = await readFile(new URL('../' + name, import.meta.url));
        return route.fulfill({ body, contentType });
    });

    const heading = name => page.getByRole('heading', { name, level: 1, exact: true });
    const view = page.locator('.summary-page');
    const applications = page.locator('#summary-targets');
    const gpus = page.locator('#summary-gpus');
    const gpuMode = gpus.locator('#summary-gpu-mode');
    const gpuGroup = gpus.locator('[data-gpu]');
    const bar = (chart, id) => chart.locator('button.summary-bar[data-run-id="' + id + '"]');
    const ids = chart => chart.locator('button.summary-bar[data-run-id]').evaluateAll(
        bars => bars.map(button => button.dataset.runId),
    );
    const scenario = page.locator('#summary-scenario');
    const timing = page.locator('#summary-timing');
    const size = page.locator('#summary-render-size');
    const computer = page.locator('#summary-computer');
    const period = page.locator('#summary-period');
    const filterToggle = page.locator('.summary-filter-toggle');
    const openFilters = async () => {
        if (await filterToggle.getAttribute('aria-expanded') === 'false') await filterToggle.click();
    };
    const best = ['web-rtx-best', 'java-radeon', 'legacy-rtx', 'native-zero'];
    const recentTable = page.getByRole('table', { name: 'Latest measurements by application' });
    const performance = page.locator('#summary-performance');
    const performanceCharts = performance.locator('.summary-performance-chart');
    const performanceChart = metric => performance.locator(`.summary-performance-chart[data-metric="${metric}"]`);
    const performanceRows = metric => performanceChart(metric).locator('li[data-target]');
    const performanceRow = (metric, target) => performanceRows(metric).and(page.locator(`[data-target="${target}"]`));
    const performanceBar = 'progress.summary-performance-bar';
    const historyRows = (metric, target) => performanceChart(metric)
        .locator(`ul.summary-history-groups li.summary-history-app[data-target="${target}"] .summary-performance-row`);
    const environment = page.locator('details.summary-environment-details');
    const environmentOpen = () => environment.evaluate(element => element.open);
    const openEnvironment = async () => {
        await environment.waitFor();
        if (!await environmentOpen()) await environment.locator('summary').click();
    };
    const primary = page.locator('#summary-scenario-fps');
    const metric = name => primary.locator('[role=group]').getByRole('button', { name, exact: true });
    const primaryRuns = primary.locator('button[data-run-id]');
    const primaryRunIds = () => primaryRuns.evaluateAll(buttons => buttons.map(button => button.dataset.runId));
    const activityChart = page.locator('#summary-activity');
    const activityWindow = activityChart.getByLabel('Activity window', { exact: true });
    const collapsedFilters = page.locator('.summary-filter-selection');
    const filterLabels = () => page.locator('#summary-filter-fields label').evaluateAll(fields => fields.map(field => [
        field.querySelector('span').textContent, field.querySelector('select').selectedOptions[0].textContent,
    ]));
    const collapsedFilterLabels = () => collapsedFilters.locator('div').evaluateAll(items => items.map(item => [
        item.querySelector('dt').textContent, item.querySelector('dd').textContent,
    ]));
    const dialog = page.getByRole('dialog');
    const detailed = page.locator('details.summary-detailed-fps');
    const openDetailed = async () => {
        await detailed.waitFor();
        if (!await detailed.evaluate(element => element.open)) await detailed.locator('summary').click();
    };
    const assertSummaryOrder = async () => {
        const [charts, table, paired, activity] = await Promise.all(
            [performance, recentTable, environment, activityChart].map(panel => panel.boundingBox()),
        );
        assert.ok(charts.y + charts.height <= table.y, 'Performance charts stay above the latest measurements table');
        assert.ok(charts.y + charts.height <= activity.y, 'Performance charts stay above activity');
        assert.ok(table.y + table.height <= paired.y, 'Paired measurements stay below the latest measurements table');
    };

    await page.goto(address);
    await view.waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), 'en',
        'A fresh dashboard starts in English even when the browser uses Turkish');
    assert.equal(await page.locator('#title').innerText(), 'Summary');
    await page.goto(address + '?lang=tr');
    await heading('Özet').waitFor();
    assert.deepEqual(await page.evaluate(async () => {
        const { profileLabel, profileKey } = await import('./summary.js');
        const { translate } = await import('./i18n.js');
        const label = (profile, durationMs = 4000, captureMs = 3000) => profileLabel(
            profileKey({ benchmarkTiming: { profile, warmupMs: 3000, durationMs, captureMs } }),
            (key, params) => translate(key, params, summaryMessages));
        const summaryMessages = (await import('./summary.js')).default.messages;
        return [label('quick', 8000, 6000), label('custom'), label('standard'), label(undefined)];
    }), ['Hızlı · 3 / 8 / 6 sn', 'Özel süre · 3 / 4 / 3 sn', 'Standart · 3 / 4 / 3 sn', '3 / 4 / 3 sn']);
    await page.goto(address + '?lang=en');
    await heading('Summary').waitFor();
    await page.goto(address);
    await page.locator('.brand img').evaluate(image => image.decode());
    assert.equal(await page.locator('.brand img').getAttribute('src'), await page.locator('link[rel=icon]').getAttribute('href'));
    await heading('Summary').waitFor();
    assert.equal(await page.title(), 'Benchmark Studio · Summary');
    assert.equal(await page.getByRole('link', { name: 'Summary', exact: true }).getAttribute('aria-current'), 'page');
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await filterToggle.getAttribute('aria-expanded'), 'true');
    const filters = [scenario, timing, size, computer, period];
    const defaultFilters = await Promise.all(filters.map(filter => filter.inputValue()));
    await performance.waitFor();
    assert.equal(await view.locator('.summary-coverage, .summary-stats').count(), 0);
    assert.equal(await environmentOpen(), false);
    for (const name of ['FPS', 'CPU', 'RAM']) {
        await performance.getByRole('heading', { name: 'Average ' + name, exact: true }).waitFor();
        assert.deepEqual(await performanceRows(name.toLowerCase()).evaluateAll(rows => rows.map(row => row.dataset.target).sort()),
            ['java', 'java', 'native', 'web'], 'Show one column per application version');
    }
    const webFps = performanceRow('fps', 'web');
    const webAverage = (116.4 + 109.2 + 102.2) / 3;
    const webCpuAverage = (20 + 0 + 60) / 3;
    const webRamAverage = (250 + 500 + 1000) / 3;
    for (const [name, average] of [['fps', webAverage], ['cpu', webCpuAverage], ['ram', webRamAverage]]) {
        const row = performanceRow(name, 'web');
        assert.ok(Math.abs(await row.locator(performanceBar).evaluate(progress => progress.value) - average) < 1e-8,
            `Each computer contributes its newest valid ${name.toUpperCase()} reading`);
        await row.locator('.summary-performance-meta').getByText('3 computers', { exact: true }).waitFor();
    }
    assert.equal(await webFps.locator('.summary-performance-range').innerText(), 'Min 102.2 · Max 116.4');
    const averageButton = webFps.getByRole('button');
    await averageButton.press('Enter');
    await dialog.getByRole('heading', { name: 'Average FPS · Web viewer · v3.4.0', exact: true }).waitFor();
    const contributors = dialog.getByRole('table', { name: 'View contributing measurements' });
    assert.deepEqual(await contributors.locator('tbody tr').evaluateAll(rows => rows.map(row =>
        [row.cells[0].textContent, row.cells[1].textContent])), [
        ['QA workstation A', '116.4'], ['QA workstation B', '109.2'], ['QA workstation C', '102.2'],
    ]);
    await contributors.getByRole('button', { name: 'QA workstation C', exact: true }).press('Enter');
    await dialog.getByText('Run ID · web-rtx-repeat', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await averageButton.evaluate(button => button === document.activeElement));
    await performanceRow('ram', 'web').getByRole('button').press('Enter');
    await dialog.getByRole('heading', { name: 'Average RAM · Web viewer · v3.4.0', exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'QA workstation C', exact: true }).press('Enter');
    await dialog.getByText('Run ID · web-intel', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    const zeroFps = performanceRow('fps', 'native');
    assert.equal(await zeroFps.locator(performanceBar).getAttribute('value'), '0');
    assert.match(await zeroFps.locator('.summary-performance-value').innerText(), /^0\s*FPS$/);

    await period.selectOption({ label: 'November acceptance' });
    await webFps.locator('.summary-performance-meta').getByText('2 computers', { exact: true }).waitFor();
    assert.ok(Math.abs(await webFps.locator(performanceBar).evaluate(progress => progress.value) - 109.3) < 1e-8);
    await period.selectOption('');

    await scenario.selectOption(JSON.stringify(['six-targets', '1.0.0']));
    const chartsFit = () => performance.locator('.summary-performance-scroll').evaluateAll(plots =>
        plots.every(plot => plot.scrollWidth <= plot.clientWidth));
    for (const name of ['fps', 'cpu', 'ram']) assert.equal(await performanceRows(name).count(), 6);
    assert.ok(await chartsFit(), 'Six application columns fit at desktop width');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(!await chartsFit(), 'Narrow charts scroll inside the cards');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.ok(await performance.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    await page.setViewportSize({ width: 1440, height: 1000 });

    await computer.selectOption('QA WORKSTATION A');
    for (const [name, expected] of [
        ['FPS', [20, 30, null, 40]], ['CPU', [0, null, 30, 40]], ['RAM', [null, 256, 512, 0]],
    ]) {
        await performance.getByRole('heading', { name: name + ' history', exact: true }).waitFor();
        const history = historyRows(name.toLowerCase(), 'web');
        const values = await history.evaluateAll(rows => rows.map(row => {
            const value = Number.parseFloat(row.querySelector('.summary-performance-value').textContent);
            return Number.isNaN(value) ? null : value;
        }));
        assert.deepEqual(values, expected, 'Latest four runs appear in chronological order, including unavailable values');
        await history.getByTitle('Unavailable', { exact: true }).waitFor();
        const dates = history.locator('time');
        assert.deepEqual(await dates.evaluateAll(times => times.map(time => time.dateTime)),
            ['09', '10', '11', '12'].map(hour => `2026-11-24T${hour}:00:00Z`));
        assert.equal(new Set(await history.locator('.summary-history-date').allTextContents()).size, 4,
            'Same-day labels show distinct times');
    }
    const fpsHistory = historyRows('fps', 'web');
    assert.equal(await fpsHistory.locator(performanceBar).count(), 0, 'Different frame events have no shared history scale');
    await fpsHistory.first().getByText('All computers · 50 FPS', { exact: true }).waitFor();
    assert.equal(await fpsHistory.nth(1).getByText('All computers · 50 FPS', { exact: true }).count(), 0,
        'The average is only shown for a run with the same FPS source');
    await historyRows('cpu', 'web').first().getByRole('button').press('Enter');
    await dialog.getByText('Run ID · history-09', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await computer.selectOption('');

    await scenario.selectOption(JSON.stringify(['three-targets', '1.0.0']));
    assert.equal(await detailed.evaluate(element => element.open), true);
    assert.equal(await environmentOpen(), false);
    await assertSummaryOrder();
    await openEnvironment();
    await primary.getByRole('heading', { name: 'Application comparison', exact: true }).waitFor();
    assert.deepEqual(await primary.locator('[data-target-id] h3').allTextContents(), ['Atlas Renderer', 'Canvas Viewer', 'Vector Viewer']);
    const pairedTargets = ['atlas-renderer-intel-later', 'canvas-intel', 'vector-viewer-intel'];
    assert.deepEqual(await primaryRunIds(), pairedTargets, 'The same settings match while hardware names are hidden');
    assert.deepEqual(await primary.locator('[role=group] button').allTextContents(), ['FPS', 'CPU', 'RAM']);
    assert.equal(await metric('FPS').getAttribute('aria-pressed'), 'true');
    assert.equal(await primary.locator('progress').count(), 0, 'Different frame sources have no shared scale');
    assert.deepEqual(await performanceCharts.evaluateAll(charts => charts.map(chart => chart.dataset.metric)), ['fps', 'cpu', 'ram']);
    assert.equal(await performanceChart('fps').locator('.summary-performance-axis, ' + performanceBar).count(), 0);
    await performanceChart('fps').getByText('These FPS readings use different frame events.', { exact: true }).waitFor();
    const ramScales = [];
    for (const [target, application, fps, cpu, ram] of [
        ['atlas-renderer', 'Atlas Renderer · v2.0.0', 900, 12.5, 512],
        ['canvas-viewer', 'Canvas Viewer · v1.0.3', 99, 0, 0],
        ['vector-viewer', 'Vector Viewer · v1.0.3', 58.25, null, 384],
    ]) {
        assert.equal(Number.parseFloat(await performanceRow('fps', target).locator('.summary-performance-value').innerText()), fps);
        const row = recentTable.getByRole('row').filter({ has: page.getByRole('button', { name: application, exact: true }) });
        const [cpuCell, ramCell] = [5, 6].map(index => row.getByRole('cell').nth(index));
        assert.equal(await cpuCell.innerText(), cpu === null ? 'Unavailable' : String(cpu));
        assert.equal(await ramCell.innerText(), String(ram));
        const cpuProgress = performanceRow('cpu', target).locator(performanceBar);
        if (cpu === null) {
            assert.equal(await cpuProgress.count(), 0, 'Unavailable CPU has no bar');
        } else {
            assert.equal(await cpuProgress.getAttribute('value'), String(cpu));
            assert.equal(await cpuProgress.evaluate(progress => progress.max), 100);
        }
        const ramProgress = performanceRow('ram', target).locator(performanceBar);
        assert.equal(await ramProgress.getAttribute('value'), String(ram));
        ramScales.push(await ramProgress.evaluate(progress => progress.max));
    }
    assert.equal(await performance.locator(performanceBar).count(), 5);
    for (const name of ['cpu', 'ram']) {
        const columns = await performanceChart(name).locator(performanceBar).evaluateAll(bars =>
            bars.map(bar => bar.getBoundingClientRect().toJSON()));
        assert.ok(columns.every((rect, index) =>
            rect.height > rect.width && (index === 0 || columns[index - 1].right <= rect.left)),
        `${name.toUpperCase()} columns are vertical and arranged side by side`);
    }
    assert.equal(await recentTable.locator('progress').count(), 0);
    assert.ok(ramScales[0] >= 512 && ramScales.every(max => max === ramScales[0]), 'RAM bars share a scale that fits every reading');

    await page.setViewportSize({ width: 390, height: 844 });
    await assertSummaryOrder();
    assert.ok(await performance.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    assert.ok(await primary.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    assert.ok(await recentTable.evaluate(table => table.getBoundingClientRect().top <
        document.querySelector('.summary-detailed-fps').getBoundingClientRect().top));
    assert.ok(await primary.locator('[data-target-id]').evaluateAll(cards => {
        const bounds = cards.map(card => card.getBoundingClientRect());
        return bounds.every((row, index) => index === 0 || bounds[index - 1].bottom <= row.top);
    }), 'Applications stack without overlap on mobile');
    await page.setViewportSize({ width: 1440, height: 1000 });

    await activityChart.getByRole('heading', { name: 'Run activity', exact: true }).waitFor();
    await activityChart.getByText('Window ends on the date of the latest matching run.', { exact: true }).waitFor();
    assert.equal(await activityWindow.inputValue(), '7');
    assert.deepEqual(await activityWindow.getByRole('option').allTextContents(), ['7 days', '30 days']);
    const dailyCounts = activityChart.locator('details').filter({ hasText: 'Daily counts' });
    const counts = () => dailyCounts.locator('tbody tr').evaluateAll(rows => rows.map(row => Number(row.cells[1].textContent)));
    await dailyCounts.locator('summary').click();
    const countTable = activityChart.getByRole('table', { name: 'Daily counts' });
    assert.deepEqual(await countTable.getByRole('columnheader').allTextContents(), ['Date (UTC)', 'Runs']);
    assert.equal(await countTable.locator('time').first().getAttribute('datetime'), '2026-11-20');
    assert.equal(await countTable.locator('time').last().getAttribute('datetime'), '2026-11-26');
    assert.deepEqual(await counts(), [0, 0, 0, 0, 0, 3, 4]);
    await activityWindow.selectOption('30');
    const monthlyCounts = await counts();
    assert.equal(monthlyCounts.length, 30);
    assert.equal(monthlyCounts.at(-15), 1, 'The 30-day window includes the older partial run');
    assert.deepEqual(monthlyCounts.slice(-7), [0, 0, 0, 0, 0, 3, 4]);

    for (const [name, values, limit, runId] of [
        ['CPU', ['12.5%', '0%', 'Unknown'], 100, 'atlas-renderer-intel-later'],
        ['RAM', ['512 MiB', '0 MiB', '384 MiB'], 512, 'vector-viewer-intel'],
    ]) {
        await metric(name).press('Enter');
        assert.equal(await metric(name).getAttribute('aria-pressed'), 'true');
        assert.equal(await primary.locator('[role=group] button[aria-pressed=true]').count(), 1);
        assert.ok(await metric(name).evaluate(button => button === document.activeElement));
        assert.deepEqual(await primaryRunIds(), pairedTargets);
        assert.deepEqual(await primaryRuns.allTextContents(), values);
        assert.deepEqual(await primary.locator('progress').evaluateAll(bars => [...new Set(bars.map(bar => bar.max))]), [limit]);
        await primary.locator('button[data-run-id="' + runId + '"]').press('Enter');
        await dialog.getByText('Run ID · ' + runId, { exact: true }).waitFor();
        await page.keyboard.press('Escape');
    }
    assert.equal(await activityWindow.inputValue(), '30');

    await computer.selectOption({ label: 'QA workstation A' });
    await period.selectOption({ label: 'November acceptance' });
    assert.equal((await counts()).at(-15), 0, 'The activity chart respects the benchmark period filter');
    assert.notDeepEqual(await Promise.all(filters.map(filter => filter.inputValue())), defaultFilters);
    const reset = page.locator('#summary-reset');
    await reset.press('Enter');
    assert.deepEqual(await Promise.all(filters.map(filter => filter.inputValue())), defaultFilters);
    assert.ok(await reset.evaluate(button => button === document.activeElement));
    assert.equal(await metric('FPS').getAttribute('aria-pressed'), 'true');
    assert.equal(await activityWindow.inputValue(), '7');
    assert.equal(new URL(page.url()).search, '');

    const historicalScenario = JSON.stringify(['panzoom', '1.0.0']);
    await scenario.selectOption(historicalScenario);
    await performance.getByRole('button', { name: 'All scenario runs', exact: true }).press('Enter');
    await heading('Benchmark measurements').waitFor();
    assert.equal(new URL(page.url()).hash, '#measurements');
    assert.equal(await page.locator('#scenario-filter').inputValue(), 'panzoom');
    const measurementVersion = page.locator('#version-filter');
    assert.equal(await measurementVersion.inputValue(), '1.0.0');
    assert.ok(await measurementVersion.evaluate(select => select === document.activeElement));
    await page.goBack();
    await heading('Summary').waitFor();
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await scenario.inputValue(), historicalScenario);

    await page.reload();
    await openDetailed();
    await scenario.selectOption(JSON.stringify(['panzoom', '2.0.0']));
    assert.equal(await timing.inputValue(), '5000/15000/7500');
    await timing.selectOption('3000/4000/3000');
    assert.deepEqual(await ids(applications), ['web-quick']);
    await page.reload();
    assert.equal(await timing.inputValue(), '3000/4000/3000');
    assert.deepEqual(await ids(applications), ['web-quick']);
    await timing.selectOption('5000/15000/7500');
    await gpus.getByRole('heading', { name: 'FPS by GPU', exact: true }).waitFor();
    assert.equal(await gpuMode.inputValue(), 'highest');
    assert.deepEqual(await gpuMode.getByRole('option').allTextContents(), ['Highest FPS', 'Latest run']);
    assert.equal(await applications.getByRole('combobox').count(), 0);
    assert.equal(await page.locator('#summary-fps-source').count(), 0);
    const sourceChart = id => view.locator('.summary-compare').filter({
        has: page.locator(`[id^="summary-targets"] button[data-run-id="${id}"]`),
    });
    for (const id of ['presentmon', 'custom-frames', 'custom-draws']) {
        assert.deepEqual(await ids(sourceChart(id).locator('[id^="summary-targets"]')), [id]);
        await sourceChart(id).getByRole('heading', { name: /^Measurement group \d+ · / }).waitFor();
    }
    await sourceChart('presentmon').getByRole('heading', { name: /· Displayed frames$/ }).waitFor();
    await sourceChart('custom-frames').getByRole('heading', { name: /· Frames handed to the graphics system$/ }).waitFor();
    await sourceChart('custom-draws').getByRole('heading', { name: /· Application-reported frames · scene_draw_complete$/ }).waitFor();
    const webLatest = recentTable.getByRole('row').filter({ hasText: 'Web viewer' });
    await webLatest.getByRole('cell', { name: '996', exact: true }).waitFor();
    await webLatest.getByText('Partial', { exact: true }).waitFor();
    await webLatest.getByText('250', { exact: true }).waitFor();
    await recentTable.getByRole('row').filter({ hasText: 'Java viewer · v4.2.0' }).getByRole('cell', { name: '990', exact: true }).waitFor();
    assert.deepEqual(await ids(applications), best, 'Choose the highest OCR reading within the selected scenario and render size');
    await bar(applications, 'native-zero').waitFor();
    assert.match(await bar(applications, 'native-zero').getAttribute('aria-label'), /\b0 FPS/);
    assert.equal(await gpuGroup.count(), 0, 'Projected private GPU names must stay absent');
    for (const name of [geforce, radeon, intel]) assert.equal(await gpus.getByText(name, { exact: true }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Manage benchmarks' }).count(), 0);

    const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
    await bar(sourceChart('custom-frames'), 'custom-frames').click();
    await dialog.getByText('Frames handed to the graphics system', { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /opengl_swap_complete|graphics system · 1/);
    await page.keyboard.press('Escape');
    fetches.length = 0;
    await signIn.click();
    await dialog.getByLabel('Username', { exact: true }).fill(admin.user);
    await dialog.getByLabel('Password', { exact: true }).fill('test-only-password');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    await bar(gpus, 'web-rtx-best').waitFor();
    assert.deepEqual(await gpuGroup.evaluateAll(groups => groups.map(group => group.dataset.gpu)), [geforce, radeon, intel]);
    assert.deepEqual(await ids(gpus), [
        'web-rtx-best', 'java-rtx', 'legacy-rtx', 'web-radeon', 'java-radeon', 'legacy-radeon',
        'web-intel', 'java-intel', 'legacy-intel', 'native-zero',
    ]);
    assert.deepEqual(await gpus.locator('.summary-legend li').allTextContents(), [
        'Web viewer · v3.4.0', 'Java viewer · v4.2.0', 'Java viewer · v2.8.0', 'Native preview · v1.0.0',
    ]);
    assert.equal(await bar(applications, 'web-rtx-best').locator('progress').evaluate(item => item.max), 120);
    assert.equal(await gpus.getByText('Unverified adapter', { exact: true }).count(), 0);
    assert.equal(await gpus.getByText('Private unpublished adapter', { exact: true }).count(), 0);
    const label = await bar(applications, 'web-rtx-best').getAttribute('aria-label');
    assert.match(label, /116[.,]4 FPS/);
    assert.match(label, /4 eligible runs/);
    assert.match(label, /6 samples in this run/);
    assert.match(await bar(gpus, 'web-rtx-best').getAttribute('aria-label'), /2 eligible runs/);
    assert.equal(await bar(gpus, 'web-rtx-best').getAttribute('data-color'), await bar(gpus, 'web-radeon').getAttribute('data-color'));
    const fillColor = (chart, id) => bar(chart, id).evaluate(button => getComputedStyle(button).color);
    assert.equal(await fillColor(applications, 'web-rtx-best'), await fillColor(gpus, 'web-radeon'));
    assert.notEqual(await fillColor(gpus, 'web-rtx-best'), await fillColor(gpus, 'java-rtx'));
    assert.equal(await bar(applications, 'native-zero').locator('progress').evaluate(item => item.value), 0);
    await bar(applications, 'web-rtx-best').press('Enter');
    await dialog.getByText('Run ID · web-rtx-best', { exact: true }).waitFor();
    assert.deepEqual(fetches, ['web-rtx-best']);
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await bar(applications, 'web-rtx-best').evaluate(button => button === document.activeElement), true);

    await gpuMode.selectOption('latest');
    await bar(gpus, 'web-rtx-repeat').waitFor();
    await page.getByRole('button', { name: admin.user, exact: true }).click();
    let releaseGuestReload;
    holdGuestReload = new Promise(resolve => { releaseGuestReload = resolve; });
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
    await signIn.waitFor();
    assert.equal(await gpuGroup.count(), 0, 'Logout removes names even while refreshing the guest run feed');
    releaseGuestReload();
    holdGuestReload = null;
    await bar(applications, 'web-rtx-best').waitFor();
    assert.equal(await gpuGroup.count(), 0);
    assert.equal(await gpuMode.inputValue(), 'latest');
    publicHardware = true;
    await page.goto(address);
    await heading('Summary').waitFor();
    await scenario.selectOption(JSON.stringify(['three-targets', '1.0.0']));
    await openEnvironment();
    assert.deepEqual(await primary.locator('[data-run-id]').evaluateAll(cells => cells.map(cell => cell.dataset.runId)),
        ['atlas-renderer-intel-later', 'canvas-intel', 'vector-viewer-intel'], 'Only the latest eligible result with matching settings appears in the comparison');
    assert.equal(await page.getByRole('table', { name: 'Comparison by computer' })
        .getByRole('button', { name: '900 FPS', exact: true }).count(), 0);
    await recentTable.getByRole('button', { name: 'Atlas Renderer · v2.0.0', exact: true }).click();
    await dialog.getByText('Selected retry', { exact: true }).waitFor();
    await dialog.getByText('Period package', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    const primaryScope = primary.locator('#summary-fps-scope');
    await computer.selectOption('QA WORKSTATION A');
    await period.selectOption('qa-period-nov');
    assert.equal(await environmentOpen(), true, 'The paired disclosure stays open when filters change');
    await primaryScope.selectOption({ label: `QA workstation A · ${geforce} · November acceptance · ${renderSize.width} × ${renderSize.height} · Canvas Viewer` });
    assert.deepEqual(await primary.locator('[data-target-id]').evaluateAll(items => items.map(item => item.dataset.targetId)), ['canvas-viewer']);
    assert.deepEqual(await primaryRunIds(), ['canvas-other-gpu']);
    assert.equal(await performanceChart('fps').locator('.summary-history-app').count(), 3,
        'The history remains independent of the paired environment');
    await primaryRuns.press('Enter');
    await dialog.getByText('Run ID · canvas-other-gpu', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await openDetailed();
    await metric('CPU').click();
    await activityWindow.selectOption('30');
    await gpuMode.selectOption('latest');
    const summaryUrl = page.url();
    const expectedParams = {
        scenario: 'three-targets', scenarioVersion: '1.0.0', timing: '3000/4000/3000',
        renderSize: JSON.stringify(['content', renderSize.width, renderSize.height]), computer: 'QA WORKSTATION A',
        period: 'qa-period-nov', fpsScope: await primaryScope.inputValue(), metric: 'CPU', gpuMode: 'latest', activityDays: '30',
    };
    assert.deepEqual(Object.fromEntries(new URL(summaryUrl).searchParams), expectedParams);
    await page.goBack();
    assert.equal(await environmentOpen(), true, 'Browser history preserves the paired disclosure');
    assert.equal(await gpuMode.inputValue(), 'highest');
    assert.equal(await primaryScope.inputValue(), expectedParams.fpsScope);
    assert.equal(await activityWindow.inputValue(), '30');
    await page.goForward();
    assert.equal(await gpuMode.inputValue(), 'latest');
    assert.equal(page.url(), summaryUrl);
    await page.reload();
    await primaryScope.waitFor();
    assert.equal(await environmentOpen(), true, 'Legacy scope and metric links reveal the paired view');
    assert.deepEqual(await Promise.all(filters.map(filter => filter.inputValue())), [
        JSON.stringify(['three-targets', '1.0.0']), expectedParams.timing, expectedParams.renderSize,
        expectedParams.computer, expectedParams.period,
    ]);
    assert.equal(await primaryScope.inputValue(), expectedParams.fpsScope);
    assert.equal(await metric('CPU').getAttribute('aria-pressed'), 'true');
    assert.equal(await gpuMode.inputValue(), 'latest');
    assert.equal(await activityWindow.inputValue(), '30');
    await page.setViewportSize({ width: 390, height: 844 });
    await filterToggle.click();
    assert.deepEqual(await collapsedFilterLabels(), await filterLabels());
    assert.ok(await collapsedFilters.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    await openFilters();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await reset.click();
    await scenario.selectOption(JSON.stringify(['panzoom', '2.0.0']));
    await timing.selectOption('5000/15000/7500');
    assert.deepEqual(await ids(applications), best);
    await openEnvironment();
    await primary.getByText('Individual result', { exact: true }).waitFor();
    assert.equal((await primaryRunIds()).length, 1, 'Legacy runs without pairing evidence remain individually visible');
    await bar(sourceChart('presentmon'), 'presentmon').first().waitFor();
    await bar(gpus, 'web-rtx-best').waitFor();

    const screenshots = process.env.MAPBENCH_TEST_SCREENSHOTS;
    if (screenshots) {
        await mkdir(screenshots, { recursive: true });
        await page.evaluate(() => document.activeElement?.blur());
        await page.screenshot({ path: join(screenshots, 'qa-summary-demo-desktop.png'), fullPage: true });
    }

    assert.equal(await bar(applications, 'presentmon').count(), 0);
    await gpuMode.press('ArrowDown');
    assert.equal(await gpuMode.inputValue(), 'latest');
    assert.ok(await gpuMode.evaluate(select => select === document.activeElement));
    assert.deepEqual(await ids(applications), best, 'Latest changes only the GPU chart');
    assert.deepEqual((await ids(gpus)).sort(), [
        'web-rtx-repeat', 'java-rtx', 'legacy-rtx-last-no-hud', 'web-radeon', 'unknown', 'legacy-radeon',
        'web-intel', 'java-intel', 'legacy-intel', 'native-zero',
    ].sort(), 'Choose the newest comparable run separately for each GPU and application version');
    assert.equal(await gpus.getByText('Archived adapter', { exact: true }).count(), 0);
    await bar(gpus, 'legacy-rtx-last-no-hud').getByText('Unknown', { exact: true }).waitFor();
    const latestWeb = bar(gpus, 'web-rtx-repeat');
    assert.match(await latestWeb.getAttribute('aria-label'), /102[.,]2 FPS.*2 matching runs/);
    const unknown = bar(gpus, 'unknown');
    assert.match(await unknown.getAttribute('aria-label'), /Unknown.*2 matching runs/);
    await unknown.getByText('Unknown', { exact: true }).waitFor();
    assert.equal(await unknown.locator('progress').count(), 0);
    assert.equal(await bar(gpus, 'native-zero').locator('progress').evaluate(item => item.value), 0);
    await unknown.press('Enter');
    await dialog.getByText('Run ID · unknown', { exact: true }).waitFor();
    assert.equal(fetches.at(-1), 'unknown');
    await page.keyboard.press('Escape');
    assert.ok(await unknown.evaluate(button => button === document.activeElement));

    const smaller = size.locator('option').filter({ hasText: /1,?366\s*×\s*768/ });
    await size.selectOption(await smaller.getAttribute('value'));
    assert.deepEqual(await ids(applications), ['smaller-client']);
    assert.deepEqual(await ids(gpus), ['smaller-client']);
    const selectedSize = await size.inputValue();
    await page.reload();
    assert.equal(await size.inputValue(), selectedSize);
    assert.deepEqual(await ids(applications), ['smaller-client']);
    await gpuMode.press('ArrowUp');
    assert.equal(await gpuMode.inputValue(), 'highest');
    assert.equal(await size.inputValue(), selectedSize, 'Changing modes preserves the selected render size');
    await gpuMode.press('ArrowDown');
    const window = size.locator('option').filter({ hasText: /1,?920\s*×\s*1,?080.*window/ });
    await size.selectOption(await window.getAttribute('value'));
    assert.deepEqual(await ids(applications), ['full-size-window'], 'Identically sized viewport and window records remain separate');
    assert.deepEqual(await ids(gpus), ['full-size-window']);
    await scenario.selectOption(JSON.stringify(['panzoom', '1.0.0']));
    assert.deepEqual(await ids(applications), ['old-scenario']);
    assert.deepEqual(await ids(gpus), ['old-scenario']);
    await scenario.selectOption(JSON.stringify(['icons', '1.0.0']));
    assert.deepEqual(await ids(applications), ['other-scenario']);
    await scenario.selectOption(JSON.stringify(['panzoom', '2.0.0']));
    await computer.selectOption({ label: 'QA workstation B' });
    assert.deepEqual(await ids(applications), ['java-radeon', 'web-radeon', 'legacy-radeon']);
    assert.deepEqual(await gpuGroup.evaluateAll(groups => groups.map(group => group.dataset.gpu)), [radeon]);
    await bar(gpus, 'java-radeon').waitFor();
    assert.equal(await bar(gpus, 'unknown').count(), 0, 'The latest run must match the selected computer');
    await computer.selectOption('');
    await period.selectOption({ label: 'Standalone' });
    await bar(gpus, 'java-radeon').waitFor();
    assert.equal(await bar(gpus, 'unknown').count(), 0, 'The latest run must match the selected period');
    await period.selectOption({ label: 'November acceptance' });
    assert.deepEqual(await ids(applications), ['web-rtx-best', 'java-rtx', 'legacy-rtx', 'native-zero']);
    await period.selectOption('');
    assert.equal(await gpuMode.inputValue(), 'latest');

    await scenario.selectOption(JSON.stringify(['outline', '1.0.0']));
    assert.equal(await timing.inputValue(), '3000/4000/3000', 'Promote quick results when the comparison suite has no complete set');
    const resourceRow = recentTable.locator('tbody tr');
    await resourceRow.getByText('125.5', { exact: true }).waitFor();
    await resourceRow.getByText('0', { exact: true }).waitFor();
    const unavailableFps = performanceRow('fps', 'web');
    await unavailableFps.locator('.summary-performance-value').waitFor();
    assert.equal(await unavailableFps.locator(performanceBar).count(), 0, 'Unavailable FPS has no bar');
    await resourceRow.getByRole('button', { name: 'Web viewer · v3.4.0' }).click();
    await dialog.getByText('Run ID · outline-quick', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    const unavailable = page.getByRole('region', { name: 'Why FPS is unknown' });
    const sceneReason = 'Scene updates could not be verified. The scene may have frozen.';
    const counterReason = 'No readable FPS counter was found.';
    const exitReason = 'The target closed before the measurement finished.';
    await scenario.selectOption(JSON.stringify(['particles', '1.0.0']));
    await unavailable.getByText(exitReason, { exact: true }).waitFor();
    assert.deepEqual(await ids(applications), ['particle-zero']);
    assert.equal(await unavailable.locator('dl > div').count(), 3, 'Exclude missing-FPS runs with a different known render size');
    assert.match(await unavailable.locator('dl > div').filter({ hasText: sceneReason }).innerText(), /2 runs/);
    await unavailable.getByText(counterReason, { exact: true }).waitFor();
    await unavailable.getByText('Includes runs without a comparable render size.', { exact: true }).waitFor();
    await size.selectOption(await smaller.getAttribute('value'));
    assert.deepEqual(await ids(applications), []);
    assert.deepEqual(await ids(gpus), ['particle-small'], 'Show a known-size GPU run even when all matching readings are unknown');
    await bar(gpus, 'particle-small').getByText('Unknown', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Measurements', exact: true }).press('Enter');
    const measuredChart = page.locator('#overview-chart');
    await page.locator('#scenario-filter').selectOption('panzoom');
    await page.locator('#version-filter').selectOption('2.0.0');
    await page.locator('#target-filter').selectOption('web');
    await measuredChart.getByText('Displayed frames', { exact: true }).waitFor();
    await measuredChart.getByText('Frames handed to the graphics system', { exact: true }).waitFor();
    assert.equal(await measuredChart.locator('#chart-fps-source').count(), 0);
    await measuredChart.locator('#chart-sort').selectOption('desc');
    await measuredChart.getByText('FPS is sorted within each measurement scope.', { exact: true }).waitFor();
    await measuredChart.getByText('Displayed frames', { exact: true }).waitFor();
    await measuredChart.getByText('Frames handed to the graphics system', { exact: true }).waitFor();
    await measuredChart.locator('#chart-sort').selectOption('newest');
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.getByLabel('Scenario', { exact: true }).selectOption('particles');
    const measuredRows = page.locator('#rows');
    for (const reason of [sceneReason, counterReason, exitReason]) {
        assert.ok(await measuredRows.locator('.fps-reading').getByText(reason, { exact: true }).first().isVisible());
        assert.ok(await measuredChart.locator('.chart-value').getByText(reason, { exact: true }).first().isVisible());
    }
    const exitRow = measuredRows.getByRole('row').filter({ hasText: exitReason });
    assert.ok(await exitRow.getByText(geforce, { exact: true }).isVisible());
    await exitRow.getByRole('button', { name: /^Details/ }).press('Enter');
    await dialog.getByRole('region', { name: 'FPS unavailable' }).getByText(exitReason, { exact: true }).waitFor();
    await dialog.getByText('Run ID · particle-early-exit', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    const hybridRow = measuredRows.getByRole('row').filter({ hasText: 'QA hybrid workstation' });
    await hybridRow.getByRole('button', { name: /^Details/ }).press('Enter');
    await dialog.getByText('Run ID · particle-late-freeze', { exact: true }).waitFor();
    const activity = dialog.getByText('GPUs with recorded 3D activity', { exact: true }).locator('..');
    assert.deepEqual(await activity.getByRole('listitem').allTextContents(), [intel, geforce]);
    const observed = dialog.getByText('Observed GPU', { exact: true }).locator('..');
    assert.equal(await observed.locator('dd').innerText(), '—');
    await page.keyboard.press('Escape');

    await page.getByLabel('Scenario', { exact: true }).selectOption('observed-fps');
    const observedRow = measuredRows.getByRole('row').filter({ hasText: 'QA observed count' });
    await observedRow.locator('.fps-reading').getByText('≥ 0.10', { exact: true }).waitFor();
    await observedRow.getByText('2 observed frames / 20 s', { exact: true }).waitFor();
    await measuredChart.getByText('≥ 0.10 FPS', { exact: true }).waitFor();
    await observedRow.getByRole('button', { name: /^Details/ }).click();
    const observedEvidence = dialog.getByRole('region', { name: 'Observed FPS (lower bound)' });
    await observedEvidence.getByText('≥ 0.10 FPS', { exact: true }).waitFor();
    await observedEvidence.getByText('Observed completed frames', { exact: true }).locator('..').getByText('2', { exact: true }).waitFor();
    await observedEvidence.getByText(/The final frame count did not arrive/).waitFor();
    await page.keyboard.press('Escape');
    await page.getByLabel('Scenario', { exact: true }).selectOption('frame-outcomes');
    const sparse = measuredRows.getByRole('row').filter({ hasText: 'QA sparse frames' });
    await sparse.locator('.fps-reading').getByText('3.33E-3', { exact: true }).waitFor();
    await measuredChart.getByText('3.33E-3 FPS', { exact: true }).waitFor();
    const zero = measuredRows.getByRole('row').filter({ hasText: 'QA zero frames' });
    await zero.locator('.fps-reading').getByText('0', { exact: true }).waitFor();
    for (const reason of [
        'The target did not submit a valid frame count for the measurement window.',
        'The target did not become ready in time.',
        'Frame report missing · Target response failures during measurement',
    ]) {
        await measuredRows.locator('.fps-reading').getByText(reason, { exact: true }).waitFor();
        await measuredChart.locator('.chart-value').getByText(reason, { exact: true }).waitFor();
    }
    await sparse.getByRole('button', { name: /^Details/ }).click();
    await dialog.getByText('3.33E-3 FPS', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    const openOutcome = name => measuredRows.getByRole('row').filter({ hasText: name }).getByRole('button', { name: /^Details/ }).click();
    await zero.getByRole('button', { name: /^Details/ }).click();
    const zeroEvidence = dialog.getByRole('region', { name: 'Measured 0 FPS' });
    await zeroEvidence.getByText('Reported completed frames', { exact: true }).locator('..').getByText('0', { exact: true }).waitFor();
    await zeroEvidence.getByText('FPS measurement window', { exact: true }).locator('..').getByText('600 s', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    await openOutcome('QA readiness timeout');
    const unavailableEvidence = dialog.getByRole('region', { name: 'FPS unavailable' });
    await unavailableEvidence.getByText('Measurement did not start.', { exact: true }).waitFor();
    assert.equal(await unavailableEvidence.getByText(/A waiting thread|Windows can keep displaying/).count(), 0);
    await page.keyboard.press('Escape');
    await openOutcome('QA missing report');
    await unavailableEvidence.getByText('No responsiveness measurement was recorded.', { exact: true }).waitFor();
    await unavailableEvidence.getByText('Screenshot unavailable in this view.', { exact: true }).waitFor();
    assert.equal(await dialog.locator('figure').count(), 0);
    await page.keyboard.press('Escape');
    await openOutcome('QA stalled renderer');
    await unavailableEvidence.getByText('The target did not submit a valid frame count for the measurement window.', { exact: true }).waitFor();
    await unavailableEvidence.getByText('Chrome renderer main thread · 9 of 10 probes timed out during measurement', { exact: true }).waitFor();
    await unavailableEvidence.getByText('600 s elapsed · 600 s planned', { exact: true }).waitFor();
    await unavailableEvidence.getByText('8.47% · 21 valid CPU samples · about every 1 s', { exact: true }).waitFor();
    await unavailableEvidence.getByText('With 12 logical processors, fully using one accounts for about 8.33% of total CPU capacity. A waiting thread can use little CPU while the target is stalled.', { exact: true }).waitFor();
    await unavailableEvidence.getByText('74.5% · 4 active sample times', { exact: true }).waitFor();
    await unavailableEvidence.getByText('Screenshot requested at 10.25 s · One still image', { exact: true }).waitFor();
    await unavailableEvidence.getByText('Windows can keep displaying the last drawn frame after new frames stop.', { exact: true }).waitFor();
    await unavailableEvidence.getByText('The source of any bottleneck remains undetermined.', { exact: true }).waitFor();
    await dialog.getByRole('link', { name: 'Open full-size screenshot' }).waitFor();
    await page.keyboard.press('Escape');
    await measuredRows.getByRole('row').filter({ hasText: 'QA frame report with response failures' })
        .locator('.fps-reading').getByText(/Response failures sampled/).waitFor();
    await openOutcome('QA frame report with response failures');
    const responseEvidence = dialog.getByRole('region', { name: 'Target response failures during measurement' });
    await responseEvidence.getByText('0.5 FPS', { exact: true }).waitFor();
    await responseEvidence.getByText('Chrome renderer main thread · 3 of 10 probes timed out during measurement', { exact: true }).waitFor();
    assert.equal(await responseEvidence.getByText('The source of any bottleneck remains undetermined.', { exact: true }).count(), 0);
    const resourceEvidence = dialog.getByRole('region', { name: 'Resource load and likely bottleneck' });
    await resourceEvidence.getByText('Target responsiveness issue', { exact: true }).waitFor();
    await resourceEvidence.getByText('Verified rendering GPU 3D', { exact: true }).locator('..').getByText('Unavailable', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    await page.locator('#scenario-filter').selectOption('resource-load');
    const gpuLoadRow = measuredRows.getByRole('row').filter({ hasText: 'QA verified GPU load' });
    await gpuLoadRow.getByText('Likely GPU 3D limit', { exact: true }).waitFor();
    await openOutcome('QA verified GPU load');
    const timeline = dialog.locator('.measurement-timeline');
    await timeline.getByText('Longest observed gap including window edges · 2 s', { exact: true }).waitFor();
    await timeline.getByText(/Activity outside this interval is unknown/).waitFor();
    await timeline.getByText('Timeouts and observed recoveries', { exact: true }).click();
    await timeline.getByRole('cell', { name: 'Unobserved', exact: true }).waitFor();
    assert.deepEqual(await timeline.locator('tbody tr').allTextContents(), ['0.15 s1.2 s1.31 s', '2 s3.3 sUnobserved']);
    const cursor = timeline.getByRole('slider');
    await cursor.evaluate(control => {
        control.value = '2500';
        control.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await timeline.getByLabel('CPU series').selectOption('0');
    await timeline.locator('output').getByText(/CPU — · GPU 3D 98%/).waitFor();
    await resourceEvidence.getByText('Likely GPU 3D limit', { exact: true }).waitFor();
    await resourceEvidence.getByText('97% average · 100% peak', { exact: true }).waitFor();
    await resourceEvidence.getByText('27.5% average · 35% peak', { exact: true }).waitFor();
    await resourceEvidence.getByText(/Each sample uses the busiest target thread/).waitFor();
    await resourceEvidence.getByText(/Each sample uses the busiest 3D engine on the verified adapter/).waitFor();
    await resourceEvidence.getByText('4 samples · 4 s covered of 4 s planned', { exact: true }).waitFor();
    await resourceEvidence.getByText('Per-logical-processor data', { exact: true }).click();
    assert.deepEqual(await resourceEvidence.getByRole('row').filter({ hasText: '0:0' }).getByRole('cell').allTextContents(),
        ['14.67', '32', '3', '3 s']);
    await dialog.getByRole('button', { name: 'Logical CPU', exact: true }).click();
    await dialog.getByLabel('Logical processor', { exact: true }).selectOption({ label: '0:1' });
    await dialog.getByText('System CPU on logical processor 0:1 (%) · 4 of 4 samples', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Target thread', exact: true }).click();
    await dialog.getByText('Busiest target thread (%) · 4 of 4 samples', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'GPU 3D', exact: true }).click();
    await dialog.getByText('Target 3D usage on the verified rendering GPU (%) · 4 of 4 samples', { exact: true }).waitFor();
    const samplePanel = dialog.locator('.samples-section').filter({ has: page.locator('canvas.sample-chart') });
    const sampleGeometry = () => samplePanel.evaluate(panel => {
        const { x, y } = panel.getBoundingClientRect();
        return [...panel.querySelectorAll('button.metric, canvas.sample-chart, details > summary')].map(control => {
            const box = control.getBoundingClientRect();
            return [box.x - x, box.y - y, box.width, box.height].map(value => Math.round(value * 10) / 10);
        });
    });
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        const geometry = await sampleGeometry();
        for (const metric of ['CPU', 'RAM', 'Logical CPU', 'Target thread', 'GPU 3D']) {
            const button = samplePanel.getByRole('button', { name: metric, exact: true });
            await button.click();
            assert.equal(await button.getAttribute('aria-pressed'), 'true');
            assert.equal(await samplePanel.getByLabel('Logical processor', { exact: true }).isVisible(), metric === 'Logical CPU');
            assert.deepEqual(await sampleGeometry(), geometry, `${viewport.width}px: ${metric} should keep the controls and plot aligned`);
        }
        assert.ok(await samplePanel.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.keyboard.press('Escape');
    await openOutcome('QA legacy resource record');
    await resourceEvidence.getByText('No per-processor, target-thread or verified GPU load was recorded.', { exact: true }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'GPU 3D', exact: true }).count(), 0);
    await page.keyboard.press('Escape');

    const openRepeat = async () => {
        await page.locator('#scenario-filter').selectOption('device-comparison');
        const repeat = measuredRows.getByRole('row').filter({ hasText: /195/ });
        assert.equal(await repeat.count(), 1, await measuredRows.innerText());
        await repeat.getByRole('button', { name: /^Details/ }).click();
        await dialog.getByText('Run ID · device-repeat-web-2', { exact: true }).waitFor();
    };
    await openRepeat();
    await timeline.locator('.time-summary').getByText(/2\/3/).waitFor();
    assert.equal(await timeline.locator('.time-stats').count(), 3);
    await page.keyboard.press('Escape');
    publicHardware = false;
    await page.reload();
    const beforeRepeat = fetches.length;
    await openRepeat();
    assert.equal(await timeline.count(), 0);
    assert.deepEqual(fetches.slice(beforeRepeat), ['device-repeat-web-2']);
    await page.keyboard.press('Escape');
    await page.locator('#scenario-filter').selectOption('resource-load');
    assert.equal(await gpuLoadRow.getByText('Likely GPU 3D limit', { exact: true }).count(), 0);
    await openOutcome('QA verified GPU load');
    await dialog.getByText('Run ID · resource-gpu', { exact: true }).waitFor();
    assert.equal(await timeline.count(), 0);
    assert.equal(await resourceEvidence.count(), 0);
    assert.equal(await dialog.getByRole('button', { name: 'Logical CPU', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    publicHardware = true;

    await page.getByRole('link', { name: 'Summary', exact: true }).click();
    await scenario.selectOption(JSON.stringify(['resource-load', '1.0.0']));
    await recentTable.getByText('Likely GPU 3D limit', { exact: true }).waitFor();

    const deviceTable = page.getByRole('table', { name: 'Comparison by computer' });
    const devicePanel = page.getByRole('region', { name: 'Comparison by computer' });
    await scenario.selectOption(JSON.stringify(['standalone-pairs', '1.0.0']));
    await openEnvironment();
    assert.deepEqual(await primaryRunIds(), ['standalone-java', 'standalone-web'],
        'Standalone results pair within a suite, excluding another suite and selected retries');
    await primary.getByText('Application-reported frames · example_canvas_ready', { exact: true }).waitFor();
    await primary.getByText('Application-reported frames · example_window_painted', { exact: true }).waitFor();
    assert.equal(await primary.locator('progress').count(), 0);
    const standaloneRow = deviceTable.getByRole('row').filter({ has: page.getByRole('button', { name: '30 FPS', exact: true }) });
    await standaloneRow.getByRole('button', { name: '40 FPS', exact: true }).waitFor();
    await standaloneRow.getByText('This application has measurements in another test suite.', { exact: true }).waitFor();
    assert.equal(await devicePanel.getByText('No test batch contains two compatible applications.', { exact: true }).count(), 0);
    assert.equal(await standaloneRow.getByRole('button', { name: '50 FPS', exact: true }).count(), 0);
    assert.equal(await deviceTable.getByRole('button', { name: '900 FPS', exact: true }).count(), 0);
    assert.equal(await deviceTable.locator('tbody tr').count(), 2);

    await scenario.selectOption(JSON.stringify(['pairing-reasons', '1.0.0']));
    await devicePanel.getByText('No test batch contains two compatible applications.', { exact: true }).waitFor();
    await primary.getByText(/Scenario bindings differ/).waitFor();
    const splitRow = deviceTable.getByRole('row').filter({ has: page.getByRole('button', { name: '22 FPS', exact: true }) });
    await splitRow.getByText('Scenario bindings differ.', { exact: true }).waitFor();
    await splitRow.getByText('The rendering GPU could not be verified. Select a physical adapter and repeat the run.', { exact: true }).waitFor();
    await recentTable.getByText('Excluded from comparisons', { exact: true }).waitFor();
    assert.equal(await performanceRow('fps', targets[3].id).count(), 0);
    assert.equal(await splitRow.getByRole('button', { name: '33 FPS', exact: true }).count(), 0);
    assert.equal(await deviceTable.locator('tbody tr').count(), 2);

    await scenario.selectOption(JSON.stringify(['device-comparison', '1.0.0']));
    await timing.selectOption('5000/15000/7500');
    assert.equal(await deviceTable.locator('tbody tr').count(), 3);
    const deviceA = deviceTable.getByRole('row').filter({ hasText: 'QA workstation A' });
    await deviceA.getByText('Comparable FPS', { exact: true }).waitFor();
    await deviceA.getByRole('button', { name: '0 FPS', exact: true }).waitFor();
    await deviceA.getByText('CPU 18.25% · RAM 400 MiB', { exact: true }).waitFor();
    await deviceA.getByText(geforce, { exact: true }).waitFor();
    await deviceA.getByText('No matching run', { exact: true }).waitFor();
    assert.equal(await deviceTable.getByRole('columnheader', { name: 'Java viewer · v2.8.0', exact: true }).count(), 0);
    await devicePanel.getByText('1 run lacks comparable batch information.', { exact: true }).waitFor();
    const mixed = deviceTable.getByRole('row').filter({ has: page.getByText('Individual results', { exact: true }) });
    await mixed.getByRole('rowheader', { name: 'QA workstation B', exact: true }).waitFor();
    await mixed.getByText('Application-reported frames · scene_draw_complete', { exact: true }).waitFor();
    await mixed.getByText('Frames handed to the graphics system', { exact: true }).waitFor();
    await mixed.getByText('Failed', { exact: true }).waitFor();
    assert.equal(await mixed.getByRole('button', { name: '150 FPS', exact: true }).count(), 0);
    await deviceTable.getByRole('button', { name: '150 FPS', exact: true }).waitFor();
    await deviceA.getByRole('button', { name: '55 FPS', exact: true }).press('Enter');
    await dialog.getByText('Run ID · device-a-web', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await computer.selectOption('QA WORKSTATION B');
    assert.equal(await deviceTable.locator('tbody tr').count(), 2);
    await computer.selectOption('');
    await timing.selectOption('comparison:5000/15000/7500');
    assert.equal(await deviceTable.locator('tbody tr').count(), 1);
    await deviceTable.getByRole('button', { name: '48 FPS', exact: true }).waitFor();
    await deviceTable.getByText('Median of 3 complete FPS results', { exact: true }).waitFor();
    assert.match(await performanceChart('fps').innerText(), /48/);
    assert.doesNotMatch(await performanceChart('fps').innerText(), /195|60 FPS/);
    await deviceTable.getByRole('button', { name: '60 FPS', exact: true }).waitFor();
    await deviceTable.getByText('Latest run from an incomplete repeat group', { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.ok(await devicePanel.locator('.summary-resources-scroll').evaluate(scroll => scroll.scrollWidth > scroll.clientWidth));
    await page.setViewportSize({ width: 1440, height: 1000 });
    publicHardware = false;
    await page.reload();
    await scenario.selectOption(JSON.stringify(['device-comparison', '1.0.0']));
    await timing.selectOption('comparison:5000/15000/7500');
    await deviceTable.getByRole('button', { name: '48 FPS', exact: true }).waitFor();
    assert.equal(await deviceTable.getByText(geforce, { exact: true }).count(), 0);
    publicHardware = true;
    await page.reload();

    await scenario.selectOption(JSON.stringify(['panzoom', '2.0.0']));
    await openDetailed();
    await gpuMode.selectOption('latest');

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.ok(await gpus.locator('.summary-scroll').evaluate(plot => plot.scrollWidth > plot.clientWidth));
    await page.getByRole('button', { name: 'Language', exact: true }).click();
    await page.getByRole('button', { name: 'Türkçe', exact: true }).click();
    await heading('Özet').waitFor();
    await gpus.getByRole('heading', { name: 'GPU’ya göre FPS', exact: true }).waitFor();
    assert.equal(await gpuMode.inputValue(), 'latest');
    assert.deepEqual(await gpuMode.getByRole('option').allTextContents(), ['En yüksek FPS', 'Son koşu']);
    await unknown.getByText('Bilinmiyor', { exact: true }).waitFor();
    assert.equal(await scenario.inputValue(), JSON.stringify(['panzoom', '2.0.0']));
    assert.match(await scenario.locator('option:checked').innerText(), /Kamera hareketi/);
    assert.match(await bar(applications, 'web-rtx-best').getAttribute('aria-label'), /116,4 FPS/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (screenshots) {
        await filterToggle.click();
        await page.evaluate(() => document.activeElement?.blur());
        await page.screenshot({ path: join(screenshots, 'qa-summary-demo-mobile-tr.png'), fullPage: true });
    }
    await openFilters();
    await scenario.selectOption(JSON.stringify(['device-comparison', '1.0.0']));
    await timing.selectOption('5000/15000/7500');
    const localizedDevices = page.getByRole('table', { name: 'Bilgisayara göre karşılaştırma' });
    await localizedDevices.getByText('Tekil sonuçlar', { exact: true }).waitFor();
    await localizedDevices.getByText('CPU %18,25 · RAM 400 MiB', { exact: true }).waitFor();
    await scenario.selectOption(JSON.stringify(['particles', '1.0.0']));
    const localizedReasons = page.getByRole('region', { name: 'FPS neden bilinmiyor?' });
    await localizedReasons.getByText('Hedef uygulama ölçüm tamamlanmadan kapandı.', { exact: true }).waitFor();
    await localizedReasons.getByText('Okunabilir bir FPS sayacı bulunamadı.', { exact: true }).waitFor();
    await scenario.selectOption(JSON.stringify(['frame-outcomes', '1.0.0']));
    await localizedReasons.getByText('Kare raporu alınamadı · Ölçüm sırasında hedef yanıt vermedi', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await scenario.selectOption(JSON.stringify(['observed-fps', '1.0.0']));
    const localizedTable = page.getByRole('table', { name: 'Uygulamaya göre son ölçümler' });
    await localizedTable.getByText('≥ 0,10').waitFor();
    await performance.getByRole('heading', { name: 'Ortalama FPS', exact: true }).waitFor();
    const reportedFps = performanceRow('fps', 'web');
    assert.equal(await reportedFps.locator(performanceBar).getAttribute('value'), '0.05',
        'An observed lower bound does not contribute to the average');
    assert.equal(await reportedFps.locator('.is-lower-bound').count(), 0);
    assert.deepEqual(await ids(applications), ['final-count']);
    await gpuMode.selectOption('highest');
    assert.deepEqual(await ids(gpus), ['final-count']);
    await gpuMode.selectOption('latest');
    await bar(gpus, 'trace-count').getByText('≥ 0,10', { exact: true }).waitFor();
    await bar(gpus, 'trace-count').click();
    await dialog.getByRole('region', { name: 'Gözlenen FPS (alt sınır)' }).getByText('≥ 0,10 FPS', { exact: true }).waitFor();
    await page.keyboard.press('Escape');

    await page.goto(address + '#measurements');
    await page.locator('#rows tr').first().waitFor();
    await page.locator('#scenario-filter').selectOption('frame-outcomes');
    await measuredRows.getByRole('row').filter({ hasText: 'QA stalled renderer' }).getByRole('button', { name: /ayrıntıları$/ }).click();
    const localizedEvidence = dialog.getByRole('region', { name: 'FPS ölçülemedi' });
    await localizedEvidence.getByText('Yeni kare çizimi durduktan sonra Windows son çizilen kareyi göstermeye devam edebilir.', { exact: true }).waitFor();
    await localizedEvidence.getByText(/12 mantıksal işlemciden birinin.*8,33/).waitFor();
    assert.ok(await localizedEvidence.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    await page.keyboard.press('Escape');
    await page.locator('#scenario-filter').selectOption('resource-load');
    await gpuLoadRow.getByRole('button', { name: /ayrıntıları$/ }).click();
    const localizedResources = dialog.getByRole('region', { name: 'Kaynak yükü ve olası darboğaz' });
    await localizedResources.getByText('Olası GPU 3B sınırı', { exact: true }).waitFor();
    assert.ok(await localizedResources.evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    await page.keyboard.press('Escape');
    await page.locator('#scenario-filter').selectOption('');
    assert.equal(new URL(page.url()).hash, '#measurements');
    await page.getByLabel('Senaryo', { exact: true }).selectOption('particles');
    await page.locator('#overview-chart .fps-unavailable').getByText('Hedef uygulama ölçüm tamamlanmadan kapandı.', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('.brand').click();
    await heading('Özet').waitFor();
    assert.equal(new URL(page.url()).hash, '#summary');

    await page.goto(address + '?scenario=icons#summary');
    assert.equal(await filterToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await scenario.isVisible(), false);
    await collapsedFilters.waitFor();
    assert.deepEqual(await collapsedFilterLabels(), await filterLabels());
    await filterToggle.press('Enter');
    assert.equal(await filterToggle.getAttribute('aria-expanded'), 'true');
    await scenario.waitFor();
    await filterToggle.press('Enter');
    assert.equal(await filterToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await scenario.isVisible(), false);
    await openEnvironment();
    await metric('CPU').press('Enter');
    assert.equal(await filterToggle.getAttribute('aria-expanded'), 'false', 'Changing the metric keeps filters collapsed');
    await metric('FPS').press('Enter');
    await openFilters();
    await scenario.waitFor();
    await openDetailed();
    await bar(gpus, 'chrome-nvidia-renderer').waitFor();
    assert.equal(await scenario.inputValue(), JSON.stringify(['icons', '1.1.0']));
    assert.deepEqual(await gpuGroup.evaluateAll(groups => groups.map(group => group.dataset.gpu)), [intel, geforce]);
    assert.deepEqual(await ids(gpus), ['chrome-intel-renderer', 'java-intel-renderer', 'chrome-nvidia-renderer', 'java-nvidia-renderer']);
    for (const [application, gpu, name] of [['chrome', 'intel', intel], ['chrome', 'nvidia', geforce], ['java', 'intel', intel], ['java', 'nvidia', geforce]]) {
        const column = bar(gpus, `${application}-${gpu}-renderer`);
        assert.equal(await column.evaluate(button => button.closest('[data-gpu]').dataset.gpu), name);
    }
    assert.equal(await fillColor(gpus, 'java-nvidia-renderer'), await fillColor(gpus, 'java-intel-renderer'));
    assert.notEqual(await fillColor(gpus, 'java-nvidia-renderer'), await fillColor(gpus, 'chrome-nvidia-renderer'));
    for (const id of ['chrome-renderer-unavailable', 'java-renderer-unavailable']) {
        assert.equal(await bar(gpus, id).count(), 0);
        await bar(applications, id).waitFor();
    }
    await bar(gpus, 'chrome-nvidia-renderer').press('Enter');
    const renderer = dialog.getByText('Chrome çizim GPU’su', { exact: true }).locator('..');
    await renderer.getByText(geforce, { exact: true }).waitFor();
    assert.deepEqual(await dialog.getByText('3B etkinliği kaydedilen GPU’lar', { exact: true }).locator('..').getByRole('listitem').allTextContents(), [intel, geforce]);
    await page.keyboard.press('Escape');
    await bar(gpus, 'java-nvidia-renderer').press('Enter');
    await dialog.getByText('Çizim GPU’su', { exact: true }).locator('..').getByText(geforce, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.goto(address + '?scenario=icons&scenarioVersion=not-a-version#summary');
    await page.locator('#view [role="alert"]').getByText(/not-a-version/).waitFor();
    assert.equal(await scenario.count(), 0);
    assert.match(page.url(), /scenarioVersion=not-a-version/);
    await page.locator('#view [role="alert"] button').filter({ hasText: '1.1.0' }).first().click();
    assert.equal(await scenario.inputValue(), JSON.stringify(['icons', '1.1.0']));
    await page.goBack();
    await page.locator('#view [role="alert"]').getByText(/not-a-version/).waitFor();
    await page.goto(address + '?scenario=icons&scenarioVersion=1.0.0#summary');
    await openDetailed();
    await bar(applications, 'other-scenario').waitFor();
    assert.equal(await scenario.inputValue(), JSON.stringify(['icons', '1.0.0']));
    await page.goto(address + '?scenario=not-a-scenario#summary');
    await page.locator('#view [role="alert"]').getByText(/not-a-scenario/).waitFor();
    assert.equal(await scenario.count(), 0);
    await page.goto(address + '?context=app%3Amissing#summary');
    await page.locator('#view [role="alert"] button').waitFor();
    assert.equal(await scenario.count(), 0);
    assert.match(page.url(), /context=app%3Amissing/);
    await page.goto(address + '?gpuMode=latest&scenario=panzoom&scenarioVersion=2.0.0#summary');
    await openDetailed();
    await latestWeb.waitFor();
    assert.equal(await gpuMode.inputValue(), 'latest');
    assert.deepEqual(await ids(applications), best);
    const filterNotice = page.locator('#view [role="alert"]');
    for (const key of ['computer', 'period', 'timing', 'renderSize', 'fpsScope', 'gpuMode', 'metric', 'activityDays']) {
        const stale = address + '?scenario=panzoom&scenarioVersion=2.0.0&' + key + '=invalid#summary';
        await page.goto(stale);
        await filterNotice.getByRole('button', { name: 'Filtreleri temizle' }).waitFor();
        assert.equal(page.url(), stale);
        assert.equal(await performance.count(), 0);
        assert.equal(await view.count(), 0);
    }
    await page.goto(address + '?scenarioVersion=2.0.0#summary');
    await filterNotice.getByText('Senaryo sürümü', { exact: true }).waitFor();
    await page.goto(address + '?gpuMode=invalid&timing=invalid&renderSize=invalid&computer=invalid&period=invalid' +
        '&fpsScope=invalid&metric=invalid&activityDays=invalid&ref=qa#summary');
    await filterNotice.getByText('Bilgisayar', { exact: true }).waitFor();
    assert.equal(await filterNotice.locator('li').count(), 8);
    await page.reload();
    const clearLink = filterNotice.getByRole('button', { name: 'Filtreleri temizle' });
    await clearLink.press('Enter');
    await performance.waitFor();
    assert.equal(new URL(page.url()).search, '?ref=qa');
    await page.goBack();
    await clearLink.click();
    await openEnvironment();
    await openDetailed();
    await bar(gpus, 'web-rtx-best').waitFor();
    assert.equal(await gpuMode.inputValue(), 'highest');
    assert.equal(await metric('FPS').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByLabel('Etkinlik aralığı').inputValue(), '7');
    assert.equal(await computer.inputValue(), '');
    assert.equal(await period.inputValue(), '');
    assert.ok([...new URL(page.url()).searchParams.values()].every(value => value !== 'invalid'));
    await reset.click();
    assert.equal(new URL(page.url()).search, '?ref=qa');
    await gpuMode.selectOption('latest');
    await page.locator('#menu-toggle').click();
    await page.getByRole('link', { name: 'Ölçümler', exact: true }).click();
    await page.locator('#menu-toggle').click();
    await page.getByRole('link', { name: 'Özet', exact: true }).click();
    await bar(gpus, 'web-rtx-best').waitFor();
    assert.equal(await gpuMode.inputValue(), 'highest');
    for (const [id, group, repetition, fps] of [
        ['slow', 'complete-group', 1, 10], ['middle', 'complete-group', 2, 20], ['outlier', 'complete-group', 3, 150],
        ['partial-group', 'missing-repeat', 1, 200], ['other-group', 'different-settings', 2, 210],
    ]) {
        runs.push(run(id, 0, fps, geforce, {
            effectiveFpsMethod: 'presentmon',
            applicationComparisonKey: 'repeat-test-environment',
            frameTimes: {sampleCount: 99, p50Ms: 16.5, p95Ms: 33.5, p99Ms: null},
            repetition: {group, repetition, repetitions: 3, eligible: true},
        }));
    }
    for (const [id, target, sprintId, sprintName, screen, samples] of [
        ['other-period', 0, 'qa-period-dec', 'December acceptance', renderSize, [70, 90, 110]],
        ['other-screen', 1, 'qa-period-nov', 'November acceptance', { width: 2560, height: 1440 }, [71, 91, 111]],
    ]) {
        for (const [index, fps] of samples.entries()) {
            runs.push(run(`${id}-${index + 1}`, target, fps, geforce, {
                sprintId, sprintName, screen, effectiveFpsMethod: 'presentmon',
                applicationComparisonKey: 'repeat-test-environment',
                repetition: { group: 'complete-group', repetition: index + 1, repetitions: 3, eligible: true },
            }));
        }
    }
    await page.reload();
    await openFilters();
    await timing.selectOption('comparison:5000/15000/7500');
    await openEnvironment();
    await openDetailed();
    const repeatCharts = page.locator('.summary-compare');
    assert.deepEqual(await repeatCharts.evaluateAll(charts => charts.map(chart =>
        [...chart.querySelectorAll('[id^=summary-targets] [data-run-id]')].map(bar => bar.dataset.runId)).sort()),
        [['middle'], ['other-period-2'], ['other-screen-2']]);
    assert.equal((await primaryRunIds()).length, 1, 'Each pairing option contains only one sprint and display setup');
    await bar(repeatCharts, 'middle').first().click();
    await dialog.getByText('Tipik kare aralığı (P50)').locator('..').getByText('16,5 ms').waitFor();
    await dialog.getByText('Kare aralıklarının %99’u bu süreyi aşmadı (P99)').locator('..')
        .getByText('En az 100 kare aralığı gerekir').waitFor();
    hasRuns = false;
    await page.reload();
    await heading('Özet').waitFor();
    await view.getByRole('heading', { name: 'Henüz yayımlanmış koşu yok.' }).waitFor();
    assert.equal(await view.getByRole('link', { name: 'Senaryoları incele' }).getAttribute('href'), address + '#scenarios');
    assert.ok(await view.getByLabel('Etkinlik aralığı').isDisabled());
    assert.equal(await view.locator('.summary-coverage, .summary-stats').count(), 0);
    assert.equal(await performance.count(), 0);
    assert.equal(await view.locator('button.summary-bar').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS Summary filter reset and deep links, per-computer FPS/CPU/RAM averages and contributors, selected computer run history and reference lines, six-application layout, run activity windows, paired device results, highest-FPS and latest-run GPU modes, Chrome and Java2D renderer groups, unknown FPS and true zero, role-projected hardware, keyboard, Turkish and mobile.');
} finally {
    await browser.close();
}
