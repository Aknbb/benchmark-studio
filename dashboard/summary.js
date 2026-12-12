import { locale } from './i18n.js';
import { activityMessages, runActivity } from './summary-activity.js';

const messages = {
    'Scenario {id} {version} is unavailable here. Choose an available version.': '{id} {version} senaryosu bu alanda bulunamadı. Mevcut bir sürümü seçin.',
    'Latest complete set per computer · median of 3 repeats': 'Her bilgisayarda son tam grup · 3 tekrarın ortancası',
    'Latest complete sets · median of 3 repeats': 'Son tam gruplar · 3 tekrarın ortancası',
    'No complete sets of 3 compatible repeats.': 'Karşılaştırılabilir 3 tekrarı tamamlanan grup yok.',
    ...activityMessages,
    'Scenario filters': 'Senaryo filtreleri',
    'Reset filters': 'Filtreleri sıfırla',
    'Application comparison': 'Uygulama karşılaştırması',
    'Comparison metric': 'Karşılaştırma metriği',
    'All scenario runs': 'Senaryonun tüm koşuları',
    'Application performance': 'Uygulama performansı',
    'Select a value to inspect its measurements.': 'Ölçümleri incelemek için bir değer seçin.',
    'Average FPS': 'Ortalama FPS',
    'Average CPU': 'Ortalama CPU',
    'Average RAM': 'Ortalama RAM',
    'FPS history': 'FPS geçmişi',
    'CPU history': 'CPU geçmişi',
    'RAM history': 'RAM geçmişi',
    'Most recent 4 runs per application version': 'Uygulama sürümü başına son 4 koşu',
    'One latest compatible reading per computer': 'Her bilgisayardan son uyumlu ölçüm',
    '1 computer': '1 bilgisayar',
    '{count} computers': '{count} bilgisayar',
    'View contributing measurements': 'Ortalamaya giren ölçümleri görüntüle',
    'Individual reading': 'Tekil ölçüm',
    'These FPS readings use different frame events.': 'Bu FPS ölçümleri farklı kare olaylarına dayanır.',
    'Average across {computers} · {value}': '{computers} ortalaması · {value}',
    'Min {min} · Max {max}': 'En az {min} · En çok {max}',
    'All computers average': 'Tüm bilgisayarlar ortalaması',
    'All computers · {value} FPS': 'Tüm bilgisayarlar · {value} FPS',
    'Compare by test environment': 'Test ortamına göre karşılaştır',
    'Test environment': 'Test ortamı',
    'Average private memory of the target process tree': 'Hedef süreç ağacının ortalama özel bellek kullanımı',
    'Resource averages are from the runs with the median FPS.': 'Kaynak ortalamaları, ortanca FPS değerini veren koşulardan alınır.',
    'Send a run from Benchmark Studio. Once published, its FPS, CPU and RAM measurements appear here.': 'Benchmark Studio’dan bir koşu gönderin. Koşu yayımlandığında FPS, CPU ve RAM ölçümlerini burada görebilirsiniz.',
    'Browse scenarios': 'Senaryoları incele',
    'Upload results': 'Sonuçları yükle',
    'Summary': 'Özet',
    'Summary filters': 'Özet filtreleri',
    'Timing profile': 'Süre profili',
    'Unrecorded timing': 'Kaydedilmemiş süreler',
    'Quick check · {times} s': 'Hızlı · {times} sn',
    'Custom timing · {times} s': 'Özel süre · {times} sn',
    'Standard · {times} s': 'Standart · {times} sn',
    'Comparison (3 repeats) · {times} s': 'Karşılaştırma (3 tekrar) · {times} sn',
    'Highest median FPS per application version': 'Uygulama sürümü başına en yüksek ortanca FPS',
    'Highest median FPS per application version and GPU': 'Uygulama sürümü ve GPU başına en yüksek ortanca FPS',
    'Each median uses three complete runs with matching settings.': 'Her ortanca, aynı koşullardaki üç tam ölçümden hesaplanır.',
    'Warm-up / measurement / capture': 'Isınma / ölçüm / görüntü',
    'Render size (px)': 'Çizim alanı (px)',
    '{scenario} · v{version}': '{scenario} · v{version}',
    '{dimensions} · content': '{dimensions} · içerik',
    '{dimensions} · window': '{dimensions} · pencere',
    'All computers': 'Tüm bilgisayarlar',
    'All periods': 'Tüm dönemler',
    'No options': 'Seçenek yok',
    'Comparison by computer': 'Bilgisayara göre karşılaştırma',
    'Scenario FPS by application': 'Senaryo FPS’i · Uygulama karşılaştırması',
    'Latest result for each application with matching settings.': 'Eşleşen ayarlarda her uygulamanın en son sonucu.',
    'Individual result': 'Tekil sonuç',
    'Computer and test environment': 'Bilgisayar ve test ortamı',
    'No complete set of three repeats': 'Üç tam tekrar bulunamadı',
    'Detailed FPS charts': 'Ayrıntılı FPS grafikleri',
    'Each row uses one test batch with matching workload and settings on the same computer. CPU and RAM values come from the linked runs.': 'Her satır aynı bilgisayarda eşleşen iş yükü ve ayarlarla çalıştırılan bir test grubunu gösterir. CPU ve RAM değerleri bağlantıdaki koşulara aittir.',
    'No matched test batches for these filters.': 'Bu filtrelere uyan test grubu yok.',
    'No test batch contains two compatible applications.': 'Bu seçimde iki uyumlu uygulama içeren test grubu yok.',
    'One application in this test batch': 'Bu test grubunda bir uygulama var',
    '1 run lacks comparable batch information.': '1 koşunun karşılaştırılabilir test grubu bilgisi eksik.',
    '{count} runs lack comparable batch information.': '{count} koşunun karşılaştırılabilir test grubu bilgisi eksik.',
    'Run the applications together and upload the complete benchmark ZIP.': 'Uygulamaları birlikte çalıştırın ve tam benchmark ZIP’ini yükleyin.',
    'This application has measurements in another test suite.': 'Bu uygulamanın ölçümleri başka bir test paketinde.',
    'The selected run filters contain no result from this application on this computer.': 'Seçili filtrelerde bu uygulamaya ve bilgisayara ait sonuç yok.',
    'Scenario bindings differ.': 'Senaryo bağlamaları farklı.',
    'Scenario input data differs.': 'Senaryo girdi verileri farklı.',
    'Measurement settings or client versions differ.': 'Ölçüm ayarları veya istemci sürümleri farklı.',
    'Screen settings or drawing sizes differ.': 'Ekran ayarları veya çizim boyutları farklı.',
    'Rendering adapters differ.': 'Çizimde kullanılan GPU’lar farklı.',
    'Refresh rate, power source or Windows build differs.': 'Yenileme hızı, güç kaynağı veya Windows derlemesi farklı.',
    'Pinned client packages differ.': 'Döneme sabitlenen istemci paketleri farklı.',
    'The test setup differs. Open the run details to review its settings.': 'Test kurulumu farklı. Ayarları incelemek için koşu ayrıntılarını açın.',
    'The result ZIP has no benchmark suite. Upload the complete benchmark ZIP.': 'Sonuç ZIP’i bir test paketine bağlı değil. Tam benchmark ZIP’ini yükleyin.',
    'The computer name is missing. Rerun the benchmark on the same computer.': 'Bilgisayar adı eksik. Benchmark’ı aynı bilgisayarda yeniden çalıştırın.',
    'Scenario inputs could not be verified. Rerun from a complete client package.': 'Senaryo girdileri doğrulanamadı. Tam istemci paketinden yeniden çalıştırın.',
    'Display evidence is missing or the display changed during the run. Keep the window and display settings fixed.': 'Ekran bilgisi eksik veya koşu sırasında ekran değişti. Pencere ve ekran ayarlarını sabit tutun.',
    'The rendering GPU could not be verified. Select a physical adapter and repeat the run.': 'Çizimde kullanılan GPU doğrulanamadı. Fiziksel bir GPU seçip koşuyu tekrarlayın.',
    'The application rendered on a different GPU. Select the GPU it uses or change its graphics preference and rerun.': 'Uygulama farklı bir GPU’da çizim yaptı. Kullandığı GPU’yu seçin veya grafik tercihini değiştirip koşuyu tekrarlayın.',
    'The target window lost focus. Rerun with the target in the foreground.': 'Hedef pencere odağı kaybetti. Hedef ön plandayken koşuyu tekrarlayın.',
    'Excluded from comparisons': 'Karşılaştırma dışı',
    'The run did not finish. Resume or repeat it.': 'Koşu tamamlanmadı. Koşuyu sürdürün veya tekrarlayın.',
    'Pairing information is unavailable. Use a complete benchmark ZIP or check the run details.': 'Eşleştirme bilgisi yok. Tam benchmark ZIP’ini kullanın veya koşu ayrıntılarını inceleyin.',
    'Test batch': 'Test grubu',
    'Comparable FPS': 'Karşılaştırılabilir FPS',
    'Individual results': 'Tekil sonuçlar',
    'Measurement group {count}': 'Ölçüm grubu {count}',
    'Fewer than two complete FPS results': 'İkiden az tam FPS sonucu',
    'No matching run': 'Eşleşen koşu yok',
    'Median of 3 complete FPS results': '3 tam FPS sonucunun ortancası',
    'Latest run from an incomplete repeat group': 'Eksik tekrar grubunun son koşusu',
    'CPU {value}%': 'CPU %{value}',
    'RAM {value} MiB': 'RAM {value} MiB',
    'Latest measurements by application': 'Uygulamaya göre son ölçümler',
    'Recent measurements': 'Son ölçümler',
    'CPU is the target process tree’s share of total processor capacity. RAM is its private memory.': 'CPU, hedef süreç ağacının toplam işlemci kapasitesinden kullandığı paydır. RAM, bu süreçlerin kullandığı özel bellektir.',
    'No runs with measurements match these filters.': 'Bu filtrelere uyan ölçümlü koşu yok.',
    'Average CPU (%)': 'Ortalama CPU (%)',
    'Average RAM (MiB)': 'Ortalama RAM (MiB)',
    'Application version': 'Uygulama sürümü',
    'FPS by application': 'Uygulamaya göre FPS',
    'FPS by version': 'Sürüme göre FPS',
    'FPS by GPU': 'GPU’ya göre FPS',
    'Highest recorded FPS per application version': 'Uygulama sürümü başına kaydedilen en yüksek FPS',
    'Highest recorded FPS per application version and GPU': 'Her uygulama sürümü ve GPU için kaydedilen en yüksek FPS',
    'Most recent run per application version and GPU': 'Her uygulama sürümü ve GPU için en son koşu',
    'Value shown in GPU charts': 'GPU grafiklerinde gösterilen değer',
    'Highest FPS': 'En yüksek FPS',
    'Highest median FPS': 'En yüksek ortanca FPS',
    'Latest run': 'Son koşu',
    '1 matching run': '1 eşleşen koşu',
    '{count} matching runs': '{count} eşleşen koşu',
    '1 eligible run': '1 uygun koşu',
    '{count} eligible runs': '{count} uygun koşu',
    'Charts use the selected scenario version, timing profile and render size. Select a column to open its run.': 'Grafikler seçili senaryo sürümünü, süre profilini ve çizim alanı boyutunu kullanır. Koşuyu açmak için bir sütun seçin.',
    'No published runs yet.': 'Henüz yayımlanmış koşu yok.',
    'No comparable FPS measurements match these filters.': 'Bu filtrelere uyan karşılaştırılabilir FPS ölçümü yok.',
    'No observed GPU is available for these runs.': 'Bu koşular için gözlenen GPU bilgisi yok.',
    'Why FPS is unknown': 'FPS neden bilinmiyor?',
    'Includes runs without a comparable render size.': 'Karşılaştırılabilir çizim alanı boyutu olmayan koşular da dahil.',
    '{target} · v{version}': '{target} · v{version}',
    '{value} samples in this run': 'Bu koşudaki örnek sayısı {value}',
    'View run': 'Koşuyu görüntüle',
    'FPS': 'FPS',
};

const selected = { scenario: '', timing: '', renderSize: '', computer: '', period: '' };
const filterParams = ['timing', 'renderSize', 'computer', 'period'];
const metricOptions = ['FPS', 'CPU', 'RAM'];
const summaryParams = ['scenario', 'scenarioVersion', ...filterParams, 'fpsScope', 'metric', 'gpuMode', 'activityDays'];
let summaryLink = null;
let gpuMode = 'highest';
let fpsScope = '';
let comparisonMetric = 'FPS';
let activityDays = 7;
let filtersOpen = !window.matchMedia('(max-width: 610px)').matches;
let detailedChartsOpen = true;
let environmentDetailsOpen = false;

export function restoreSummaryRoute(search, reset = false) {
    if (!search && !reset) return;
    selected.scenario = '';
    for (const key of filterParams) selected[key] = search?.get(key) || '';
    summaryLink = search?.has('scenario') ? search : null;
    gpuMode = search?.get('gpuMode') === 'latest' ? 'latest' : 'highest';
    fpsScope = search?.get('fpsScope') || '';
    const metric = search?.get('metric');
    comparisonMetric = metricOptions.includes(metric) ? metric : 'FPS';
    if (fpsScope && comparisonMetric !== 'FPS') environmentDetailsOpen = true;
    activityDays = search?.get('activityDays') === '30' ? 30 : 7;
}

function saveSummaryRoute(ctx, change = 'update') {
    const url = new URL(window.location.href);
    if (change === 'restore' && !summaryParams.some(key => url.searchParams.has(key))) return;
    for (const key of summaryParams) url.searchParams.delete(key);
    if (change !== 'reset') {
        if (selected.scenario) {
            const [scenario, version] = JSON.parse(selected.scenario);
            url.searchParams.set('scenario', scenario);
            if (version) url.searchParams.set('scenarioVersion', version);
        }
        for (const key of filterParams) {
            if (selected[key]) url.searchParams.set(key, selected[key]);
        }
        if (fpsScope) url.searchParams.set('fpsScope', fpsScope);
        if (comparisonMetric !== 'FPS') url.searchParams.set('metric', comparisonMetric);
        if (gpuMode !== 'highest') url.searchParams.set('gpuMode', gpuMode);
        if (activityDays !== 7) url.searchParams.set('activityDays', activityDays);
    }
    if (url.href === window.location.href) return;
    if (change === 'restore') ctx.replaceRoute(url);
    else ctx.pushRoute(url);
}
const tuple = (...parts) => JSON.stringify(parts);
const scenarioKey = run => tuple(run.scenario, run.scenarioVersion);
const targetKey = run => tuple(run.target, run.targetVersion);
function timingKey(settings) {
    const times = [settings?.warmupMs, settings?.durationMs, settings?.captureMs];
    return times.every(Number.isSafeInteger) ? times.join('/') : 'unknown';
}
const computerKey = run => run.computerName?.trim().toUpperCase() || '~unreported';
const periodKey = run => run.sprintId || '~standalone';
export function profileKey(run) {
    const profile = run.repetition ? 'comparison' : run.benchmarkTiming?.profile;
    return (profile ? profile + ':' : '') + timingKey(run.benchmarkTiming);
}

export function profileLabel(key, t) {
    const [times, profile] = key.split(':').reverse();
    if (times === 'unknown') return t('Unrecorded timing');
    const seconds = times.split('/').map(ms => number(Number(ms) / 1000, 3)).join(' / ');
    const label = { comparison: 'Comparison (3 repeats) · {times} s', quick: 'Quick check · {times} s',
        standard: 'Standard · {times} s', custom: 'Custom timing · {times} s' }[profile];
    return label ? t(label, { times: seconds }) : seconds + (locale() === 'tr-TR' ? ' sn' : ' s');
}
const number = (value, digits = 0) => value.toLocaleString(locale(), { maximumFractionDigits: digits });
export const fpsText = value => value > 99999 || (value > 0 && value < .01)
    ? value.toLocaleString(locale(), { notation: 'scientific', maximumFractionDigits: 2 }) : number(value, 2);
export const isObservedFps = run => run.effectiveFpsScope === 'observed_frame_lower_bound';
export function fpsReading(run) {
    if (!Number.isFinite(run.effectiveFps) || run.effectiveFps < 0) return null;
    if (isObservedFps(run) && (!(run.effectiveFps > 0) ||
        !Number.isSafeInteger(run.effectiveFpsCount) || run.effectiveFpsCount <= 0 ||
        !Number.isSafeInteger(run.effectiveFpsWindowMs) || run.effectiveFpsWindowMs <= 0)) return null;
    return run.effectiveFps;
}
export function runFpsText(run) {
    if (!isObservedFps(run)) return fpsText(run.effectiveFps);
    // Truncate before localization so a displayed lower bound never overstates the observed rate.
    const value = Math.floor(run.effectiveFpsCount * 1000 * 10000 / run.effectiveFpsWindowMs) / 10000;
    return '≥ ' + value.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
const valuesByName = entries => [...entries].sort((a, b) => a[1].localeCompare(b[1], locale(), { numeric: true }));
// The portable runner's RFC 3339 timestamps can retain nanoseconds.
const subMillisecond = stamp => (stamp.match(/\.(\d+)/)?.[1] ?? '').slice(3, 9).padEnd(6, '0');
export const newestRunFirst = (a, b) => Date.parse(b.recordedUtc) - Date.parse(a.recordedUtc) ||
    subMillisecond(b.recordedUtc).localeCompare(subMillisecond(a.recordedUtc)) || a.id.localeCompare(b.id);
const byRecordedTime = (a, b) => newestRunFirst(a.run, b.run);
const byFps = (a, b) => b.run.effectiveFps - a.run.effectiveFps || byRecordedTime(a, b);
const exactFpsSeries = run => tuple(
    run.effectiveFpsMethod, run.effectiveFpsSource, run.effectiveFpsScope, run.effectiveFpsVersion,
);
export const fpsSeries = run => run.effectiveFpsMethod === 'ocr' ? 'ocr' : exactFpsSeries(run);
const customScopes = new Map([
    ['canvas2d_draw_complete', 'Completed canvas draws'],
    ['swing_paint_complete', 'Completed window paints'],
    ['opengl_swap_complete', 'Frames handed to the graphics system'],
]);
export function fpsScopeLabel(run, t) {
    if (run.effectiveFpsMethod === 'ocr') return t('On-screen FPS counter');
    if (run.effectiveFpsMethod === 'presentmon') return t('Displayed frames');
    if (run.effectiveFpsMethod === 'custom') {
        const source = run.effectiveFpsSource;
        const label = customScopes.get(source);
        if (label) return t(label);
        return source ? t('Application-reported frames · {source}', { source }) : t('Application-reported frames');
    }
    return t('Unknown');
}

export function renderSize(run) {
    if (run.displayChanged !== false) return null;
    for (const [kind, size] of [['content', run.viewport], ['window', run.client]]) {
        if (Number.isSafeInteger(size?.width) && size.width > 0 && Number.isSafeInteger(size.height) && size.height > 0) {
            return { kind, width: size.width, height: size.height, key: tuple(kind, size.width, size.height) };
        }
    }
    return null;
}

function measured(run) {
    return finished(run) && fpsReading(run) !== null;
}

const finished = run => run.status === 'complete' || run.status === 'partial';
const resourceReading = value => Number.isFinite(value) && value >= 0 ? value : null;

function hasFpsRecord(run) {
    return run.effectiveFpsMethod !== 'ocr' || run.hudFps != null || measured(run) || run.effectiveFpsReason !== 'hud_ocr_not_recorded';
}

export function observedGpu(run) {
    if (run.renderGpuStatus != null) {
        return run.renderGpuStatus === 'verified' && typeof run.renderGpu === 'string' ? run.renderGpu.trim() || null : null;
    }
    if (!['observed', 'verified'].includes(run.gpuStatus) || typeof run.gpu !== 'string') return null;
    return run.gpu.trim() || null;
}

function pairedEnvironment(run, evidence) {
    const size = renderSize(run);
    const screen = run.screen;
    const machine = computerKey(run);
    if (!evidence || !size || machine === '~unreported' ||
        !Number.isSafeInteger(screen?.width) || screen.width <= 0 ||
        !Number.isSafeInteger(screen?.height) || screen.height <= 0) return null;
    return tuple(periodKey(run), machine, evidence, size.key, screen.width, screen.height);
}

function applicationEnvironment(run) {
    // Standalone runs can only be paired with measurements from the same suite.
    const evidence = run.sprintId && run.applicationComparisonKey || run.deviceComparisonKey;
    return pairedEnvironment(run, evidence);
}

const missingPairingEvidence = 'Pairing information is unavailable. Use a complete benchmark ZIP or check the run details.';
const pairingEvidenceNotes = new Map([
    ['missing_suite', 'The result ZIP has no benchmark suite. Upload the complete benchmark ZIP.'],
    ['missing_computer', 'The computer name is missing. Rerun the benchmark on the same computer.'],
    ['missing_scenario_inputs', 'Scenario inputs could not be verified. Rerun from a complete client package.'],
    ['display_unavailable', 'Display evidence is missing or the display changed during the run. Keep the window and display settings fixed.'],
    ['gpu_unverified', 'The rendering GPU could not be verified. Select a physical adapter and repeat the run.'],
    ['gpu_mismatch', 'The application rendered on a different GPU. Select the GPU it uses or change its graphics preference and rerun.'],
    ['target_window_not_foreground', 'The target window lost focus. Rerun with the target in the foreground.'],
    ['run_incomplete', 'The run did not finish. Resume or repeat it.'],
]);
const pairingDifferences = new Map([
    ['binding', 'Scenario bindings differ.'],
    ['inputs', 'Scenario input data differs.'],
    ['settings', 'Measurement settings or client versions differ.'],
    ['display', 'Screen settings or drawing sizes differ.'],
    ['gpu', 'Rendering adapters differ.'],
    ['system', 'Refresh rate, power source or Windows build differs.'],
    ['release', 'Pinned client packages differ.'],
]);

export function pairingEvidenceNote(run) {
    return pairingEvidenceNotes.get(run.comparisonBlocker || run.deviceComparisonEvidence?.reason) || missingPairingEvidence;
}

const comparisonPeerKey = (run, target) => tuple(periodKey(run), scenarioKey(run), computerKey(run), target);

function comparisonPeers(runs) {
    const groups = new Map();
    for (const run of runs) {
        if (run.benchmarkRetry) continue;
        const key = comparisonPeerKey(run, targetKey(run));
        if (!groups.has(key)) groups.set(key, new Map());
        const suites = groups.get(key);
        const suite = run.deviceComparisonEvidence?.suite;
        if (!suites.has(suite)) suites.set(suite, new Map());
        const variants = suites.get(suite);
        const evidence = run.deviceComparisonKey || run.deviceComparisonEvidence?.reason || run.id;
        variants.set(evidence, run);
    }
    return groups;
}

function pairingNotes(reference, target, peers, explainOtherSuites = true) {
    const suites = peers.get(comparisonPeerKey(reference, target));
    if (!suites) return explainOtherSuites ? ['The selected run filters contain no result from this application on this computer.'] : [];
    const suite = reference.deviceComparisonEvidence?.suite;
    const candidates = suite && suites.get(suite);
    if (!candidates?.size) {
        if (!explainOtherSuites) return [];
        if (suite) {
            for (const otherSuite of suites.keys()) {
                if (otherSuite) return ['This application has measurements in another test suite.'];
            }
        }
        return [missingPairingEvidence];
    }

    const left = reference.deviceComparisonEvidence?.fields;
    let closest = null;
    let unavailable = null;
    for (const candidate of candidates.values()) {
        if (candidate.deviceComparisonKey && candidate.deviceComparisonKey === reference.deviceComparisonKey) return [];
        if (!candidate.deviceComparisonKey) {
            unavailable ??= pairingEvidenceNote(candidate);
            continue;
        }
        const right = candidate.deviceComparisonEvidence?.fields;
        const reasons = [];
        for (const [field, label] of pairingDifferences) {
            if (left?.[field] && right?.[field] && left[field] !== right[field]) reasons.push(label);
        }
        if (reasons.length && (!closest || reasons.length < closest.length)) closest = reasons;
    }
    if (closest) return closest;
    if (unavailable) return [unavailable];
    return ['The test setup differs. Open the run details to review its settings.'];
}

const repeatKey = run => run.repetition?.group && tuple(
    periodKey(run), targetKey(run), run.repetition.group, renderSize(run)?.key, run.screen?.width, run.screen?.height,
);

function medianRuns(runs, metric = null) {
    const groups = new Map();
    for (const run of runs) {
        const context = run.repetition;
        const key = repeatKey(run);
        if (run.benchmarkRetry || run.status !== 'complete' || fpsReading(run) === null || isObservedFps(run) ||
            !context?.eligible || !key || context.repetitions !== 3 || ![1, 2, 3].includes(context.repetition)) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(run);
    }
    const medians = [];
    for (const group of groups.values()) {
        if (group.length !== 3 || new Set(group.map(run => run.repetition.repetition)).size !== 3) continue;
        const read = metric ? metric.read : fpsReading;
        if (group.some(run => read(run) === null)) continue;
        group.sort((a, b) => read(a) - read(b) || newestRunFirst(a, b));
        medians.push(group[1]);
    }
    return medians;
}

function representativeRuns(runs, key, compare = byFps) {
    const groups = new Map();
    for (const run of runs) {
        const id = key(run);
        const previous = groups.get(id);
        const count = (previous?.count ?? 0) + (compare === byFps ? run.repetition?.repetitions ?? 1 : 1);
        groups.set(id, !previous || compare({ run }, previous) < 0 ? { run, count } : { run: previous.run, count });
    }
    return [...groups.values()].sort((a, b) => (b.run.effectiveFps ?? -1) - (a.run.effectiveFps ?? -1) || compare(a, b));
}

function gpuGroups(runs, applicationOrder) {
    const groups = new Map();
    for (const run of runs) {
        const gpu = observedGpu(run);
        if (!gpu) continue;
        if (!groups.has(gpu)) groups.set(gpu, []);
        groups.get(gpu).push(run);
    }
    const result = [];
    for (const [name, rows] of groups) {
        let bars = representativeRuns(rows, targetKey, gpuMode === 'latest' ? byRecordedTime : byFps);
        if (gpuMode === 'latest') {
            // Older archives can predate HUD OCR entirely. A series with any OCR history
            // still shows its actual latest run, even when that run has no reading.
            const withReading = new Set(rows.filter(hasFpsRecord).map(targetKey));
            bars = bars.filter(item => withReading.has(targetKey(item.run)));
        }
        if (!bars.length) continue;
        const highest = bars.reduce((max, { run }) => isObservedFps(run) ? max : Math.max(max, run.effectiveFps ?? -1), -1);
        bars.sort(applicationOrder);
        result.push({ name, bars, highest });
    }
    return result.sort((a, b) => b.highest - a.highest || a.name.localeCompare(b.name, locale()));
}

function colorMap(runs) {
    const identities = [...new Set(runs.map(targetKey))].sort();
    return new Map(identities.map((key, index) => [key, index % 12]));
}

function tickStep(fps) {
    if (fps < 1e-6) return .25;
    const interval = fps / 4;
    const power = 10 ** Math.floor(Math.log10(interval));
    const step = ([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8].find(candidate => candidate * power >= interval) ?? 10) * power;
    return Number.isFinite(step * 4) ? step : interval;
}

function filter({ element, t }, key, id, label, options, onChange, preferred = '') {
    if (!options.some(([value]) => value === selected[key])) selected[key] = preferred || options[0]?.[0] || '';
    const field = element('label');
    const select = element('select');
    select.id = 'summary-' + id;
    for (const [value, name] of options.length ? options : [['', t('No options')]]) {
        const option = element('option', name);
        option.value = value;
        select.append(option);
    }
    select.value = selected[key];
    select.title = select.selectedOptions[0]?.textContent || '';
    select.disabled = options.length === 0;
    select.addEventListener('change', () => {
        selected[key] = select.value;
        onChange(select.id);
    });
    field.append(element('span', t(label)), select);
    return field;
}

function scenarioFpsGroups(runs, comparison) {
    const groups = new Map();
    for (const run of runs) {
        if (run.benchmarkRetry) continue;
        const gpu = observedGpu(run);
        const method = run.effectiveFpsMethod ?? '';
        const environment = applicationEnvironment(run);
        const key = tuple(environment || (comparison && repeatKey(run)) || run.id, method);
        if (!groups.has(key)) groups.set(key, { key, gpu, runs: [] });
        groups.get(key).runs.push(run);
    }
    for (const group of groups.values()) {
        group.runs.sort(newestRunFirst);
        group.latest = group.runs[0];
        group.results = new Map();
        const ranked = comparison ? medianRuns(group.runs) : group.runs;
        for (const run of [...ranked].sort(newestRunFirst)) {
            if (!group.results.has(run.target)) group.results.set(run.target, run);
        }
    }
    return [...groups.values()].sort((a, b) => b.results.size - a.results.size || newestRunFirst(a.latest, b.latest));
}

function applicationComparison(ctx, matches, comparison, colors, candidates) {
    const { element, glyph, t, action, computer, stamp, targetName, openDetails, fpsReasonText } = ctx;
    const isFps = comparisonMetric === 'FPS';
    const isCpu = comparisonMetric === 'CPU';
    const chart = element('section', null, 'summary-scenario-fps card');
    chart.id = 'summary-scenario-fps';
    const redraw = focusId => {
        const next = applicationComparison(ctx, matches, comparison, colors, candidates);
        chart.replaceWith(next);
        saveSummaryRoute(ctx);
        next.querySelector('#' + focusId)?.focus({ preventScroll: true });
    };
    const heading = element('h2', t('Application comparison'));
    heading.prepend(glyph('pulse'));
    heading.id = 'summary-scenario-fps-heading';
    chart.setAttribute('aria-labelledby', heading.id);
    const head = element('header', null, 'summary-scenario-fps-head');
    const selector = element('div', null, 'summary-metric-switch');
    selector.setAttribute('role', 'group');
    selector.setAttribute('aria-label', t('Comparison metric'));
    for (const metric of metricOptions) {
        const button = action(metric, () => {
            if (metric === comparisonMetric) return;
            comparisonMetric = metric;
            redraw(button.id);
        }, 'summary-metric');
        button.id = 'summary-metric-' + metric.toLowerCase();
        button.setAttribute('aria-pressed', String(comparisonMetric === metric));
        selector.append(button);
    }
    head.append(heading, selector);
    chart.append(head);
    const groups = scenarioFpsGroups(matches, comparison);
    const active = groups.find(group => group.key === fpsScope) ?? groups[0];
    fpsScope = active?.key ?? '';
    if (!active) {
        chart.append(element('p', t('No runs with measurements match these filters.'), 'summary-empty'));
        return chart;
    }

    const scopeName = group => [
        computer(group.latest), group.gpu,
        ctx.sprintName(group.latest),
        group.latest.screen && `${group.latest.screen.width} × ${group.latest.screen.height}`,
        group.runs.length === 1 && targetName(group.latest),
    ].filter(Boolean).join(' · ');
    const environment = element('div', null, 'summary-environment');
    const environmentLabel = element('span', t('Test environment'), 'summary-field-label');
    if (groups.length > 1) {
        const select = element('select');
        select.id = 'summary-fps-scope';
        select.setAttribute('aria-label', t('Computer and test environment'));
        const names = groups.map(scopeName);
        const duplicates = new Map();
        for (const name of names) duplicates.set(name, (duplicates.get(name) ?? 0) + 1);
        for (const [index, group] of groups.entries()) {
            const name = names[index];
            const label = duplicates.get(name) > 1 ? name + ' · ' + stamp(group.latest.recordedUtc) : name;
            const option = element('option', label);
            option.value = group.key;
            select.append(option);
        }
        select.value = active.key;
        select.title = select.selectedOptions[0].textContent;
        select.addEventListener('change', () => {
            fpsScope = select.value;
            redraw(select.id);
        });
        const label = element('label');
        const picker = element('span', null, 'summary-scope-picker');
        const selectedName = element('span', select.title);
        selectedName.setAttribute('aria-hidden', 'true');
        picker.append(selectedName, select);
        label.append(environmentLabel, picker);
        environment.append(label);
    } else {
        environment.append(environmentLabel, element('span', scopeName(active)));
    }
    chart.append(environment);
    const context = element('p', null, 'summary-comparison-caption');
    if (comparison && active.results.size) {
        context.append(t(isFps ? 'Each median uses three complete runs with matching settings.' :
            'Resource averages are from the runs with the median FPS.'));
    } else if (active.results.size > 1) {
        context.append(t('Latest result for each application with matching settings.'));
    } else {
        context.append(t('Individual result'));
    }
    if (active.results.size < 2) {
        if (active.latest.deviceComparisonKey) {
            const notes = new Set();
            const peers = comparisonPeers(candidates);
            for (const target of new Set(candidates.filter(run => run.target !== active.latest.target).map(targetKey))) {
                for (const note of pairingNotes(active.latest, target, peers, false)) notes.add(note);
            }
            for (const note of notes) context.append(' ', t(note));
        } else if (active.latest.deviceComparisonEvidence?.reason) {
            context.append(' ', t(pairingEvidenceNote(active.latest)));
        }
    }

    const identities = new Map();
    for (const run of active.runs) {
        if (!identities.has(run.target)) identities.set(run.target, run);
    }
    const orderedTargets = valuesByName([...identities].map(([id, run]) => [id, targetName(run)]));
    const cards = element('div', null, 'summary-scenario-fps-grid');
    const metricValue = run => {
        if (!finished(run)) return null;
        if (isFps) return fpsReading(run);
        return resourceReading(isCpu ? run.cpuPercent : run.ramMiB);
    };
    const exact = [...active.results.values()].filter(run => metricValue(run) !== null && (!isFps || !isObservedFps(run)));
    const mixedSources = isFps && new Set(exact.map(exactFpsSeries)).size > 1;
    if (mixedSources) context.append(' ', t('These FPS readings use different frame events.'));
    const peak = exact.reduce((max, run) => Math.max(max, metricValue(run)), 0);
    const maximum = isCpu ? 100 : peak;
    const hasScale = maximum > 0 && !mixedSources && (!isFps || exact.length > 1);
    for (const [id, name] of orderedTargets) {
        const run = active.results.get(id);
        const fallback = identities.get(id);
        const card = element('div', null, 'summary-target-fps');
        card.dataset.targetId = id;
        const identity = element('div', null, 'summary-target-head');
        identity.append(element('h3', name));
        card.append(identity);
        if (!run) {
            card.classList.add('summary-target-empty');
            card.append(element('p', t('No complete set of three repeats'), 'hint'),
                action(t('View run'), () => openDetails('api/runs/' + encodeURIComponent(fallback.id)), 'link-button'));
        } else {
            const reading = metricValue(run);
            const details = action('', () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'link-button summary-target-fps-value');
            if (reading === null) {
                details.append(element('span', t('Unknown'), 'summary-missing-value'));
            } else if (isCpu) {
                const parts = new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 2 }).formatToParts(reading / 100);
                for (const part of parts) {
                    details.append(part.type === 'percentSign' ? element('small', part.value) : part.value);
                }
            } else {
                details.append(isFps ? runFpsText(run) : number(reading, 2), element('small', isFps ? ' FPS' : ' MiB'));
            }
            details.dataset.runId = run.id;
            const label = isFps && reading !== null ? details.textContent : comparisonMetric + ' · ' + details.textContent;
            details.setAttribute('aria-label', [t('View run'), targetVersion(ctx, run), label].join(' · '));
            card.dataset.color = colors.get(targetKey(run));
            identity.append(glyph('openRun'));
            card.append(details);
            if (reading !== null && hasScale && (!isFps || !isObservedFps(run))) {
                const fill = element('progress');
                fill.max = maximum;
                fill.value = reading;
                fill.setAttribute('aria-hidden', 'true');
                card.append(fill);
            }
            const scope = isFps ? (reading === null ? fpsReasonText(run) : fpsScopeLabel(run, t)) :
                t(isCpu ? 'Average target process-tree CPU' : 'Average private memory of the target process tree');
            const status = run.status === 'complete' ? '' :
                t({ partial: 'Partial', failed: 'Failed', cancelled: 'Cancelled' }[run.status] || 'Unavailable');
            const metadata = element('div', null, 'summary-target-meta');
            if (run.targetVersion) metadata.append(element('span', 'v' + run.targetVersion));
            if (status) metadata.append(element('span', status, 'summary-status'));
            if (scope) metadata.append(element('small', scope));
            card.append(metadata);
        }
        cards.append(card);
    }
    chart.append(cards);
    if (hasScale) {
        const scale = element('div', null, 'summary-metric-scale');
        scale.append(element('span', number(0)), element('span', isFps ? fpsText(maximum) + ' FPS' :
            isCpu ? (1).toLocaleString(locale(), { style: 'percent' }) : number(maximum, 2) + ' MiB'));
        chart.append(scale);
    }
    if (context.textContent) chart.append(context);
    return chart;
}

function targetVersion({ t, targetName }, run) {
    return t('{target} · v{version}', { target: targetName(run), version: run.targetVersion });
}

function runCount(t, count, latest = false) {
    if (latest) return count === 1 ? t('1 matching run') : t('{count} matching runs', { count: number(count) });
    return count === 1 ? t('1 eligible run') : t('{count} eligible runs', { count: number(count) });
}

function valueLabel(value, maximum) {
    const ns = 'http://www.w3.org/2000/svg';
    const graphic = document.createElementNS(ns, 'svg');
    graphic.classList.add('summary-column-label');
    graphic.setAttribute('aria-hidden', 'true');
    const label = document.createElementNS(ns, 'text');
    label.classList.add('summary-column-value');
    label.setAttribute('x', '50%');
    label.setAttribute('y', ((1 - value / maximum) * 100) + '%');
    label.setAttribute('dy', '-6');
    label.textContent = fpsText(value);
    graphic.append(label);
    return graphic;
}

function bar(ctx, item, maximum, colors, gpu) {
    const { element, action, t, computer, openDetails } = ctx;
    const { run, count } = item;
    const color = colors.get(targetKey(run));
    const known = measured(run);
    const reading = known ? runFpsText(run) + ' ' + t('FPS') : t('Unknown') + ' · ' + ctx.fpsReasonText(run);
    const series = targetVersion(ctx, run);
    const sampleCount = run.effectiveFpsCount ?? run.hudFps?.count;
    const label = [
        t('View run'), series, gpu, computer(run), reading, runCount(t, count, gpu && gpuMode === 'latest'),
        !isObservedFps(run) && Number.isFinite(sampleCount) && t('{value} samples in this run', { value: number(sampleCount) }),
    ].filter(Boolean).join(' · ');
    const button = action('', () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'summary-bar');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.runId = run.id;
    button.dataset.targetId = run.target;
    button.dataset.targetVersion = run.targetVersion;
    button.dataset.color = color;
    const track = element('span', null, 'summary-column-track');
    if (!known || isObservedFps(run)) {
        track.append(element('span', known ? runFpsText(run) : t('Unknown'), 'summary-column-unknown'));
        button.append(track);
        return button;
    }
    const fill = element('progress');
    fill.max = maximum;
    fill.value = run.effectiveFps;
    fill.setAttribute('aria-hidden', 'true');
    track.append(fill, valueLabel(run.effectiveFps, maximum));
    if (run.effectiveFps === 0) track.append(element('span', null, 'summary-zero'));
    button.append(track);
    return button;
}

function chart(ctx, { id, title, subtitle, groups, colors, step, empty, legendItems = [], control }) {
    const { element, t } = ctx;
    const gpu = legendItems.length > 0;
    const card = element('section', null, 'summary-chart card');
    card.id = id;
    card.setAttribute('aria-labelledby', id + '-heading');
    const header = element('header', null, 'summary-chart-head');
    const heading = element('h2', t(title));
    heading.id = id + '-heading';
    header.append(heading);
    if (control) header.append(control);
    header.append(element('p', t(subtitle)));
    card.append(header);
    if (!groups.length) {
        card.append(element('p', t(empty), 'summary-empty'));
        return card;
    }
    if (gpu) {
        const legend = element('ul', null, 'summary-legend');
        for (const { run } of legendItems) {
            const label = element('li', targetVersion(ctx, run));
            label.dataset.color = colors.get(targetKey(run));
            legend.append(label);
        }
        card.append(legend);
    }
    const figure = element('figure', null, gpu ? 'summary-figure summary-figure-gpu' : 'summary-figure');
    const axis = element('div', null, 'summary-y-axis');
    axis.setAttribute('aria-hidden', 'true');
    axis.append(element('span', t('FPS'), 'summary-axis-unit'));
    const ticks = element('div', null, 'summary-ticks');
    for (let tick = 4; tick >= 0; tick--) {
        ticks.append(element('span', fpsText(step * tick)));
    }
    axis.append(ticks);
    const area = element('div', null, 'summary-scroll');
    const plot = element('div', null, 'summary-plot');
    for (const group of groups) {
        const section = element('div', null, 'summary-plot-group');
        if (gpu) section.dataset.gpu = group.name;
        const columns = element('div', null, 'summary-columns');
        for (const item of group.bars) columns.append(bar(ctx, item, step * 4, colors, gpu ? group.name : null));
        const caption = element('div', null, 'summary-group-label');
        const name = element('strong', group.name);
        name.title = group.name;
        caption.append(name);
        const count = group.bars.reduce((total, item) => total + item.count, 0);
        caption.append(element('small', runCount(t, count, gpu && gpuMode === 'latest')));
        section.append(columns, caption);
        plot.append(section);
    }
    area.append(plot);
    figure.append(axis, area);
    card.append(figure);
    return card;
}

function gpuModeControl({ element, t }, redraw, comparison) {
    const control = element('select');
    control.id = 'summary-gpu-mode';
    control.setAttribute('aria-label', t('Value shown in GPU charts'));
    for (const [value, label] of [['highest', comparison ? 'Highest median FPS' : 'Highest FPS'], ['latest', 'Latest run']]) {
        const option = element('option', t(label));
        option.value = value;
        control.append(option);
    }
    control.value = gpuMode;
    control.addEventListener('change', () => {
        gpuMode = control.value;
        redraw(control.id);
    });
    return control;
}

const historyLimit = 4;

function latestMeasurements(ctx, matches) {
    const measuredRuns = matches.filter(run => finished(run) &&
        (measured(run) || resourceReading(run.cpuPercent) !== null || resourceReading(run.ramMiB) !== null))
        .sort(newestRunFirst);
    const versions = new Map();
    for (const run of measuredRuns) {
        const key = targetKey(run);
        if (!versions.has(key)) versions.set(key, []);
        const runs = versions.get(key);
        if (runs.length < historyLimit) runs.push(run);
    }
    const histories = [...versions.values()].sort(([left], [right]) =>
        targetVersion(ctx, left).localeCompare(targetVersion(ctx, right), locale(), { numeric: true }));
    const recent = ctx.specificApplication ? measuredRuns.slice(0, 10) : histories.map(runs => runs[0]);
    return { histories, recent };
}

const performanceMetrics = [
    {
        id: 'fps', average: 'Average FPS', history: 'FPS history', unit: 'FPS',
        read: fpsReading, format: fpsText, step: tickStep,
    },
    {
        id: 'cpu', average: 'Average CPU', history: 'CPU history', unit: '%',
        read: run => resourceReading(run.cpuPercent), format: value => number(value, 2), step: () => 25,
    },
    {
        id: 'ram', average: 'Average RAM', history: 'RAM history', unit: 'MiB',
        read: run => resourceReading(run.ramMiB), format: value => number(value, 2),
        step: peak => Math.max(64, Math.ceil(peak / 256) * 64),
    },
];

function averagesByComputer(runs, metric) {
    const versions = new Map();
    for (const run of runs) {
        const computer = computerKey(run);
        const value = metric.read(run);
        const isFps = metric.id === 'fps';
        if (run.comparisonBlocker || computer === '~unreported' || !finished(run) ||
            value === null || !renderSize(run) || (isFps && isObservedFps(run))) continue;
        const key = targetKey(run);
        const cohort = isFps ? exactFpsSeries(run) : metric.id;
        if (!versions.has(key)) versions.set(key, new Map());
        const cohorts = versions.get(key);
        if (!cohorts.has(cohort)) cohorts.set(cohort, new Map());
        const machines = cohorts.get(cohort);
        const previous = machines.get(computer);
        if (!previous || newestRunFirst(run, previous.run) < 0) machines.set(computer, { run, value });
    }
    return new Map([...versions].map(([key, cohorts]) => [
        key,
        [...cohorts].map(([cohort, machines]) => {
            const samples = [...machines.values()].sort((a, b) => newestRunFirst(a.run, b.run));
            const stats = samples.reduce(({ total, min, max }, { value }) => ({
                total: total + value, min: Math.min(min, value), max: Math.max(max, value),
            }), { total: 0, min: Infinity, max: -Infinity });
            return { cohort, run: samples[0].run, value: stats.total / samples.length, min: stats.min, max: stats.max, samples };
        }).sort((a, b) => b.samples.length - a.samples.length || newestRunFirst(a.run, b.run)),
    ]));
}

function performanceComputerCount(t, count) {
    return t(count === 1 ? '1 computer' : '{count} computers', { count: number(count) });
}

function performanceRange(t, metric, min, max) {
    return t('Min {min} · Max {max}', { min: metric.format(min), max: metric.format(max) });
}

function showPerformanceAverage(ctx, metric, { run, value, min, max, samples }) {
    const { element, t, action, computer, stamp, showDialog, openDetails } = ctx;
    const content = element('div');
    const unit = metric.unit === '%' ? '%' : ' ' + metric.unit;
    content.append(element('p', t('Average across {computers} · {value}', {
        computers: performanceComputerCount(t, samples.length), value: metric.format(value) + unit,
    }), 'hint'));
    if (metric.id === 'fps') {
        content.append(element('p', fpsScopeLabel(run, t), 'hint'), element('p', performanceRange(t, metric, min, max), 'hint'));
    }
    const scroll = element('div', null, 'summary-resources-scroll');
    const table = element('table');
    table.setAttribute('aria-label', t('View contributing measurements'));
    const header = table.createTHead().insertRow();
    for (const caption of [t('Computer'), metric.unit, t('Recorded')]) {
        const cell = element('th', caption);
        cell.scope = 'col';
        header.append(cell);
    }
    const body = table.createTBody();
    const sorted = [...samples].sort((a, b) => computer(a.run).localeCompare(computer(b.run), locale(), { numeric: true }));
    for (const { run: sample, value: reading } of sorted) {
        const row = body.insertRow();
        row.insertCell().append(action(computer(sample), () => openDetails('api/runs/' + encodeURIComponent(sample.id)), 'link-button'));
        row.insertCell().textContent = metric.format(reading);
        row.insertCell().textContent = stamp(sample.recordedUtc);
    }
    scroll.append(table);
    content.append(scroll);
    showDialog(t(metric.average) + ' · ' + targetVersion(ctx, run), content);
}

function hasMixedFrameEvents(readings) {
    return new Set(readings.filter(({ value }) => value !== null).map(({ run }) => exactFpsSeries(run))).size > 1;
}

function performancePlot(ctx, readings, metric, step, headingId, dates) {
    const { element, t, action, openDetails, stamp } = ctx;
    const plot = element('div', null, 'summary-performance-plot');
    const scroll = element('div', null, 'summary-performance-scroll');
    const isFps = metric.id === 'fps';
    const mixedSources = isFps && hasMixedFrameEvents(readings);
    if (mixedSources) {
        plot.classList.add('has-mixed-events');
        plot.append(element('p', t('These FPS readings use different frame events.'), 'hint'));
    }
    if (!mixedSources && readings.length > 4) {
        scroll.tabIndex = 0;
        scroll.setAttribute('role', 'region');
        scroll.setAttribute('aria-labelledby', headingId);
    }
    if (!mixedSources) {
        const axis = element('div', null, 'summary-performance-axis');
        axis.setAttribute('aria-hidden', 'true');
        for (let index = 4; index >= 0; index--) {
            axis.append(element('span', isFps ? fpsText(step * index) : number(step * index)));
        }
        plot.append(axis);
    }
    const list = element('ul', null, 'summary-performance-list');
    list.setAttribute('role', 'list');
    const maximum = step * 4;
    for (const item of readings) {
        const { run, value, samples, reference } = item;
        const lowerBound = isFps && isObservedFps(run);
        const label = value === null ? t('Unavailable') : lowerBound ? runFpsText(run) : metric.format(value);
        const row = element('li', null, 'summary-performance-row');
        row.dataset.target = run.target;
        const actionLabel = samples ? 'View contributing measurements' : 'View run';
        const button = action('', () => samples ? showPerformanceAverage(ctx, metric, item) :
            openDetails('api/runs/' + encodeURIComponent(run.id)), 'summary-performance-run');
        const metricLabel = element('span', value === null ? '—' : label, 'summary-performance-value');
        if (value === null) metricLabel.title = label;
        if (value !== null) metricLabel.append(element('small', (metric.unit === '%' ? '' : ' ') + metric.unit));
        const column = element('span', null, 'summary-performance-column');
        column.append(metricLabel);
        const count = samples ? performanceComputerCount(t, samples.length) : !dates && value !== null ? t('Individual reading') : '';
        const range = samples && isFps ? performanceRange(t, metric, item.min, item.max) : '';
        const source = isFps && value !== null ? fpsScopeLabel(run, t) : '';
        const referenceLabel = reference == null ? '' : t('All computers · {value} FPS', { value: fpsText(reference) });
        button.setAttribute('aria-label', [
            t(actionLabel), targetVersion(ctx, run), dates && stamp(run.recordedUtc), value === null ? label : metricLabel.textContent, source, count, range, referenceLabel,
        ].filter(Boolean).join(' · '));
        if (!mixedSources && value !== null) {
            const fill = element('progress', null, 'summary-performance-bar');
            if (lowerBound) fill.classList.add('is-lower-bound');
            fill.max = maximum;
            fill.value = value;
            fill.setAttribute('aria-hidden', 'true');
            column.append(fill);
        }
        if (!mixedSources && reference != null) {
            const marker = element('span', null, 'summary-history-reference');
            marker.style.setProperty('--reference-position', reference / maximum);
            marker.setAttribute('aria-hidden', 'true');
            marker.title = referenceLabel;
            column.append(marker);
        }
        button.append(column);
        if (dates) {
            const date = new Date(run.recordedUtc);
            const time = element('time', dates.day.format(date));
            time.dateTime = run.recordedUtc;
            const caption = element('span', null, 'summary-history-date');
            caption.append(time, element('small', dates.time.format(date)));
            caption.title = stamp(run.recordedUtc);
            button.append(caption);
        } else {
            const name = element('span', ctx.targetName(run), 'summary-performance-app');
            if (run.targetVersion) name.append(element('small', 'v' + run.targetVersion));
            button.append(name);
        }
        if (source || count || range || (mixedSources && referenceLabel)) {
            const meta = element('small', null, 'summary-performance-meta');
            if (source) meta.append(element('span', source, 'summary-performance-source'));
            if (count) meta.append(element('span', count, 'summary-performance-count'));
            if (range) meta.append(element('span', range, 'summary-performance-range'));
            if (mixedSources && referenceLabel) meta.append(element('span', referenceLabel));
            button.append(meta);
        }
        row.append(button);
        list.append(row);
    }
    scroll.append(list);
    plot.append(scroll);
    return plot;
}

function performanceCharts(ctx, matches, fleetRuns, scenario, comparison) {
    const readingsFor = (list, metric) => comparison ? medianRuns(list, metric) : list;
    const historyFor = metric => latestMeasurements(ctx, readingsFor(matches, metric)).histories;
    const fpsHistories = historyFor(performanceMetrics[0]);
    const { element, t, action, glyph, scenarioMeasurements } = ctx;
    const section = element('section', null, 'summary-performance');
    section.id = 'summary-performance';
    const heading = element('h2', t('Application performance'));
    heading.id = 'summary-performance-heading';
    heading.prepend(glyph('pulse'));
    section.setAttribute('aria-labelledby', heading.id);
    const head = element('header', null, 'summary-performance-head');
    const intro = element('div', null, 'summary-performance-intro');
    const description = fpsHistories.length ? 'Select a value to inspect its measurements.'
        : comparison ? 'No complete sets of 3 compatible repeats.' : 'No runs with measurements match these filters.';
    intro.append(heading, element('p', t(description), 'hint'));
    const browse = action(t('All scenario runs'), () => scenarioMeasurements(scenario), 'summary-browse-runs');
    browse.append(glyph('openRun'));
    head.append(intro, browse);
    section.append(head);
    if (!fpsHistories.length) return section;

    const history = Boolean(selected.computer);
    const dates = history && {
        day: new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }),
        time: new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    };
    const charts = element('div', null, 'summary-performance-grid');
    if (history) charts.classList.add('is-history');
    if (fpsHistories.length > 4) charts.classList.add('is-dense');
    for (const metric of performanceMetrics) {
        const histories = !comparison || metric.id === 'fps' ? fpsHistories : historyFor(metric);
        const card = element('section', null, 'card summary-performance-chart');
        card.dataset.metric = metric.id;
        const heading = element('h3', t(history ? metric.history : metric.average));
        heading.id = 'summary-performance-' + metric.id;
        card.setAttribute('aria-labelledby', heading.id);
        const header = element('header', null, 'summary-performance-chart-head');
        header.append(heading, element('span', metric.unit, 'summary-performance-unit'));
        const description = comparison
            ? (history ? 'Latest complete sets · median of 3 repeats' : 'Latest complete set per computer · median of 3 repeats')
            : (history ? 'Most recent 4 runs per application version' : 'One latest compatible reading per computer');
        card.append(header, element('p', t(description), 'summary-performance-description'));

        if (!histories.length) {
            card.append(element('p', t('No complete sets of 3 compatible repeats.'), 'hint'));
            charts.append(card);
            continue;
        }
        const isFps = metric.id === 'fps';
        const averages = !history || isFps ? averagesByComputer(readingsFor(fleetRuns, metric), metric) : new Map();
        if (history) {
            const groups = histories.map(runs => {
                const average = averages.get(targetKey(runs[0]))?.[0];
                return [...runs].reverse().map(run => ({
                    run, value: metric.read(run),
                    reference: average && exactFpsSeries(run) === average.cohort ? average.value : undefined,
                }));
            });
            const peak = groups.flat().reduce((highest, { value, reference }) => Math.max(highest, value ?? 0, reference ?? 0), 0);
            const step = metric.step(peak);
            if (groups.some(runs => !hasMixedFrameEvents(runs) && runs.some(item => item.reference != null))) {
                card.append(element('p', t('All computers average'), 'summary-history-legend'));
            }
            const list = element('ul', null, 'summary-history-groups');
            list.setAttribute('role', 'list');
            for (const [index, readings] of groups.entries()) {
                const { run } = readings.at(-1);
                const item = element('li', null, 'summary-history-app');
                item.dataset.target = run.target;
                const title = element('h4', ctx.targetName(run), 'summary-history-heading');
                title.id = heading.id + '-' + index;
                if (run.targetVersion) title.append(element('small', 'v' + run.targetVersion));
                item.append(title);
                const reference = readings.findLast(reading => reading.reference != null)?.reference;
                if (reference != null) {
                    item.append(element('p', t('All computers · {value} FPS', { value: fpsText(reference) }), 'summary-history-baseline'));
                }
                item.append(performancePlot(ctx, readings, metric, step, title.id, dates));
                list.append(item);
            }
            card.append(list);
        } else {
            const readings = histories.map(([run]) => averages.get(targetKey(run))?.[0] ?? { run, value: metric.read(run) });
            const peak = readings.reduce((highest, { value }) => Math.max(highest, value ?? 0), 0);
            card.append(performancePlot(ctx, readings, metric, metric.step(peak), heading.id));
        }
        charts.append(card);
    }
    section.append(charts);
    return section;
}

function recentMeasurements(ctx, rows) {
    const { element, t, computer, stamp, action, openDetails, fpsUnknown, resourceAssessmentText, specificApplication } = ctx;
    const card = element('section', null, 'summary-recent summary-resources card');
    const heading = element('h2', t(specificApplication ? 'Recent measurements' : 'Latest measurements by application'));
    heading.id = 'summary-resources-heading';
    card.setAttribute('aria-labelledby', heading.id);
    card.append(heading);
    if (!rows.length) {
        card.append(element('p', t('No runs with measurements match these filters.'), 'hint'));
        return card;
    }
    card.append(element('p', t('CPU is the target process tree’s share of total processor capacity. RAM is its private memory.'), 'hint'));
    const scroll = element('div', null, 'summary-resources-scroll');
    const table = element('table');
    table.setAttribute('aria-labelledby', heading.id);
    const headers = table.createTHead().insertRow();
    for (const caption of ['Application version', 'Computer', 'Recorded', 'Run status', 'FPS', 'Average CPU (%)', 'Average RAM (MiB)']) {
        const header = element('th', t(caption));
        header.scope = 'col';
        headers.append(header);
    }
    const body = table.createTBody();
    for (const run of rows) {
        const row = body.insertRow();
        const name = action(targetVersion(ctx, run), () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'link-button');
        if (specificApplication) name.setAttribute('aria-label', t('Details for {run}', {
            run: [targetVersion(ctx, run), computer(run), stamp(run.recordedUtc)].join(' · '),
        }));
        row.insertCell().append(name);
        for (const value of [computer(run), stamp(run.recordedUtc)]) {
            row.insertCell().textContent = value;
        }
        const status = row.insertCell();
        status.textContent = t(run.comparisonBlocker ? 'Excluded from comparisons' : run.status === 'complete' ? 'Complete' : 'Partial');
        if (run.comparisonBlocker) status.title = t(pairingEvidenceNote(run));
        const frameCell = row.insertCell();
        frameCell.classList.add('numeric');
        if (measured(run)) {
            frameCell.append(runFpsText(run));
        } else {
            frameCell.append(fpsUnknown(run));
        }
        const assessment = resourceAssessmentText(run);
        if (assessment) frameCell.append(element('small', assessment, 'resource-assessment'));
        for (const value of [run.cpuPercent, run.ramMiB]) {
            const cell = row.insertCell();
            cell.classList.add('numeric');
            cell.textContent = resourceReading(value) === null ? t('Unavailable') : number(value, 2);
        }
    }
    scroll.append(table);
    card.append(scroll);
    return card;
}

function deviceComparison(ctx, periodRuns, chosenRuns, comparison) {
    const { element, t, action, computer, stamp, openDetails, fpsReasonText } = ctx;
    const card = element('section', null, 'summary-resources summary-device-comparison card');
    const heading = element('h2', t('Comparison by computer'));
    heading.id = 'summary-device-comparison-heading';
    card.setAttribute('aria-labelledby', heading.id);
    card.append(heading);

    const batches = new Map();
    const unpaired = new Map();
    const suiteApplications = new Map();
    const peers = comparisonPeers(chosenRuns);
    for (const run of chosenRuns) {
        if (run.benchmarkRetry) continue;
        const suite = run.deviceComparisonEvidence?.suite;
        if (suite) {
            if (!suiteApplications.has(suite)) suiteApplications.set(suite, new Set());
            suiteApplications.get(suite).add(run.target);
        }
        const size = renderSize(run)?.key;
        if (size && size !== selected.renderSize) continue;
        const key = pairedEnvironment(run, run.deviceComparisonKey);
        if (!key) {
            const note = pairingEvidenceNote(run);
            unpaired.set(note, (unpaired.get(note) ?? 0) + 1);
            continue;
        }
        if (!batches.has(key)) batches.set(key, []);
        batches.get(key).push(run);
    }
    const multipleApplications = batch => batch.some(run => run.target !== batch[0].target);
    const paired = [...batches.values()].some(multipleApplications);
    if (!paired) {
        card.append(element('p', t(batches.size ? 'No test batch contains two compatible applications.' :
            'No matched test batches for these filters.'), 'hint'));
        if (!unpaired.size && ![...suiteApplications.values()].some(applications => applications.size > 1)) {
            card.append(element('p', t('Run the applications together and upload the complete benchmark ZIP.'), 'hint'));
        }
    }
    if (unpaired.size) {
        const count = [...unpaired.values()].reduce((total, value) => total + value, 0);
        card.append(element('p', t(count === 1 ? '1 run lacks comparable batch information.' :
            '{count} runs lack comparable batch information.', { count: number(count) }), 'hint'));
        const notes = element('ul', null, 'summary-pairing-notes');
        for (const [note, occurrences] of unpaired) {
            const label = occurrences > 1 ? number(occurrences) + ' · ' + t(note) : t(note);
            notes.append(element('li', label, 'hint'));
        }
        card.append(notes);
    }
    if (!batches.size) return card;

    card.append(element('p', t('Each row uses one test batch with matching workload and settings on the same computer. CPU and RAM values come from the linked runs.'), 'hint'));
    const suiteTokens = new Set([...batches.values()].map(([run]) => run.deviceComparisonEvidence?.suite).filter(Boolean));
    const available = periodRuns.filter(run => {
        const size = renderSize(run)?.key;
        return !size || size === selected.renderSize || suiteTokens.has(run.deviceComparisonEvidence?.suite);
    });
    const applications = valuesByName(new Map(available.map(run => [targetKey(run), targetVersion(ctx, run)])));
    const scroll = element('div', null, 'summary-resources-scroll');
    const table = element('table');
    table.setAttribute('aria-labelledby', heading.id);
    const header = table.createTHead().insertRow();
    for (const title of [t('Computer'), t('Test batch'), ...applications.map(([, name]) => name)]) {
        const column = element('th', title);
        column.scope = 'col';
        header.append(column);
    }
    const body = table.createTBody();
    const rows = [...batches.values()].map(batch => batch.sort(newestRunFirst));
    rows.sort(([left], [right]) => computer(left).localeCompare(computer(right), locale(), { numeric: true }) || newestRunFirst(left, right));
    for (const batch of rows) {
        const [latest] = batch;
        const runGroups = new Map();
        for (const run of batch) {
            const key = targetKey(run);
            if (!runGroups.has(key)) runGroups.set(key, []);
            runGroups.get(key).push(run);
        }
        const results = applications.map(([key]) => {
            const runs = runGroups.get(key);
            if (!runs) return null;
            const medians = comparison ? medianRuns(runs.filter(measured)) : [];
            const median = medians.length === 1 ? medians[0] : null;
            return { run: median ?? runs[0], median };
        });
        const ready = results.filter(result => result && (!comparison || result.median) && result.run.status === 'complete' &&
            measured(result.run) && !isObservedFps(result.run));
        const frameSources = new Set(ready.map(({ run }) => exactFpsSeries(run)));
        const fpsStatus = !multipleApplications(batch) ? 'One application in this test batch' :
            ready.length < 2 ? 'Fewer than two complete FPS results' :
            frameSources.size === 1 ? 'Comparable FPS' : 'Individual results';

        const row = body.insertRow();
        const machine = element('th', computer(latest));
        machine.scope = 'row';
        row.append(machine);
        const context = row.insertCell();
        context.append(stamp(latest.recordedUtc));
        const gpu = batch.map(observedGpu).find(Boolean);
        if (gpu) context.append(element('small', gpu, 'hint'));
        context.append(element('small', t(fpsStatus), 'hint'));
        if (frameSources.size > 1) context.append(element('small', t('These FPS readings use different frame events.'), 'hint'));
        for (const [index, result] of results.entries()) {
            const cell = row.insertCell();
            if (!result) {
                cell.append(element('span', t('No matching run'), 'hint'));
                for (const note of pairingNotes(latest, applications[index][0], peers)) {
                    cell.append(element('small', t(note), 'summary-pairing-detail hint'));
                }
                continue;
            }
            const { run, median } = result;
            const metric = measured(run) ? runFpsText(run) + ' ' + t('FPS') : t('View run');
            const details = action(metric, () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'link-button');
            details.dataset.runId = run.id;
            cell.append(details);
            const scope = measured(run) ? fpsScopeLabel(run, t) : fpsReasonText(run);
            if (scope) cell.append(element('small', scope, 'hint'));
            if (comparison) {
                const label = median ? 'Median of 3 complete FPS results' : 'Latest run from an incomplete repeat group';
                cell.append(element('small', t(label), 'hint'));
            }
            if (run.status !== 'complete') {
                const statuses = { partial: 'Partial', failed: 'Failed', cancelled: 'Cancelled' };
                cell.append(element('small', t(statuses[run.status] || 'Unavailable'), 'hint'));
            }
            const resources = [
                Number.isFinite(run.cpuPercent) && t('CPU {value}%', { value: number(run.cpuPercent, 2) }),
                Number.isFinite(run.ramMiB) && t('RAM {value} MiB', { value: number(run.ramMiB, 2) }),
            ].filter(Boolean);
            if (resources.length) cell.append(element('small', resources.join(' · '), 'hint'));
        }
    }
    scroll.append(table);
    card.append(scroll);
    return card;
}

function comparisonCharts(ctx, matches, comparison, redraw, colors) {
    const { element, t } = ctx;
    const series = new Map();
    for (const run of matches) {
        if (run.benchmarkRetry) continue;
        // A latest-run chart may show a bound for the same frame source as an older final count.
        const fpsKey = fpsSeries(isObservedFps(run) ? { ...run, effectiveFpsScope: 'target_application_report' } : run);
        const key = comparison ? tuple(fpsKey, applicationEnvironment(run) || repeatKey(run) || run.id) : fpsKey;
        if (!series.has(key)) series.set(key, []);
        series.get(key).push(run);
    }
    const scopes = [...series.values()].map(runs => {
        const readings = runs.filter(run => measured(run) && !isObservedFps(run));
        const ranked = comparison ? medianRuns(readings) : readings;
        return { runs, ranked };
    }).filter(({ runs, ranked }) => ranked.length || (gpuMode === 'latest' && runs.some(run => observedGpu(run) && hasFpsRecord(run))));
    scopes.sort((a, b) => b.ranked.length - a.ranked.length);
    const empty = 'No comparable FPS measurements match these filters.';
    const caption = comparison ? 'Highest median FPS per application version' : 'Highest recorded FPS per application version';
    const gpuCaption = gpuMode === 'latest' ? 'Most recent run per application version and GPU' :
        comparison ? 'Highest median FPS per application version and GPU' : 'Highest recorded FPS per application version and GPU';
    return (scopes.length ? scopes : [{ runs: [], ranked: [] }]).map(({ runs, ranked }, index) => {
        const applications = representativeRuns(ranked, targetKey);
        const rank = new Map(applications.map(({ run }, position) => [targetKey(run), position]));
        const applicationOrder = (a, b) => (rank.get(targetKey(a.run)) ?? Infinity) - (rank.get(targetKey(b.run)) ?? Infinity)
            || targetKey(a.run).localeCompare(targetKey(b.run));
        const gpuRuns = gpuMode === 'latest' ? runs.filter(run => measured(run) || run.effectiveFps == null) : ranked;
        const graphics = gpuGroups(gpuRuns, applicationOrder);
        const legend = new Map(graphics.map(group => group.bars.map(item => [targetKey(item.run), item])).flat());
        const step = tickStep(applications[0]?.run.effectiveFps ?? 0);
        const suffix = index ? '-' + index : '';
        const row = element('div', null, 'summary-compare');
        if (runs.length) {
            const run = runs[0];
            const labels = scopes.length > 1 ? [t('Measurement group {count}', { count: number(index + 1) })] : [];
            labels.push(fpsScopeLabel(run, t));
            if (comparison) labels.push(ctx.sprintName(run), ctx.computer(run));
            row.append(element('h2', labels.join(' · '), 'summary-scope'));
        }
        row.append(
            chart(ctx, {
                id: 'summary-targets' + suffix, title: ctx.specificApplication ? 'FPS by version' : 'FPS by application', subtitle: caption,
                groups: applications.map(item => ({ name: targetVersion(ctx, item.run), bars: [item] })), colors, step, empty,
            }),
            chart(ctx, {
                id: 'summary-gpus' + suffix, title: 'FPS by GPU', control: index === 0 ? gpuModeControl(ctx, redraw, comparison) : null,
                subtitle: gpuCaption, groups: graphics, colors, step: gpuMode === 'latest' ? tickStep(graphics[0]?.highest ?? 0) : step,
                empty: ranked.length ? 'No observed GPU is available for these runs.' : empty,
                legendItems: [...legend.values()].sort(applicationOrder),
            }),
        );
        return row;
    });
}

async function showSummary(ctx, focusId = '', routeChange = 'restore') {
    const { container, element, glyph, t, scenarioName, computer, sprintName, specificApplication, summaryIndex } = ctx;
    let runs = ctx.runs;
    const page = element('div', null, 'summary-page');
    const activity = matches => runActivity(ctx, matches, activityDays, value => {
        activityDays = value;
        saveSummaryRoute(ctx);
    });
    if (!runs.length && !summaryIndex) {
        const empty = element('section', null, 'card summary-no-runs');
        const actions = element('div', null, 'actions');
        if (ctx.canUpload) actions.append(ctx.link(t('Upload results'), '#upload', 'btn accent'));
        actions.append(ctx.link(t('Browse scenarios'), '#scenarios', 'btn quiet'));
        empty.append(glyph('summary'), element('h2', t(specificApplication
            ? 'No published measurements for this application yet.' : 'No published runs yet.')),
            element('p', t('Send a run from Benchmark Studio. Once published, its FPS, CPU and RAM measurements appear here.'), 'hint'), actions);
        if (specificApplication && ctx.scenarios.length) {
            const scenarios = element('ul', null, 'summary-empty-scenarios');
            scenarios.setAttribute('role', 'list');
            scenarios.setAttribute('aria-label', t('Scenarios'));
            for (const scenario of ctx.scenarios) {
                const caption = t('{scenario} · v{version}', {
                    scenario: scenarioName({ scenario: scenario.id, scenarioVersion: scenario.version }), version: scenario.version,
                });
                const item = element('li');
                item.append(ctx.action(caption, () => ctx.openScenario(scenario), 'link-button'));
                scenarios.append(item);
            }
            empty.append(scenarios);
        }
        page.append(empty, activity(runs));
        container.replaceChildren(page);
        return;
    }
    const redraw = (id, change = 'update') => {
        detailedChartsOpen = page.querySelector('.summary-detailed-fps').open;
        const environment = page.querySelector('.summary-environment-details');
        if (environment) environmentDetailsOpen = environment.open;
        showSummary(ctx, id, change);
    };
    const catalog = summaryIndex ?? runs;
    const scenarioSources = specificApplication
        ? [...ctx.scenarios.map(item => ({ scenario: item.id, scenarioVersion: item.version })), ...catalog] : catalog;
    const scenarioOptions = valuesByName(new Map(scenarioSources.map(run => [scenarioKey(run), t('{scenario} · v{version}', {
        scenario: scenarioName(run), version: run.scenarioVersion,
    })])));
    const scenarioCounts = new Map();
    for (const run of catalog) {
        const count = summaryIndex ? run.eligible : Number(!run.comparisonBlocker && finished(run) && Boolean(renderSize(run)));
        if (!count) continue;
        const key = scenarioKey(run);
        scenarioCounts.set(key, (scenarioCounts.get(key) ?? 0) + count);
    }
    const defaultScenario = [...scenarioCounts].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (summaryLink) {
        const scenario = summaryLink.get('scenario');
        const version = summaryLink.get('scenarioVersion');
        const exact = tuple(scenario, version);
        const linked = new Set(scenarioSources.filter(run => run.scenario === scenario).map(scenarioKey));
        if ((version && !linked.has(exact)) || !linked.size) {
            const notice = element('section', null, 'card stack');
            notice.setAttribute('role', 'alert');
            notice.append(element('p', t('Scenario {id} {version} is unavailable here. Choose an available version.',
                { id: scenario, version: version ? 'v' + version : '' })));
            const choices = element('div', null, 'actions');
            for (const [key, caption] of scenarioOptions) {
                if (linked.size && !linked.has(key)) continue;
                choices.append(ctx.action(caption, () => {
                    restoreSummaryRoute(null, true);
                    selected.scenario = key;
                    showSummary(ctx, 'summary-scenario', 'update');
                }, 'btn'));
            }
            notice.append(choices);
            container.replaceChildren(notice);
            return;
        }
        if (version) selected.scenario = exact;
        else if (linked.size) selected.scenario = [...linked].sort((a, b) => (scenarioCounts.get(b) ?? 0) - (scenarioCounts.get(a) ?? 0))[0];
        summaryLink = null;
    }
    const controls = element('div', null, 'summary-filters');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', t('Summary filters'));
    controls.append(filter(ctx, 'scenario', 'scenario', 'Scenario', scenarioOptions, redraw, defaultScenario));
    if (summaryIndex && selected.scenario !== ctx.loadedScenario) {
        const key = selected.scenario;
        container.replaceChildren(element('p', t('Loading measurements…'), 'placeholder'));
        try {
            runs = await ctx.loadSummaryRuns(...JSON.parse(key));
            if (!runs || selected.scenario !== key) return;
            ctx.loadedScenario = key;
            ctx.runs = runs;
        } catch (error) {
            if (ctx.isCurrent()) container.replaceChildren(element('p', error.message, 'error'),
                ctx.action(t('Retry'), () => showSummary(ctx, focusId, routeChange), 'btn'));
            return;
        }
    }
    const sameScenario = runs.filter(run => scenarioKey(run) === selected.scenario);
    const timingCounts = new Map();
    for (const run of sameScenario) {
        const key = profileKey(run);
        timingCounts.set(key, (timingCounts.get(key) || 0) + 1);
    }
    const times = [...timingCounts.keys()];
    const ref = ctx.scenarios?.find(item => tuple(item.id, item.version) === selected.scenario);
    const defaults = ref && timingKey({...ref, captureMs: ref.captureMs ?? Math.floor(ref.durationMs / 2)});
    if (times.length) {
        const options = times.map(key => [key, profileLabel(key, t)]);
        const comparisonProfiles = new Set(medianRuns(sameScenario.filter(run =>
            !run.comparisonBlocker && measured(run) && renderSize(run))).map(profileKey));
        const singleProfiles = times.filter(key => !key.startsWith('comparison:') && key !== 'unknown')
            .sort((a, b) => timingCounts.get(b) - timingCounts.get(a));
        const fallback = (comparisonProfiles.has('comparison:' + defaults) ? 'comparison:' + defaults : null)
            || comparisonProfiles.values().next().value
            || singleProfiles.find(key => key === 'standard:' + defaults)
            || (singleProfiles.includes(defaults) ? defaults : singleProfiles.find(key => !key.startsWith('quick:')))
            || singleProfiles[0];
        const timing = filter(ctx, 'timing', 'timing', 'Timing profile', options, redraw, fallback);
        timing.title = t('Warm-up / measurement / capture');
        timing.querySelector('select').disabled = times.length === 1;
        controls.classList.add('has-timing');
        controls.append(timing);
    } else {
        selected.timing = '';
    }
    const scenarioRuns = sameScenario.filter(run => profileKey(run) === selected.timing);
    const comparison = selected.timing.startsWith('comparison:');

    const computerOptions = valuesByName(new Map(scenarioRuns.map(run => [computerKey(run), computer(run)])));
    const periodOptions = valuesByName(new Map(scenarioRuns.map(run => [periodKey(run), sprintName(run)])));
    const computerFilter = filter(ctx, 'computer', 'computer', 'Computer', [['', t('All computers')], ...computerOptions], redraw);
    const periodFilter = filter(ctx, 'period', 'period', 'Benchmark period', [['', t('All periods')], ...periodOptions], redraw);
    const periodRuns = scenarioRuns.filter(run => !selected.period || periodKey(run) === selected.period);
    const chosenRuns = periodRuns.filter(run => !selected.computer || computerKey(run) === selected.computer);
    const sizes = new Map();
    for (const run of chosenRuns) {
        const size = renderSize(run);
        if (!size) continue;
        const entry = sizes.get(size.key);
        sizes.set(size.key, { ...size, count: (entry?.count ?? 0) + Number(finished(run)) });
    }
    const sizeOptions = [...sizes.values()].sort((a, b) => b.count - a.count || a.width - b.width || a.height - b.height)
        .map(({ key, width, height, kind }) => [key, t(kind === 'content' ? '{dimensions} · content' : '{dimensions} · window', {
            dimensions: width + ' × ' + height,
        })]);
    controls.append(filter(ctx, 'renderSize', 'render-size', 'Render size (px)', sizeOptions, redraw), computerFilter, periodFilter);
    controls.id = 'summary-filter-fields';
    const panel = element('section', null, 'summary-filter-panel card');
    const toolbar = element('div', null, 'summary-filter-toolbar');
    const collapsedFilters = element('dl', null, 'summary-filter-selection');
    collapsedFilters.setAttribute('aria-label', t('Summary filters'));
    for (const field of controls.children) {
        const [label, select] = field.children;
        const item = element('div');
        item.append(element('dt', label.textContent), element('dd', select.title));
        collapsedFilters.append(item);
    }
    const toggle = ctx.action('', () => {
        filtersOpen = !filtersOpen;
        controls.hidden = !filtersOpen;
        toggle.setAttribute('aria-expanded', String(filtersOpen));
        collapsedFilters.hidden = filtersOpen;
    }, 'summary-filter-toggle');
    toggle.append(glyph('filters'), element('span', t('Scenario filters')));
    toggle.setAttribute('aria-expanded', String(filtersOpen));
    toggle.setAttribute('aria-controls', controls.id);
    collapsedFilters.hidden = filtersOpen;
    controls.hidden = !filtersOpen;
    const reset = ctx.action(t('Reset filters'), () => {
        restoreSummaryRoute(null, true);
        redraw(reset.id, 'reset');
    }, 'summary-reset');
    reset.id = 'summary-reset';
    reset.prepend(glyph('reset'));
    toolbar.append(toggle, reset);
    panel.append(toolbar, controls, collapsedFilters);
    const sizedRuns = chosenRuns.filter(run => renderSize(run)?.key === selected.renderSize);
    const matches = selected.renderSize ? sizedRuns : chosenRuns;
    const fleetRuns = selected.computer ? periodRuns.filter(run => renderSize(run)?.key === selected.renderSize) : matches;
    const [id, version] = JSON.parse(selected.scenario);
    const context = [t('Charts use the selected scenario version, timing profile and render size. Select a column to open its run.')];
    if (comparison) context.push(t('Each median uses three complete runs with matching settings.'));
    const colors = colorMap(runs);
    const details = element('details', null, 'summary-details summary-detailed-fps card');
    details.open = detailedChartsOpen;
    details.addEventListener('toggle', () => { detailedChartsOpen = details.open; });
    const chartsToggle = element('summary');
    chartsToggle.append(glyph('summary'), element('span', t('Detailed FPS charts')));
    details.append(chartsToggle,
        element('p', context.join(' '), 'summary-context'),
        ...comparisonCharts(ctx, sizedRuns.filter(run => !run.comparisonBlocker), comparison, redraw, colors));
    const eligibleRuns = list => list.filter(run => !run.comparisonBlocker);
    const { recent } = latestMeasurements(ctx, matches);
    page.append(panel, performanceCharts(ctx, eligibleRuns(matches), eligibleRuns(fleetRuns), { id, version }, comparison), recentMeasurements(ctx, recent));
    if (!specificApplication) {
        const environment = element('details', null, 'summary-environment-details summary-details card');
        environment.open = environmentDetailsOpen;
        environment.addEventListener('toggle', () => { environmentDetailsOpen = environment.open; });
        const reveal = element('summary');
        reveal.append(glyph('filters'), element('span', t('Compare by test environment')));
        environment.append(reveal, applicationComparison(ctx, sizedRuns, comparison, colors, chosenRuns));
        page.append(environment, details, deviceComparison(ctx, periodRuns, chosenRuns, comparison));
    } else {
        fpsScope = '';
        comparisonMetric = 'FPS';
        page.append(details);
    }
    if (routeChange === 'restore' && ctx.showUnavailableFilters({
        scenario: [id, t('Scenario')],
        scenarioVersion: [new URLSearchParams(location.search).get('scenario') ? version : '', t('Scenario version')],
        timing: [selected.timing, t('Timing profile')],
        computer: [selected.computer, t('Computer')],
        period: [selected.period, t('Benchmark period')],
        renderSize: [selected.renderSize, t('Render size (px)')],
        fpsScope: [fpsScope, t('Computer and test environment')],
        metric: [comparisonMetric, t('Comparison metric')],
        gpuMode: [gpuMode, t('Value shown in GPU charts')],
        activityDays: [String(activityDays), t('Activity window')],
    })) return;
    if (ctx.showSummaryCaptures) {
        const gallery = ctx.summaryGallery(matches);
        if (gallery) page.append(gallery);
    }
    const missing = [];
    let includesUnknownSize = false;
    for (const run of chosenRuns) {
        if (ctx.fpsReading(run) !== null) continue;
        const size = renderSize(run);
        if (selected.renderSize && size && size.key !== selected.renderSize) continue;
        missing.push(run);
        if (!size && selected.renderSize) includesUnknownSize = true;
    }
    if (missing.length) page.append(fpsReasons(ctx, missing, includesUnknownSize));
    page.append(activity(matches));
    container.replaceChildren(page);
    saveSummaryRoute(ctx, routeChange);
    if (focusId) page.querySelector('#' + focusId)?.focus();
}

function fpsReasons({ element, t, fpsReasonText }, runs, includesUnknownSize) {
    const reasons = new Map();
    for (const run of runs) {
        const reason = fpsReasonText(run);
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    const card = element('section', null, 'card summary-reasons');
    const title = element('h2', t('Why FPS is unknown'));
    title.id = 'summary-fps-reasons-title';
    card.setAttribute('aria-labelledby', title.id);
    card.append(title);
    if (includesUnknownSize) card.append(element('p', t('Includes runs without a comparable render size.'), 'hint'));
    const list = element('dl');
    const ordered = [...reasons].sort(([left, leftCount], [right, rightCount]) =>
        rightCount - leftCount || left.localeCompare(right, locale()));
    for (const [reason, count] of ordered) {
        const item = element('div');
        item.append(element('dt', reason), element('dd', t(count === 1 ? '{count} run' : '{count} runs', { count: number(count) })));
        list.append(item);
    }
    card.append(list);
    return card;
}

export default {
    key: 'summary',
    label: 'Summary',
    title: 'Summary',
    messages,
    render: showSummary,
};
