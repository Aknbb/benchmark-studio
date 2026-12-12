import { getLanguage, locale, setLanguage, translate as t, translateContent } from './i18n.js';
import computersView from './computers.js';
import summaryView, { fpsReading, fpsSeries, fpsScopeLabel, fpsText, isObservedFps, newestRunFirst, runFpsText, restoreSummaryRoute, profileKey, profileLabel, renderSize, observedGpu, pairingEvidenceNote } from './summary.js';
import { comparableRepeats, measurementTimeline } from './timeline.js';

const $ = selector => document.querySelector(selector);
const base = new URL('./', import.meta.url);
const locationOf = path => {
    const url = new URL(path.replace(/^\//, ''), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error(t('Could not complete the request.'));
    return url.href;
};
const absent = '—';
const PAGE_SIZE = 25;
const CHART_PAGE_SIZE = 8;
const RELEASE_POLL_MS = 6000;
const UNASSIGNED = '~unassigned';
const UNKNOWN_COMPUTER = '~unreported';
const metricNames = { cpu: 'CPU', ram: 'RAM', gpu: 'GPU', capture: 'Screenshot' };
const resourceAssessments = {
    gpu_likely: ['Likely GPU 3D limit', 'The verified GPU stayed busy while CPU measurements showed headroom.'],
    cpu_likely: ['Likely CPU limit', 'The target’s CPU measurements stayed high while the verified GPU had headroom.'],
    both_busy: ['CPU and GPU both busy', 'Paired samples showed sustained CPU and GPU activity. The primary limit remains undetermined.'],
    near_refresh: ['Near display refresh rate', 'Measured FPS was close to the recorded display refresh rate.'],
    unresponsive: ['Target responsiveness issue', 'Repeated probe timeouts leave the cause of the stall undetermined.'],
    no_frames: ['Resource limit undetermined', 'A full-window positive frame rate is required for resource attribution.'],
    no_clear_limit: ['No clear resource limit', 'Paired evidence leaves the limiting resource undetermined.'],
    insufficient_data: ['Insufficient resource evidence', 'Too little paired CPU and GPU coverage to infer a limit.'],
};
const inventory = {
    key: 'measurements',
    label: 'Measurements',
    title: 'Benchmark measurements',
    render: showInventory,
};
const scenarioView = { key: 'scenarios', label: 'Scenarios', title: 'Scenario catalog', render: showScenarios };
const targetView = { key: 'targets', label: 'Target applications', title: 'Target applications', render: showTargets };
const downloadsView = { key: 'downloads', label: 'Downloads', title: 'Windows client downloads', global: true, render: showDownloads };
const publicViews = new Map([summaryView, inventory, computersView, targetView, scenarioView, downloadsView].map(page => [page.key, page]));
const views = new Map(publicViews);
const shapes = {
    summary: 'M3 20h18 M5 16V9h3v7z M10.5 16V4h3v12z M16 16v-5h3v5z',
    measurements: 'M4 5h16v14H4z M4 10h16 M4 14.5h16 M10 10v9',
    computers: 'M3 4.5h18v13H3z M12 17.5v3 M8 20.5h8',
    targets: 'M3 5h18v14H3z M3 9h18 M8 13l-2 2 2 2 M16 13l2 2-2 2',
    package: 'm3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10',
    download: 'M12 3v13 M7 11l5 5 5-5 M4 16v5h16v-5',
    user: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
    scenarios: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5',
    language: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M3 12h18 M12 3c5 4 5 14 0 18-5-4-5-14 0-18',
    close: 'M6 6l12 12 M18 6 6 18',
    filters: 'M3 6h8m4 0h6M3 12h2m4 0h12M3 18h10m4 0h4 M11 3v6 M7 9v6 M15 15v6',
    reset: 'M4 4v5h5 M4.5 9a8 8 0 1 1-.2 6',
    pulse: 'M2 13h5l3-8 4 14 3-7h5',
    openRun: 'M5 12h14m-6-6 6 6-6 6',
};
const statusNames = { complete: 'Complete', partial: 'Partial', failed: 'Failed', cancelled: 'Cancelled' };
const gpuStates = { verified: 'Verified', observed: 'Observed', unverified: 'Unverified', mismatch: 'Preference differs from observation' };
const preferences = { default: 'System default', integrated: 'Integrated', discrete: 'Discrete' };
const targetLabels = new Map([
    ['parcel-sorter', 'Parcel Sorter'], ['conveyor-monitor', 'Conveyor Monitor'],
    ['java', 'Java desktop'], ['web', 'Web'],
]);
const scenarioLabels = new Map([['icons', '10,000 moving icons'], ['panzoom', 'Automated pan and zoom']]);
const reasons = {
    cpu_normalization_denominator_unavailable: 'The elapsed time or logical processor count is unavailable.',
    target_3d_gpu_engine_not_observed: 'No 3D engine activity was attributed to the target process.',
    multiple_3d_gpu_adapters_observed: 'Target activity was observed on multiple GPUs.',
    observed_gpu_type_does_not_match_request: 'The observed GPU differs from the requested GPU type.',
    target_capture_timeout: 'The target did not return a screenshot within the capture window.',
    capture_time_not_reached: 'The run ended before the scheduled screenshot.',
    target_ready_timeout: 'The target did not become ready in time.',
    target_exited_early: 'The target closed before the measurement finished.',
    measurement_unavailable: 'The source did not report a measurement.',
    not_recorded: 'Not recorded in this archive.',
    target_draw_report_unavailable: 'The target did not report its completed draws.',
    target_draw_reporting_unsupported: 'This target does not report completed draws.',
    target_draw_measurement_incomplete: 'The run ended before the target completed its drawing measurement.',
    custom_frame_report_missing: 'The target did not submit a valid frame count for the measurement window.',
    custom_measurement_incomplete: 'The frame measurement window was incomplete.',
    presentmon_missing: 'PresentMon is missing from the client.',
    presentmon_etw_permission_denied: 'Windows denied access to the PresentMon trace.',
    presentmon_capture_ended_early: 'The PresentMon trace ended before the measurement finished.',
    presentmon_events_lost: 'Windows reported lost events in the PresentMon trace.',
    presentmon_capture_start_timeout: 'The PresentMon trace did not start in time.',
    presentmon_capture_failed: 'PresentMon could not capture the measurement.',
    presentmon_capture_timeout: 'PresentMon did not finish writing capture data in time.',
    presentmon_measurement_incomplete: 'The run ended before frame tracing was complete.',
    presentmon_target_window_unavailable: 'The target window was unavailable for frame tracing.',
    presentmon_presenting_process_unverified: 'The process presenting the target frames could not be verified.',
    presentmon_target_window_changed: 'The target window changed during frame tracing.',
    presentmon_no_frame_data: 'PresentMon recorded no frames for the target process.',
    presentmon_no_displayed_frames: 'PresentMon recorded no displayed frames for the target window.',
    presentmon_csv_too_large: 'The PresentMon capture exceeded the size limit.',
    presentmon_csv_invalid: 'The PresentMon capture contained invalid or incomplete data.',
    presentmon_swap_chain_unavailable: 'PresentMon could not identify the target swap chain.',
    presentmon_swap_chain_ambiguous: 'PresentMon found multiple displayed swap chains for the target.',
    hud_ocr_ambiguous: 'More than one FPS reading was found in the HUD region.',
    hud_ocr_capture_failed: 'The target HUD could not be captured.',
    hud_ocr_capture_too_large: 'The target HUD region is too large for Windows OCR.',
    hud_ocr_invalid_region: 'The HUD region is outside the target window or too small to read.',
    hud_ocr_language_unavailable: 'Windows has no OCR recognition language available.',
    hud_ocr_measurement_incomplete: 'The run ended before HUD sampling was complete.',
    hud_ocr_no_valid_samples: 'No readable FPS counter was found.',
    hud_ocr_not_recorded: 'This run does not contain a HUD OCR measurement.',
    hud_ocr_sample_timeout: 'HUD sampling timed out.',
    hud_ocr_target_unresponsive: 'The target window stopped responding during FPS measurement.',
    hud_ocr_frame_progress_unverified: 'Scene updates could not be verified. The scene may have frozen.',
    hud_ocr_target_window_ambiguous: 'The HUD could not be matched to a unique target window.',
    hud_ocr_target_window_changed: 'The target window changed during HUD sampling.',
    hud_ocr_target_window_minimized: 'The target window was minimized during HUD sampling.',
    hud_ocr_target_window_protected: 'The target window is protected from capture.',
    hud_ocr_target_window_unavailable: 'The target window was unavailable for HUD sampling.',
    hud_ocr_unavailable: 'Windows OCR is unavailable.',
    hud_ocr_unreadable: 'No readable FPS counter was found.',
    window_capture_intervals_unavailable: 'Too few visible updates to calculate P95.',
    window_capture_unsupported: 'Windows Graphics Capture is unavailable.',
    window_capture_access_denied: 'Windows denied access to the target capture.',
    window_capture_protected: 'The target window is protected from capture.',
    window_capture_geometry_changed: 'The target window dimensions changed during measurement.',
    window_capture_window_unavailable: 'The target window became unavailable for capture.',
    window_capture_target_window_unavailable: 'The target window was unavailable for capture.',
    window_capture_target_window_changed: 'The target window changed during measurement.',
    window_capture_window_closed: 'The target window closed during capture.',
    window_capture_baseline_unavailable: 'No initial window image was available for comparison.',
    window_capture_window_incomplete: 'Window capture did not cover the measurement period.',
    window_capture_measurement_incomplete: 'Window capture did not cover the measurement period.',
    window_capture_not_started: 'Window capture did not start.',
    window_capture_collector_unavailable: 'The window capture collector could not be loaded.',
    memory_modules_not_reported: 'Windows reported no memory modules.',
    memory_module_inventory_unavailable: 'Windows could not report the memory inventory.',
    memory_module_data_incomplete: 'Some module information is unavailable.',
};
const dateOptions = {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
};
const fmt = (value, digits = 1) => Number.isFinite(value)
    ? value.toLocaleString(locale(), { maximumFractionDigits: digits }) : absent;
const measured = (value, unit, digits = 1) => Number.isFinite(value) ? fmt(value, digits) + ' ' + unit : absent;
function bundleSize(bytes) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) {
        bytes /= 1024;
        unit += 1;
    }
    return measured(bytes, units[unit], unit < 2 ? 0 : 1);
}
const cpuPercent = value => (value / 100).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 2 });
const cpuCapacity = '100% represents the combined capacity of all logical processors.';

function ramChartScale(values) {
    const peakMiB = values.reduce((maximum, value) => Math.max(maximum, value), 0);
    const bytesPerMiB = 1048576;
    const bytesPerGb = 1000000000;
    const useGb = peakMiB * bytesPerMiB >= bytesPerGb;
    const unit = useGb ? 'GB' : 'MB';
    const toUnit = value => value * bytesPerMiB / (useGb ? bytesPerGb : 1000000);
    const quarter = (toUnit(peakMiB) || 1) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(quarter));
    const step = [1, 1.25, 2, 2.5, 5, 10].map(multiplier => multiplier * magnitude)
        .find(candidate => candidate >= quarter) ?? quarter;
    const digits = Math.max(useGb ? 3 : 1, 2 - Math.floor(Math.log10(step)));
    const format = value => {
        if (!Number.isFinite(value)) return absent;
        const scientific = value >= 100000 || (value > 0 && value < 0.001);
        const precision = value > 0 && value < 10 ** -digits ? Math.ceil(-Math.log10(value)) + 1 : digits;
        return value.toLocaleString(locale(), {
            notation: scientific ? 'scientific' : 'standard',
            maximumFractionDigits: scientific ? 2 : precision,
        }) + ' ' + unit;
    };
    return { unit, toUnit, step, format };
}

const stamp = value => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(locale(), dateOptions).format(new Date(value)) : absent;
const periodDates = ({ startDate, endDate }) => new Intl.DateTimeFormat(locale(), {
    dateStyle: 'medium', timeZone: 'UTC',
}).formatRange(new Date(startDate + 'T00:00:00Z'), new Date(endDate + 'T00:00:00Z')) + ' UTC';
const dimensions = value => value ? value.width + ' × ' + value.height : absent;
const targetKey = (id, version) => id + '/' + version;
const targetName = run => {
    const name = targets?.get(targetKey(run.target, run.targetVersion))?.name;
    return name && name !== run.target ? name : fallbackTarget(run.target);
};
function fallbackTarget(id) {
    if (targetLabels.has(id)) return t(targetLabels.get(id));
    return /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(id)
        ? id.replace(/[-_]/g, ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase()) : id;
}
const targetVersionName = run => run.targetVersion
    ? targetName(run) + ' · ' + t('Version {version}', { version: run.targetVersion }) : targetName(run);
const scenarioName = run => {
    const reference = scenarios.find(scenario => scenario.id === run.scenario && scenario.version === run.scenarioVersion);
    if (reference) return localizedScenario(reference).name;
    return scenarioLabels.has(run.scenario) ? t(scenarioLabels.get(run.scenario)) : run.scenario;
};
const computer = run => run.computerName || t('Unreported computer');
const sprintKey = run => run.sprintId || UNASSIGNED;
const sprintName = run => run.sprintName || t('Standalone');
const seconds = milliseconds => Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
const gib = (value, unitsPerGiB) => Number.isFinite(value) ? value / unitsPerGiB : null;
const reasonText = reason => reasons[reason] ? t(reasons[reason]) : t('Measurement unavailable ({code})', { code: reason });
const hudSampleCount = hud => t('{count} of {attempts} OCR samples read', {
    count: fmt(hud.count, 0), attempts: fmt(hud.attempts, 0),
});
const measuredFps = value => Number.isFinite(value) ? fpsText(value) + ' ' + t('FPS') : absent;
function fpsReasonText(run) {
    const code = run.effectiveFpsReason || (run.effectiveFpsMethod === 'ocr' ? 'hud_ocr_not_recorded' : 'not_recorded');
    return t(Object.hasOwn(reasons, code) ? reasons[code] : reasons.measurement_unavailable);
}

function fpsRowReasonText(run) {
    if (run.effectiveFpsReason === 'custom_frame_report_missing' && run.targetLiveness?.status === 'unresponsive') {
        return `${t('Frame report missing')} · ${t('Target response failures during measurement')}`;
    }
    return fpsReasonText(run);
}

function fpsScopeHint(run) {
    const scope = isObservedFps(run) ? t(run.effectiveFpsCount === 1 ? '1 observed frame / {window}' : '{count} observed frames / {window}', {
        count: fmt(run.effectiveFpsCount, 0), window: measured(seconds(run.effectiveFpsWindowMs), 's', 3),
    }) : fpsScopeLabel(run, t);
    return run.targetLiveness?.status === 'unresponsive' ? `${scope} · ${t('Response failures sampled')}` : scope;
}

function resourceAssessmentText(run) {
    const assessment = run.resourceAssessment;
    return ['gpu_likely', 'cpu_likely', 'both_busy', 'near_refresh'].includes(assessment)
        ? t(resourceAssessments[assessment][0]) : '';
}

const signedOut = { user: null, csrf: null, modules: [] };
let session = signedOut;
let runs = [];
let summaryIndex = null;
let runsRequest = 0;
let activePeriod = null;
let scenarios = [];
let catalogRequest = 0;
let targets = null;
let targetsRequest = 0;
const sharedArea = 'shared';
const areaSelect = $('#benchmark-area');
const areaControl = $('.benchmark-area');
const areaSegments = $('.benchmark-area-segments');
const sharedTargetMeasurements = $('#shared-target-measurements');
let benchmarkAreas = new Map([[sharedArea, null]]);
let benchmarkArea = sharedArea;
let contextsRequest = 0;
let loadedArea = null;
let pendingArea = null;
let routeHref = location.href;
let currentBundle = null;
let releaseCatalog;
let bundleCatalogRequest = null;
let periodPackagesRequest = null;
let renderedCatalogPeriod = '';
let refreshScenarioDownloads = null;
let releaseRequest = null;
let releaseListener = null;
let chartPage = 0;
let chartMetric = null;
let chartSort = 'newest';
let comparison = '';
let view = summaryView.key;
let generation = 0;
let ready = false;
let currentPage = 0;
const filters = { computer: '', target: '', targetVersion: '', scenario: '', version: '', sprint: '', date: '', screen: '',
    profile: '', method: '', gpu: '', status: '', render: '' };
const measurementParameters = { computer: 'computerName', version: 'scenarioVersion' };
let measurementFocus = '';
const chartObserver = new ResizeObserver(entries => {
    for (const { target } of entries) target.drawChart();
});
let observedChart = null;

function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content != null) node.textContent = content;
    if (className) node.className = className;
    return node;
}

function glyph(name, shape = shapes[name]) {
    const icon = element('i');
    icon.dataset.icon = name;
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + shape + '"></path></svg>';
    return icon;
}

document.querySelectorAll('i[data-icon]').forEach(placeholder => {
    const icon = glyph(placeholder.dataset.icon);
    icon.className = placeholder.className;
    placeholder.replaceWith(icon);
});

function action(label, handler, className = 'btn quiet') {
    const button = element('button', label, className);
    button.type = 'button';
    button.addEventListener('click', handler);
    return button;
}

function link(label, path, className = 'btn quiet') {
    const anchor = element('a', label, className);
    if (path.startsWith('#')) {
        anchor.href = pageUrl(path.slice(1));
        anchor.dataset.dashboardRoute = '';
    } else anchor.href = locationOf(path);
    return anchor;
}

function cell(row, value, className) {
    const node = row.insertCell();
    if (value instanceof Node) node.append(value);
    else node.textContent = value;
    if (className) node.className = className;
    return node;
}

function stacked(top, bottom) {
    const node = element('span', null, 'cell-stack');
    node.append(element('span', top));
    if (bottom) node.append(element('small', bottom));
    return node;
}

function fpsUnknown(run) {
    const node = stacked(t('Unknown'), fpsRowReasonText(run));
    node.title = fpsScopeLabel(run, t);
    node.classList.add('fps-unavailable');
    return node;
}

function note(region, message, error = false) {
    region.textContent = message;
    region.classList.toggle('error', error);
    region.hidden = !message;
}

class RequestError extends Error {
    constructor(status, message, code, serverMessage) {
        super(message);
        this.status = status;
        this.code = code;
        this.serverMessage = serverMessage;
    }
}

function requestError(status, data, retryAfter) {
    const messages = {
        invalid_current_password: 'The current password is incorrect.',
        password_change_required: 'Change your password to continue.',
        invalid_credentials: 'Username or password is incorrect.',
        password_too_short: 'Use at least 12 characters.',
        password_too_long: 'Use no more than 128 characters.',
        password_unchanged: 'Choose a password different from your current one.',
    };
    const fallback = getLanguage() === 'en' && data?.error ? data.error : t('Request failed (HTTP {status}).', { status });
    const error = new RequestError(status, Object.hasOwn(messages, data?.code) ? t(messages[data.code]) : fallback, data?.code, data?.error);
    if (status === 429 && data?.code === 'upload_cooldown') {
        error.retryAfterSeconds = [data.retryAfterSeconds, Number(retryAfter)]
            .find(seconds => Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 31536000);
    }
    return error;
}

async function api(path, method = 'GET', body, raw = false) {
    const headers = {};
    if (method !== 'GET' && session.csrf) headers['X-CSRF-Token'] = session.csrf;
    if (body !== undefined) headers['Content-Type'] = typeof raw === 'string' ? raw : raw ? 'application/zip' : 'application/json';
    const response = await fetch(locationOf(path), {
        method, headers, body: body === undefined || raw ? body : JSON.stringify(body),
        credentials: 'same-origin', cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw requestError(response.status, data, response.headers.get('Retry-After'));
    return data;
}

function pageUrl(page, parameters = {}, area = benchmarkArea) {
    const url = new URL(base);
    if (area !== sharedArea) url.searchParams.set('context', area);
    for (const [name, value] of Object.entries(parameters)) if (value) url.searchParams.set(name, value);
    url.hash = page;
    return url;
}

function areaPath(path, area = benchmarkArea) {
    const url = new URL(locationOf(path));
    url.searchParams.set('context', area);
    return url.href;
}

function areaLabels(area = benchmarkArea) {
    const entry = benchmarkAreas.get(area);
    const localized = entry?.translations?.[getLanguage()];
    const name = localized?.name || entry?.name || (area === sharedArea ? sharedArea : area.slice('app:'.length));
    return { name, shortName: localized?.shortName || localized?.name || entry?.shortName || name };
}

const benchmarkLabel = applicationId => areaLabels(applicationId ? 'app:' + applicationId : sharedArea).name;
const isApplicationArea = area => area !== sharedArea && benchmarkAreas.get(area)?.kind !== 'group';

function updateAreaControl() {
    const hadFocus = areaSelect === document.activeElement || areaSegments.contains(document.activeElement);
    const options = document.createDocumentFragment();
    const segments = document.createDocumentFragment();
    const names = [...benchmarkAreas.keys()].map(id => {
        const { name, shortName } = areaLabels(id);
        return { id, full: name, short: shortName };
    });
    for (const { id, full, short } of names) {
        const caption = names.some(item => item.id !== id && item.short === short) ? full : short;
        const option = new Option(caption, id);
        option.title = full;
        options.append(option);

        const choice = element('label', null, 'benchmark-area-choice');
        choice.title = full;
        const input = element('input', null, 'sr');
        Object.assign(input, { type: 'radio', name: 'benchmark-area', value: id, disabled: areaSelect.disabled });
        if (full !== caption) input.setAttribute('aria-label', full);
        choice.append(input, element('span', caption));
        segments.append(choice);
    }
    areaControl.classList.toggle('many-areas', names.length > 5);
    areaSelect.replaceChildren(options);
    areaSegments.replaceChildren(segments);
    updateAreaSelection();
    if (hadFocus) {
        const current = areaSelect.getClientRects().length ? areaSelect : areaSegments.querySelector('input:checked');
        current?.focus();
    }
}

function updateAreaSelection() {
    const { name, shortName } = areaLabels();
    areaSelect.value = benchmarkArea;
    areaSelect.title = name;
    for (const radio of areaSegments.querySelectorAll('input')) radio.checked = radio.value === benchmarkArea;
    sharedTargetMeasurements.hidden = !isApplicationArea(benchmarkArea);
    if (!sharedTargetMeasurements.hidden) {
        sharedTargetMeasurements.textContent = t('{area} measurements for {application}', {
            area: areaLabels(sharedArea).shortName, application: shortName,
        });
        sharedTargetMeasurements.href = pageUrl(inventory.key, { target: benchmarkArea.slice('app:'.length) }, sharedArea);
    }
}

function setAreaControlDisabled(disabled) {
    areaSelect.disabled = disabled;
    for (const radio of areaSegments.querySelectorAll('input')) radio.disabled = disabled;
}

function replaceRoute(url) {
    history.replaceState(history.state, '', url);
    routeHref = location.href;
}

function pushSummaryRoute(url) {
    if (url.href === location.href) return;
    history.pushState(null, '', url);
    routeHref = location.href;
}

function applyBenchmarkArea() {
    const url = new URL(location.href);
    const requested = url.searchParams.get('context') || sharedArea;
    const nextArea = benchmarkAreas.has(requested) ? requested : sharedArea;
    if (nextArea === benchmarkArea) return false;
    benchmarkArea = nextArea;
    selectedRuns = null;
    loadedArea = null;
    pendingArea = null;
    runs = [];
    summaryIndex = null;
    activePeriod = null;
    scenarios = [];
    targets = null;
    updateAreaSelection();
    for (const field of Object.keys(filters)) filters[field] = '';
    currentPage = chartPage = 0;
    comparison = '';
    measurementFocus = '';
    return true;
}

async function loadBenchmarkAreas() {
    const request = ++contextsRequest;
    try {
        const { contexts } = await api('api/contexts');
        if (request !== contextsRequest || !Array.isArray(contexts)) return false;
        const areas = new Map([[sharedArea, null]]);
        for (const entry of contexts) {
            const { id, name } = entry || {};
            if ((id === sharedArea || typeof id === 'string' && id.startsWith('app:')) && typeof name === 'string' && name) {
                areas.set(id, entry);
            }
        }
        benchmarkAreas = areas;
        updateAreaControl();
        return true;
    } catch {
        return false;
    }
}

function sendFile(path, file, onProgress) {
    return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('POST', locationOf(path));
        request.responseType = 'json';
        request.setRequestHeader('Content-Type', 'application/zip');
        if (session.csrf) request.setRequestHeader('X-CSRF-Token', session.csrf);
        request.upload.onprogress = event => {
            if (event.lengthComputable) onProgress(event.loaded / event.total);
        };
        request.upload.onload = () => onProgress(1);
        request.onload = () => {
            if (request.status >= 200 && request.status < 300) resolve(request.response);
            else reject(requestError(request.status, request.response));
        };
        request.onerror = () => reject(new RequestError(0, t('Could not connect to the dashboard.'), 'connection_failed'));
        request.send(file);
    });
}

async function fetchRuns(path = areaPath('api/runs?limit=500')) {
    const entries = new Map();
    const cursors = new Set();
    let cursor = null;
    let index = null;
    let bundle = null;
    let period = null;
    do {
        const page = await api(path + (cursor ? '&after=' + encodeURIComponent(cursor) : ''));
        if (!cursor) {
            bundle = page.bundle;
            period = page.activePeriod;
            index = page.summaryIndex ?? null;
        }
        for (const run of page.runs) entries.set(run.id, run);
        cursor = page.nextCursor || null;
        if (cursor && cursors.has(cursor)) throw new Error(t('The run list changed. Refresh and try again.'));
        if (cursor) cursors.add(cursor);
    } while (cursor);
    return { runs: [...entries.values()], bundle, activePeriod: period, index };
}

function disconnectChart() {
    if (observedChart) chartObserver.unobserve(observedChart);
    observedChart = null;
}

function showDialog(title, content) {
    disconnectChart();
    refreshScenarioDownloads = null;
    $('#dialog-title').textContent = title;
    $('#dialog-content').replaceChildren(content);
    if (!$('#dialog').open) $('#dialog').showModal();
}

$('#close-dialog').addEventListener('click', () => $('#dialog').close());
$('#dialog').addEventListener('close', () => {
    disconnectChart();
    refreshScenarioDownloads = null;
});
$('.skip').addEventListener('click', event => {
    event.preventDefault();
    $('#main').focus();
});

async function applySession(identity) {
    selectedRuns = null;
    views.get('security')?.resetDrafts?.();
    ++generation;
    ++runsRequest;
    ++catalogRequest;
    ++targetsRequest;
    releaseListener = null;
    runs = [];
    summaryIndex = null;
    scenarios = [];
    targets = null;
    loadedArea = null;
    pendingArea = null;
    $('#view').replaceChildren(element('p', t('Loading measurements…'), 'placeholder'));
    session = identity;
    for (const key of views.keys()) if (!publicViews.has(key)) views.delete(key);
    document.querySelectorAll('[data-extension]').forEach(node => node.remove());
    $('#account span').textContent = session.user || t('Sign in');
    if (session !== identity || !session.user) return;
    const modules = await Promise.allSettled((session.modules || [])
        .filter(path => /^assets\/[a-z-]+\.js$/.test(path))
        .map(path => import(locationOf(path))));
    if (session !== identity) return;
    const nav = $('nav');
    for (const load of modules) {
        if (load.status !== 'fulfilled') continue;
        for (const item of [load.value.default, ...(load.value.additionalViews || [])]) {
            views.set(item.key, item);
            const entry = element('a');
            entry.dataset.extension = 'true';
            entry.dataset.view = item.key;
            entry.href = pageUrl(item.key);
            entry.append(glyph(item.key, item.icon), element('span', t(item.label, {}, item.messages)));
            nav.append(entry);
        }
    }
}

function managedBundles() {
    return releaseCatalog?.bundles ?? [];
}

function hasManagedRelease() {
    return releaseCatalog?.revision != null;
}

function applyBundle(bundle) {
    currentBundle = bundle || null;
    bundle = hasManagedRelease() ? null : currentBundle;
    $('#release-meta').textContent = bundle ? [bundle.version && 'v' + bundle.version, bundleSize(bundle.bytes)]
        .filter(Boolean).join(' · ') : '';
}

function loadBundleCatalog() {
    if (bundleCatalogRequest) return bundleCatalogRequest;
    bundleCatalogRequest = api('api/client-bundles').catch(error => {
        if (error.status === 404) return null;
        throw error;
    }).then(next => {
        if (next && !Array.isArray(next.bundles)) throw new Error(t('Could not load downloads.'));
        const identity = catalog => [catalog?.revision, ...(catalog?.bundles || []).map(bundle => bundle.sha256)].join('/');
        const changed = identity(releaseCatalog) !== identity(next);
        releaseCatalog = next;
        return changed;
    }).finally(() => { bundleCatalogRequest = null; });
    return bundleCatalogRequest;
}

async function updateRelease(bundle, catalogChanged = false) {
    const bundleChanged = (bundle?.sha256 ?? null) !== (currentBundle?.sha256 ?? null);
    applyBundle(bundle);
    if (!bundleChanged && !catalogChanged) return scenarios;

    const area = benchmarkArea;
    await Promise.all([loadScenarios(), loadTargets(), loadBenchmarkAreas()]);
    if (currentBundle?.sha256 !== bundle?.sha256 || !ready || benchmarkArea !== area) return scenarios;
    if (!benchmarkAreas.has(area)) {
        navigateRoute(pageUrl(view, {}, sharedArea));
        return scenarios;
    }
    if ([summaryView, inventory, targetView, scenarioView, downloadsView].some(page => page.key === view)) {
        const focused = $('#view').contains(document.activeElement) && document.activeElement.id;
        await render('', true);
        if (focused && document.activeElement === document.body) document.getElementById(focused)?.focus();
    }
    return scenarios;
}

function loadPeriodPackages() {
    if (!periodPackagesRequest) {
        periodPackagesRequest = api('api/benchmark-periods').then(({ periods, activePeriodId }) => {
            if (!Array.isArray(periods)) throw new Error(t('Could not load benchmark period packages.'));
            return { periods, activePeriodId };
        }).finally(() => { periodPackagesRequest = null; });
    }
    return periodPackagesRequest;
}

async function activePeriodPackage() {
    const { periods, activePeriodId } = await loadPeriodPackages();
    return periods.find(period => period.id === activePeriodId) ?? null;
}

const catalogOpen = () => view === targetView.key || view === scenarioView.key;
const catalogPeriodKey = period => period ? JSON.stringify([period.id, period.name]) : '';

function checkRelease() {
    if (!ready || releaseRequest) return releaseRequest;
    const periodRequest = catalogOpen() || refreshScenarioDownloads ? activePeriodPackage() : undefined;
    releaseRequest = Promise.allSettled([api('api/release'), loadBundleCatalog(), periodRequest]).then(async ([legacy, catalog, period]) => {
        if (!ready) return;
        const bundle = legacy.status === 'fulfilled' && legacy.value.bundle !== undefined ? legacy.value.bundle : currentBundle;
        const changed = (bundle?.sha256 ?? null) !== (currentBundle?.sha256 ?? null);
        const catalogChanged = catalog.status === 'fulfilled' && catalog.value;
        const periodLoaded = period.status === 'fulfilled' && period.value !== undefined;
        const periodChanged = catalogOpen() && periodLoaded &&
            catalogPeriodKey(period.value) !== renderedCatalogPeriod;
        await updateRelease(bundle, catalogChanged || periodChanged);
        if (periodLoaded) refreshScenarioDownloads?.(period.value, changed || catalogChanged);
        if ((changed || catalogChanged) && currentBundle?.sha256 === bundle?.sha256) await releaseListener?.(bundle);
    }).catch(() => {
        // A transient release check should leave the last working download available.
    }).finally(() => { releaseRequest = null; });
    return releaseRequest;
}

function pollRelease() {
    if (!document.hidden) checkRelease();
}

function bundleName(bundle) {
    if (!bundle.id && (!bundle.name || /\.zip$/i.test(bundle.name))) return t('Windows client');
    return bundle.id === 'full' ? t('Full package') : t(bundle.name || bundle.id);
}

function bundleScope(bundle) {
    if (!bundle.id) return '';
    return t(bundle.id === 'full' ? 'Full package' : 'Selected applications');
}

function downloadLink(bundle, className = 'btn accent') {
    const label = bundle.id ? t('Download {name}', { name: bundleName(bundle) }) : t('Download for Windows');
    const anchor = link(label, bundle.url || 'download', className);
    anchor.prepend(glyph('download'));
    anchor.download = '';
    return anchor;
}

function packageRecordKey(kind, record) {
    return JSON.stringify([record.id, record.version, kind === 'scenarios' ? record.applicationId || '' : '']);
}

function pinnedCatalogRecords(period, kind) {
    return new Set((period?.bundles || []).map(bundle => (bundle[kind] || []).map(item => packageRecordKey(kind, item))).flat());
}

function contextualDownloads(kind, record, period = null) {
    const key = packageRecordKey(kind, record);
    const matchingPackages = bundles => bundles.filter(bundle => (bundle[kind] || []).some(item => packageRecordKey(kind, item) === key));
    const pinned = matchingPackages(period?.bundles || []);
    const matches = pinned.length ? pinned : matchingPackages(managedBundles());
    if (!matches.length) return null;
    const section = element('details', null, 'bundle-actions');
    section.append(element('summary', t('Compatible packages ({count})', { count: fmt(matches.length, 0) })));
    const description = pinned.length ? t('Benchmark period package · {name}', { name: period.name }) :
        t('General packages save results without a benchmark period ID.');
    section.append(element('p', description, 'hint'));
    const group = element('ul', null, 'bundle-context');
    group.setAttribute('aria-label', t('Windows client downloads'));
    for (const bundle of matches) {
        const row = element('li');
        const anchor = downloadLink(bundle, 'link-button');
        const meta = [bundle.id !== 'full' && bundleScope(bundle), bundle.version && t('Version {version}', { version: bundle.version }),
            Number.isFinite(bundle.bytes) && bundleSize(bundle.bytes)].filter(Boolean);
        anchor.append(element('small', meta.join(' · ')));
        row.append(anchor);
        group.append(row);
    }
    section.append(group);
    return section;
}

function downloadCard(bundle, periodId = '') {
    const card = element('article', null, 'card management stack download-card');
    const metadata = [bundle.id !== 'full' && bundleScope(bundle), bundle.version && t('Version {version}', { version: bundle.version }),
        Number.isFinite(bundle.bytes) && bundleSize(bundle.bytes)];
    const download = downloadLink(bundle);
    download.id = 'download-package-' + (periodId ? periodId + '-' : '') + (bundle.id || 'legacy');
    card.append(element(periodId ? 'h3' : 'h2', bundleName(bundle)),
        element('p', metadata.filter(Boolean).join(' · '), 'hint'), download);
    if (bundle.targets?.length || bundle.scenarios?.length || bundle.sha256) {
        const contents = element('details', null, 'download-contents');
        contents.append(element('summary', t(bundle.targets?.length || bundle.scenarios?.length ? 'Package contents' : 'File details')));
        for (const [items, label] of [[bundle.targets, 'Target applications'], [bundle.scenarios, 'Scenarios']]) {
            if (!items?.length) continue;
            const list = element('ul');
            for (const item of items) {
                const reference = label === 'Scenarios' && scenarios.find(record => record.id === item.id &&
                    record.version === item.version && (record.applicationId || '') === (item.applicationId || ''));
                const name = reference ? localizedScenario(reference).name : t(item.name || item.id);
                list.append(element('li', [name, t('Version {version}', { version: item.version }),
                    label === 'Scenarios' && benchmarkLabel(item.applicationId)].filter(Boolean).join(' · ')));
            }
            contents.append(element(periodId ? 'h4' : 'h3', t(label)), list);
        }
        if (bundle.sha256) {
            const integrity = element('dl', null, 'download-integrity');
            if (!bundle.id && /\.zip$/i.test(bundle.name)) {
                integrity.append(element('dt', t('File name')), element('dd', bundle.name));
            }
            integrity.append(element('dt', 'SHA-256'), element('dd', bundle.sha256));
            contents.append(integrity);
        }
        card.append(contents);
    }
    return card;
}

function downloadGrid(bundles, periodId = '') {
    const grid = element('div', null, 'download-grid');
    const sorted = [...bundles].sort((a, b) => Number(b.id === 'full') - Number(a.id === 'full'));
    grid.append(...sorted.map(bundle => downloadCard(bundle, periodId)));
    return grid;
}

async function showPeriodDownloads(section, isCurrent) {
    const pending = element('p', t('Loading benchmark period packages…'), 'hint');
    pending.setAttribute('role', 'status');
    section.replaceChildren(pending);
    try {
        const { periods } = await loadPeriodPackages();
        if (!isCurrent()) return false;
        if (!periods.length) return false;
        const heading = element('h2', t('Packages by benchmark period'));
        heading.id = 'period-packages-heading';
        section.setAttribute('aria-labelledby', heading.id);
        section.replaceChildren(heading);
        const selectedPeriod = new URLSearchParams(location.search).get('period');
        for (const period of [...periods].sort((a, b) => b.startDate.localeCompare(a.startDate))) {
            const details = element('details', null, 'card management period-download');
            details.open = period.id === selectedPeriod;
            const summary = element('summary');
            summary.append(element('strong', period.name), element('small', periodDates(period), 'hint'));
            details.append(summary, period.bundles?.length ? downloadGrid(period.bundles, period.id)
                : element('p', t('Package files are currently unavailable.'), 'hint'));
            section.append(details);
        }
        return true;
    } catch (error) {
        if (!isCurrent() || error.status === 404) return false;
        const feedback = element('p', t('Could not load benchmark period packages.'), 'error');
        feedback.setAttribute('role', 'alert');
        section.replaceChildren(feedback, action(t('Retry'), async () => {
            if (!await showPeriodDownloads(section, isCurrent) && isCurrent()) section.remove();
        }));
        return true;
    }
}

async function showDownloads({ container, isCurrent }) {
    if (releaseCatalog === undefined) {
        const pending = element('p', t('Loading downloads…'), 'placeholder');
        pending.setAttribute('role', 'status');
        container.replaceChildren(pending);
        await loadBundleCatalog().then(() => applyBundle(currentBundle)).catch(() => {});
    }
    if (!isCurrent()) return;
    const catalog = managedBundles();
    const bundles = hasManagedRelease() ? catalog : currentBundle ? [currentBundle] : [];
    const periods = element('section', null, 'stack period-downloads');
    const latest = element('div', null, 'stack latest-downloads');
    if (bundles.length) {
        if (hasManagedRelease()) latest.append(element('h2', t('Latest client packages')),
            element('p', t('General packages save results without a benchmark period ID.'), 'hint'));
        latest.append(downloadGrid(bundles));
    } else if (releaseCatalog === undefined) {
        const feedback = element('div', null, 'stack placeholder');
        const error = element('p', t('Could not load downloads.'), 'error');
        error.setAttribute('role', 'alert');
        feedback.append(error, action(t('Retry'), () => showDownloads({ container, isCurrent })));
        latest.append(feedback);
    } else {
        latest.append(element('p', t('No Windows client package is available.'), 'placeholder'));
    }
    container.replaceChildren(periods, latest);
    const showPeriods = await showPeriodDownloads(periods, isCurrent);
    if (!isCurrent()) return;
    if (!showPeriods) periods.remove();
}

function setConnection(isConnected) {
    connected = isConnected;
    $('#connection').textContent = connected ? t('Connected') : t('Disconnected');
    $('#connection').classList.toggle('online', connected);
}

function showLoadError(message) {
    setConnection(false);
    const feedback = element('div', null, 'stack placeholder');
    const error = element('p', t(message), 'error');
    error.setAttribute('role', 'alert');
    error.dataset.i18n = message;
    const retry = action(t('Retry'), initialize);
    retry.dataset.i18n = 'Retry';
    const actions = element('div', null, 'actions');
    actions.append(retry);
    feedback.append(error, actions);
    $('#view').replaceChildren(feedback);
    $('#view').removeAttribute('aria-busy');
}

async function loadRuns(isCurrent = () => true) {
    const request = ++runsRequest;
    const previous = currentBundle;
    const area = benchmarkArea;
    try {
        const summary = !location.hash || location.hash === '#summary';
        const listing = await fetchRuns(summary ? areaPath('api/runs?limit=500&summary=1') : undefined);
        if (request !== runsRequest || area !== benchmarkArea || !isCurrent()) return false;
        runs = listing.runs;
        summaryIndex = listing.index;
        activePeriod = listing.activePeriod ?? null;
        if (previous === currentBundle) applyBundle(listing.bundle);
        setConnection(true);
        return true;
    } catch (error) {
        if (request !== runsRequest || area !== benchmarkArea || !isCurrent()) return false;
        showLoadError('Could not load measurements.');
        return false;
    }
}

async function loadScenarios() {
    const request = ++catalogRequest;
    const area = benchmarkArea;
    try {
        const catalog = await api(areaPath('api/scenarios', area));
        if (request === catalogRequest && area === benchmarkArea) scenarios = catalog.scenarios || [];
    } catch {
        // Run inspection also works with installations that have no scenario catalog.
    }
}

async function loadTargets() {
    const request = ++targetsRequest;
    const area = benchmarkArea;
    try {
        const catalog = await api(areaPath('api/targets', area));
        if (request === targetsRequest && area === benchmarkArea && Array.isArray(catalog.targets)) {
            targets = new Map(catalog.targets.map(item => [targetKey(item.id, item.version), item]));
        }
    } catch {
        // Older panels still supply target IDs and versions with recorded results.
    }
    return targets;
}

function loadAreaData() {
    if (pendingArea) return pendingArea;
    const area = benchmarkArea;
    const pending = Promise.all([loadRuns(), loadScenarios(), loadTargets()]).then(([loaded]) => {
        if (pendingArea !== pending) return false;
        pendingArea = null;
        if (loaded) loadedArea = area;
        return loaded;
    });
    pendingArea = pending;
    return pending;
}

let connected = false;
const languageButton = $('#language');
const languageOptions = $('#languages');

function showLanguageOptions(open, restoreFocus = false) {
    languageOptions.hidden = !open;
    languageButton.setAttribute('aria-expanded', String(open));
    if (open) languageOptions.querySelector('[data-language="' + getLanguage() + '"]').focus();
    if (restoreFocus) languageButton.focus();
}

function updateLanguage() {
    translateContent(document);
    updateAreaControl();
    $('#language-code').textContent = getLanguage().toUpperCase();
    $('#account span').textContent = session.user || t('Sign in');
    for (const button of languageOptions.children) {
        button.setAttribute('aria-pressed', String(button.dataset.language === getLanguage()));
    }
    for (const [key, page] of views) {
        const item = document.querySelector('[data-view="' + key + '"][data-extension]');
        if (item) item.querySelector('span').textContent = t(page.label, {}, page.messages);
    }
    applyBundle(currentBundle);
    if (ready) setConnection(connected);
}

languageButton.addEventListener('click', () => showLanguageOptions(languageOptions.hidden));
languageOptions.addEventListener('click', async event => {
    const button = event.target.closest('[data-language]');
    if (!button) return;
    showLanguageOptions(false, true);
    if (getLanguage() === button.dataset.language) return;
    if ($('#dialog').open) $('#dialog').close();
    setLanguage(button.dataset.language);
    updateLanguage();
    if (ready) await render();
});
$('#language-control').addEventListener('keydown', event => {
    if (event.key === 'Escape' && !languageOptions.hidden) showLanguageOptions(false, true);
});
document.addEventListener('click', event => {
    if (!$('#language-control').contains(event.target)) showLanguageOptions(false);
});

async function initialize() {
    ++generation;
    ready = false;
    setAreaControlDisabled(true);
    $('#account').disabled = true;
    $('#view').setAttribute('aria-busy', 'true');
    $('#view').replaceChildren(element('p', t('Loading measurements…'), 'placeholder'));
    const [areasLoaded] = await Promise.all([loadBenchmarkAreas(), api('api/session').catch(() => signedOut).then(applySession)]);
    $('#account').disabled = false;
    const requestedArea = new URLSearchParams(location.search).get('context');
    if (!areasLoaded && requestedArea?.startsWith('app:') && !benchmarkAreas.has(requestedArea)) {
        showLoadError('Could not load benchmark areas.');
        return;
    }
    applyBenchmarkArea();
    updateAreaControl();
    if (!location.hash || location.hash === '#summary') restoreSummaryRoute(new URLSearchParams(location.search));
    const global = views.get(location.hash.slice(1))?.global;
    const release = Promise.allSettled([loadBundleCatalog(),
        global ? api('api/release').then(({ bundle }) => applyBundle(bundle)) : Promise.resolve()]);
    const [loaded, releases] = await Promise.all([global ? Promise.resolve(true) : loadAreaData(), release]);
    applyBundle(currentBundle);
    if (!loaded) return;
    if (global) setConnection(releases.some(result => result.status === 'fulfilled'));
    ready = true;
    setAreaControlDisabled(false);
    await render();
    if (session.passwordChangeRequired) passwordChange();
}

function signIn(message = '') {
    const form = element('form', null, 'stack');
    for (const [field, caption, type, autocomplete] of [
        ['username', t('Username'), 'text', 'username'],
        ['password', t('Password'), 'password', 'current-password'],
    ]) {
        const label = element('label', caption);
        const input = element('input');
        Object.assign(input, { name: field, type, autocomplete, required: true });
        label.append(input);
        form.append(label);
    }
    const feedback = element('p', null, 'error');
    feedback.setAttribute('role', 'alert');
    if (message) feedback.textContent = message;
    const submit = element('button', t('Sign in'), 'btn accent');
    form.append(feedback, submit);
    form.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        const values = Object.fromEntries(new FormData(form));
        try {
            await applySession(await api('api/login', 'POST', values));
            $('#dialog').close();
            if (ready) {
                await render();
                if (session.passwordChangeRequired) passwordChange();
            } else await initialize();
        } catch (error) {
            note(feedback, error.message, true);
        } finally {
            submit.disabled = false;
        }
    };
    showDialog(t('Sign in'), form);
    form.elements.username.focus();
}


function passwordChange() {
    const form = element('form', null, 'stack');
    if (session.passwordChangeRequired) form.append(element('p', t('Set a new password to unlock this account.'), 'hint'));
    const feedback = element('p', null, 'error');
    feedback.id = 'password-feedback';
    feedback.setAttribute('role', 'alert');
    const guidance = element('small', t('Use 12 to 128 characters.'), 'hint password-guidance');
    guidance.id = 'new-password-guidance';
    for (const [field, caption, autocomplete] of [
        ['currentPassword', 'Current password', 'current-password'],
        ['newPassword', 'New password', 'new-password'],
        ['confirmPassword', 'Confirm new password', 'new-password'],
    ]) {
        const label = element('label', t(caption));
        const input = element('input');
        Object.assign(input, { name: field, type: 'password', autocomplete, required: true });
        label.append(input);
        form.append(label);
        if (field === 'newPassword') {
            input.setAttribute('aria-describedby', guidance.id);
            form.append(guidance);
        }
        input.addEventListener('input', () => {
            for (const field of form.elements) {
                if (field.hasAttribute('aria-invalid')) field.removeAttribute('aria-invalid');
            }
            guidance.hidden = false;
            note(feedback, '');
        });
    }
    function invalid(field, message) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-errormessage', feedback.id);
        guidance.hidden = field.name === 'newPassword';
        note(feedback, message, true);
        field.focus();
    }
    const submit = element('button', t('Change password'), 'btn accent');
    form.append(feedback, submit);
    form.onsubmit = async event => {
        event.preventDefault();
        const { currentPassword, newPassword, confirmPassword } = form.elements;
        const length = [...newPassword.value].length;
        if (length < 12 || length > 128) {
            return invalid(newPassword, t(length < 12 ? 'Use at least 12 characters.' : 'Use no more than 128 characters.'));
        }
        if (newPassword.value !== confirmPassword.value) {
            return invalid(confirmPassword, t('The new passwords do not match.'));
        }
        submit.disabled = true;
        try {
            await api('api/password', 'POST', {
                currentPassword: currentPassword.value,
                newPassword: newPassword.value,
            });
            form.reset();
            await applySession(signedOut);
            await render();
            signIn(t('Password updated. Sign in again to continue.'));
        } catch (error) {
            if (await handleSessionFailure(error)) return;
            if (error.code === 'invalid_current_password') return invalid(currentPassword, error.message);
            if (['password_too_short', 'password_too_long', 'password_unchanged'].includes(error.code)) {
                return invalid(newPassword, error.message);
            }
            note(feedback, error.message, true);
        } finally {
            submit.disabled = false;
        }
    };
    showDialog(t('Change password'), form);
    form.elements.currentPassword.focus();
}

$('#account').addEventListener('click', () => {
    if (!session.user) {
        signIn();
        return;
    }
    const box = element('div', null, 'stack');
    const feedback = element('p', null, 'error');
    feedback.setAttribute('role', 'alert');
    box.append(element('p', session.user), feedback, action(t('Change password'), passwordChange), action(t('Sign out'), async event => {
        if (views.get('security')?.hasDrafts?.() && !confirm(t('Discard unsaved security changes and sign out?'))) return;
        const button = event.currentTarget;
        try {
            button.disabled = true;
            await applySession(await api('api/logout', 'POST', {}));
            $('#dialog').close();
            await render();
        } catch (error) {
            note(feedback, error.message, true);
            button.disabled = false;
        }
    }));
    showDialog(t('Account'), box);
});

function populate(select, entries, placeholder, value) {
    select.setAttribute('aria-label', select.labels[0].querySelector('span').textContent);
    select.replaceChildren(new Option(placeholder, ''));
    for (const [key, label] of entries) select.add(new Option(label, key));
    select.value = [...select.options].some(option => option.value === value) ? value : '';
    return select.value;
}

function filterChoices(extract, show = extract) {
    return [...new Map(runs.map(run => [extract(run), show(run)])).entries()]
        .filter(([key]) => key && key !== absent)
        .sort((left, right) => left[1].localeCompare(right[1], locale(), { numeric: true, sensitivity: 'base' }));
}

function sprintChoices(list) {
    return [...new Map(list.map(run => [sprintKey(run), run.sprintId ? sprintName(run) : t('Standalone runs')]))]
        .sort((left, right) => left[0] === UNASSIGNED ? 1 : right[0] === UNASSIGNED ? -1 : left[1].localeCompare(right[1], locale(), { numeric: true }));
}

const normalizedComputer = name => (name || '').trim().toUpperCase();
function computerChoices() {
    const names = new Map();
    // Runs are newest first, so use the latest recorded spelling as the option value.
    for (const run of runs) {
        const name = run.computerName?.trim();
        const key = normalizedComputer(name);
        if (!names.has(key)) names.set(key, [name || UNKNOWN_COMPUTER, name || t('Unreported computer')]);
    }
    return [...names.values()].sort((a, b) => a[1].localeCompare(b[1], locale(), { numeric: true }));
}

async function refreshMeasurementsFrom(source) {
    const token = generation;
    let listing;
    try {
        listing = await fetchRuns();
    } catch {
        if (token === generation && view === source) {
            let notice = $('#view .computer-navigation-error');
            if (!notice) {
                notice = element('p', '', 'error computer-navigation-error');
                notice.setAttribute('role', 'alert');
                $('#view').prepend(notice);
            }
            notice.textContent = t('Could not refresh measurements. Try again.');
        }
        return false;
    }
    if (token !== generation || view !== source || location.hash !== '#' + source) return false;
    runs = listing.runs;
    activePeriod = listing.activePeriod ?? null;
    return true;
}

async function viewMeasurements(name) {
    if (!await refreshMeasurementsFrom(computersView.key)) return;
    const key = normalizedComputer(name);
    const option = computerChoices().find(([value]) => normalizedComputer(value) === key);
    activateFilter({ computer: option?.[0] || name }, '#computer-filter');
}

async function viewTargetMeasurements({ id, version }) {
    if (!await refreshMeasurementsFrom(targetView.key)) return;
    activateFilter({ ...filters, target: id, targetVersion: version }, '#target-version-filter');
}

const measurementFields = {
    profile: [profileKey, 'All profiles', run => profileLabel(profileKey(run), (key, args) => t(key, args, summaryView.messages))],
    method: [run => run.effectiveFpsMethod || 'unknown', 'All methods', run =>
        ({ presentmon: 'PresentMon', ocr: 'OCR', custom: t('Application-reported frames') })[run.effectiveFpsMethod] || t('Unknown')],
    gpu: [run => observedGpu(run) || 'unknown', 'All GPUs', run => observedGpu(run) || t('GPU not reported')],
    status: [run => run.status, 'All statuses', run => t(statusNames[run.status] || 'Unknown')],
    render: [run => renderSize(run)?.key || 'unknown', 'All sizes', run => {
        const size = renderSize(run);
        return size ? t(size.kind === 'content' ? 'Render area' : 'Window') + ' · ' + dimensions(size) : t('Unknown');
    }],
};

function matchingRuns(sprint = filters.sprint) {
    const active = Object.keys(measurementFields).filter(field => filters[field]);
    const earliest = filters.date ? Date.now() - Number(filters.date) * 86400000 : -Infinity;
    return runs.filter(run =>
        (!filters.computer || normalizedComputer(filters.computer) === normalizedComputer(run.computerName?.trim() || UNKNOWN_COMPUTER)) &&
        matchesTarget(run) &&
        (!filters.scenario || filters.scenario === run.scenario) &&
        (!filters.version || filters.version === run.scenarioVersion) &&
        (!sprint || sprint === sprintKey(run)) &&
        (!filters.screen || filters.screen === dimensions(run.screen)) &&
        active.every(field => filters[field] === measurementFields[field][0](run)) &&
        Date.parse(run.recordedUtc) >= earliest);
}

function matchesTarget(run) {
    return (!filters.target || filters.target === run.target) &&
        (!filters.targetVersion || filters.targetVersion === run.targetVersion);
}

function comparedRuns() {
    const current = matchingRuns();
    if (!filters.scenario || !filters.sprint || !comparison) return current;
    return [...current, ...matchingRuns(comparison)].sort((left, right) => right.recordedUtc.localeCompare(left.recordedUtc));
}

let selectedRuns = null;
const excluded = run => Boolean(run.comparisonBlocker) || run.status !== 'complete';
function comparisonStatus(run) {
    const status = t(statusNames[run.status] || 'Unknown');
    if (!excluded(run)) return status;
    const reason = run.comparisonBlocker
        ? t(pairingEvidenceNote(run), {}, summaryView.messages)
        : t('Only complete runs should be compared.');
    return status + ' · ' + reason;
}

function comparisonWarnings(a, b) {
    const messages = [];
    if (excluded(a) || excluded(b)) messages.push('For inspection only. At least one run is incomplete or excluded from comparisons.');
    if (profileKey(a) !== profileKey(b)) messages.push('Timing profiles or measurement durations differ.');
    else if (profileKey(a).endsWith('unknown')) messages.push('Timing could not be verified for both runs.');
    if (a.scenario !== b.scenario || a.scenarioVersion !== b.scenarioVersion) messages.push('Scenarios or scenario versions differ.');
    if (a.target !== b.target || a.targetVersion !== b.targetVersion) messages.push('Applications or application versions differ.');
    if (fpsSeries(a) !== fpsSeries(b) || a.effectiveFpsMethod !== b.effectiveFpsMethod) messages.push('FPS methods or frame types differ.');
    if (renderSize(a)?.key !== renderSize(b)?.key || dimensions(a.screen) !== dimensions(b.screen)) messages.push('Screen or render sizes differ.');
    else if (!renderSize(a) || !renderSize(b) || !a.screen || !b.screen) messages.push('Display size could not be verified for both runs.');
    return messages;
}

function compareRuns() {
    const pair = [...selectedRuns.values()];
    if (pair.length !== 2) return;
    const [a, b] = pair;
    const content = element('div', null, 'stack');
    const warnings = comparisonWarnings(a, b);
    if (warnings.length) {
        const list = element('ul', null, 'compare-warning');
        list.setAttribute('role', 'note');
        for (const message of warnings) list.append(element('li', t(message)));
        content.append(list);
    }
    const table = element('table', null, 'run-comparison');
    table.classList.toggle('review-only', pair.some(excluded));
    const header = table.createTHead().insertRow();
    for (const title of [t('Metric'), ...pair.map((run, i) => (i ? 'B · ' : 'A · ') + computer(run))]) {
        const th = element('th', title);
        th.scope = 'col';
        header.append(th);
    }
    const body = table.createTBody();
    for (const [label, value] of [
        ['Run status', comparisonStatus],
        ['Recorded', run => stamp(run.recordedUtc)], ['Target', targetVersionName],
        ['Scenario', run => [scenarioName(run), run.scenarioVersion].filter(Boolean).join(' · ')],
        ['Benchmark period', sprintName], ['Observed GPU', run => run.renderGpu || run.gpu || absent],
        ['Screen resolution', run => dimensions(run.screen)], ['Render area', measurementFields.render[2]],
        ['Timing profile', measurementFields.profile[2]], ['FPS method', measurementFields.method[2]],
        ['FPS', run => fpsReading(run) === null ? t('Unavailable') : runFpsText(run)],
        ['CPU', run => Number.isFinite(run.cpuPercent) ? cpuPercent(run.cpuPercent) : absent],
        ['RAM', run => Number.isFinite(run.ramMiB) ? fmt(run.ramMiB) + ' MiB' : absent],
    ]) {
        const row = body.insertRow();
        const th = element('th', t(label));
        th.scope = 'row';
        row.append(th);
        for (const run of pair) cell(row, value(run) ?? absent, label === 'Run status' && excluded(run) ? 'excluded-run' : '');
    }
    content.append(table);
    showDialog(t('Compare measurements'), content);
}

function updateCompare(matches) {
    const start = $('#compare-runs');
    const status = $('#comparison-count');
    const cancel = $('#cancel-compare');
    if (selectedRuns) {
        const visible = new Map(matches.map(run => [run.id, run]));
        for (const id of selectedRuns.keys()) {
            if (visible.has(id)) selectedRuns.set(id, visible.get(id));
            else selectedRuns.delete(id);
        }
    }
    const count = selectedRuns?.size || 0;
    status.hidden = cancel.hidden = $('#compare-heading').hidden = !selectedRuns;
    start.disabled = selectedRuns ? count !== 2 : matches.length < 2;
    start.textContent = t(selectedRuns ? 'Compare selected' : 'Compare runs');
    start.classList.toggle('accent', count === 2);
    status.textContent = selectedRuns ? t('Select two runs · {count} of 2 selected', { count }) : '';
    for (const input of document.querySelectorAll('#rows .pick-run')) input.disabled = count === 2 && !input.checked;
    start.onclick = () => {
        if (selectedRuns) return compareRuns();
        selectedRuns = new Map();
        renderRows();
        $('#rows .pick-run')?.focus();
    };
    cancel.onclick = () => { selectedRuns = null; renderRows(); start.focus(); };
}

function renderRows() {
    const matches = comparedRuns();
    const pages = Math.max(Math.ceil(matches.length / PAGE_SIZE), 1);
    currentPage = Math.min(currentPage, pages - 1);
    const first = currentPage * PAGE_SIZE;
    $('#rows').replaceChildren();
    const computers = new Set(matches.map(run => run.computerName).filter(Boolean));
    $('#table-caption').textContent = t(matches.length === 1 ? '{count} run' : '{count} runs', { count: fmt(matches.length, 0) })
        + ' · ' + t(computers.size === 1 ? '{count} named computer' : '{count} named computers', { count: fmt(computers.size, 0) });
    if (!matches.length) {
        const message = runs.length ? 'No runs match these filters.' : benchmarkArea === sharedArea
            ? 'No runs have been published.' : 'No published measurements for this application yet.';
        const empty = cell($('#rows').insertRow(), t(message), 'empty');
        empty.colSpan = $('#rows').closest('table').tHead.rows[0].cells.length - (selectedRuns ? 0 : 1);
    }
    for (const run of matches.slice(first, first + PAGE_SIZE)) {
        const row = $('#rows').insertRow();
        if (selectedRuns) {
            const check = element('input', null, 'pick-run');
            check.type = 'checkbox';
            check.checked = selectedRuns.has(run.id);
            check.setAttribute('aria-label', t('Select {run}', { run: [computer(run), targetName(run), scenarioName(run), stamp(run.recordedUtc)].join(' · ') }));
            check.onchange = () => {
                if (check.checked) selectedRuns.set(run.id, run);
                else selectedRuns.delete(run.id);
                updateCompare(matches);
            };
            cell(row, check, 'pick-cell');
        }
        const machine = stacked(computer(run), stamp(run.recordedUtc));
        if (excluded(run)) {
            const flag = element('small', t('Review only'), 'excluded-run');
            flag.title = comparisonStatus(run);
            machine.append(flag);
        }
        if (run.renderGpu || run.gpu) machine.append(element('small', run.renderGpu || run.gpu));
        cell(row, machine);
        cell(row, stacked(targetVersionName(run), scenarioName(run)));
        cell(row, sprintName(run));
        cell(row, fmt(run.cpuPercent, 2), 'numeric');
        cell(row, fmt(run.ramMiB), 'numeric');
        const fps = fpsReading(run);
        const fpsCell = fps === null ? fpsUnknown(run) : stacked(runFpsText(run), fpsScopeHint(run));
        const assessment = resourceAssessmentText(run);
        if (assessment) fpsCell.append(element('small', assessment, 'resource-assessment'));
        cell(row, fpsCell, 'numeric fps-reading');
        cell(row, stacked(dimensions(run.screen), dimensions(run.client)), 'numeric');
        if (run.imagePublished && run.imageUrl) {
            const screenshot = link(t('Open screenshot'), run.imageUrl, 'link-button');
            screenshot.target = '_blank';
            screenshot.rel = 'noopener';
            screenshot.setAttribute('aria-label', t('Open screenshot for {run}', {
                run: [scenarioName(run), targetVersionName(run), computer(run), stamp(run.recordedUtc)].join(' · '),
            }));
            cell(row, screenshot);
        } else {
            cell(row, element('span', t('Screenshot unavailable in this view.'), 'hint'));
        }
        const details = action(t('Details'), () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'link-button');
        details.setAttribute('aria-label', t('Details for {run}', { run: computer(run) + ' · ' + targetVersionName(run) + ' · ' + scenarioName(run) }));
        cell(row, details);
    }
    updateCompare(matches);
    $('#run-pagination').hidden = pages === 1;
    $('#page-label').textContent = t('Page {page} of {pages}', { page: currentPage + 1, pages });
    $('#previous-page').disabled = currentPage === 0;
    $('#next-page').disabled = currentPage === pages - 1;
}

function screenshotTime(run) {
    const read = Number.isFinite(run.capturePixelsReadAtMs);
    const time = measured(seconds(read ? run.capturePixelsReadAtMs : run.captureAtMs), 's', 2);
    return time === absent ? t('Capture time unavailable')
        : t(read ? 'Screenshot pixels read at {time}' : 'Screenshot requested at {time}', { time });
}

function galleryGroups(matches, comparePeriods = false) {
    const groups = new Map();
    const publications = matches.filter(run => run.imagePublished && run.imageUrl).sort(newestRunFirst);
    for (const run of publications) {
        const key = JSON.stringify([run.scenario, run.scenarioVersion]);
        if (!groups.has(key)) groups.set(key, { run, captures: new Map() });
        const captures = groups.get(key).captures;
        const target = JSON.stringify([run.target, comparePeriods ? sprintKey(run) : null]);
        if (!captures.has(target)) captures.set(target, run);
    }
    const listing = [...groups.values()].sort((a, b) => scenarioName(a.run).localeCompare(scenarioName(b.run), locale(),
        { numeric: true, sensitivity: 'base' }) || newestRunFirst(a.run, b.run));
    const gallery = document.createDocumentFragment();
    for (const { run, captures } of listing) {
        const name = [scenarioName(run), run.scenarioVersion && t('Version {version}', { version: run.scenarioVersion })]
            .filter(Boolean).join(' · ');
        const group = element('div', null, 'gallery-group');
        const cards = element('div', null, 'gallery-cards');
        const ordered = [...captures.values()].sort((a, b) => targetName(a).localeCompare(targetName(b), locale())
            || newestRunFirst(a, b));
        for (const capture of ordered) {
            const card = action('', () => openDetails('api/runs/' + encodeURIComponent(capture.id)), 'screenshot-card');
            card.setAttribute('aria-label', t('Screenshot details for {run}', {
                run: [name, targetVersionName(capture), computer(capture), stamp(capture.recordedUtc)].join(' · '),
            }));
            const screenshot = element('img');
            screenshot.src = locationOf(capture.imageUrl);
            screenshot.alt = '';
            screenshot.loading = 'lazy';
            screenshot.decoding = 'async';
            screenshot.addEventListener('error', () => {
                screenshot.replaceWith(element('span', t('Screenshot unavailable in this view.'), 'gallery-preview-unavailable hint'));
            }, { once: true });
            const context = comparePeriods ? [computer(capture), sprintName(capture)].join(' · ') : computer(capture);
            card.append(screenshot, stacked(targetVersionName(capture), context), element('small', screenshotTime(capture)));
            cards.append(card);
        }
        group.append(element('h3', name), cards);
        gallery.append(group);
    }
    return gallery;
}

function renderGallery(matches) {
    const gallery = galleryGroups(matches, Boolean(comparison));
    $('#gallery').hidden = $('#show-gallery').hidden = !gallery.childNodes.length;
    $('#gallery-items').replaceChildren(gallery);
}

function summaryGallery(matches) {
    const gallery = galleryGroups(matches);
    if (!gallery.childNodes.length) return null;
    const section = element('section', null, 'card summary-gallery');
    const heading = element('h2', t('Published screenshots'));
    heading.id = 'summary-gallery-heading';
    section.setAttribute('aria-labelledby', heading.id);
    const header = element('div', null, 'card-head');
    header.append(heading);
    const items = element('div', null, 'gallery-items');
    items.append(gallery);
    section.append(header, items);
    return section;
}

const metricConfig = {
    fps: ['FPS', null, 'FPS', 'Frames per second'],
    cpu: ['CPU', 'cpuPercent', '%', 'Average CPU usage of the target process tree'],
    ram: ['RAM', 'ramMiB', null, 'Target process private working set'],
};

function measurementUrl(selection, compare = '') {
    const params = Object.fromEntries(Object.entries(selection).map(([field, value]) => [measurementParameters[field] || field, value]));
    return pageUrl(inventory.key, { ...params, compare, ...chartQuery() });
}

function chartQuery() {
    return { metric: chartMetric === 'fps' ? '' : chartMetric, sort: chartSort === 'newest' ? '' : chartSort };
}
function saveChartPreference() {
    try { localStorage.setItem('studio-chart', JSON.stringify(chartQuery())); } catch {}
    saveMeasurementFilters();
    $('nav [data-view="measurements"]').href = pageUrl(inventory.key, chartQuery());
}
function preferredChart() {
    try {
        const saved = JSON.parse(localStorage.getItem('studio-chart'));
        return { metric: ['cpu', 'ram'].includes(saved?.metric) ? saved.metric : '',
            sort: ['asc', 'desc'].includes(saved?.sort) ? saved.sort : '' };
    } catch { return {}; }
}

// Check the values actually resolved by the controls before publishing a linked view.
function showUnavailableFilters(resolved) {
    const url = new URL(location.href);
    const fields = element('ul');
    for (const [key, [value, label]] of Object.entries(resolved)) {
        const requested = url.searchParams.getAll(key);
        if (requested.some(option => option && option !== value)) fields.append(element('li', label));
    }
    if (!fields.childElementCount) return false;
    const notice = element('section', null, 'card stack');
    notice.setAttribute('role', 'alert');
    notice.append(element('h2', t('Some filters in this link are unavailable.')), fields,
        element('p', t('Clear the filters to see measurements in this area.'), 'hint'),
        action(t('Clear filters'), () => {
            for (const key of Object.keys(resolved)) url.searchParams.delete(key);
            navigateRoute(url);
        }, 'btn'));
    $('#view').replaceChildren(notice);
    return true;
}

function saveMeasurementFilters() {
    const url = measurementUrl(filters, comparison);
    if (url.href === location.href) return;
    history.pushState(null, '', url);
    routeHref = location.href;
}

function activateFilter(selection, focusSelector) {
    const url = measurementUrl(selection);
    if (url.href !== location.href) {
        measurementFocus = focusSelector;
        navigateRoute(url);
    } else {
        showInventory();
        $(focusSelector)?.focus();
    }
}

function orderChartRuns(points, reading, scope) {
    return points.sort((a, b) => {
        if (chartSort !== 'newest') {
            const left = reading(a);
            const right = reading(b);
            const leftKnown = Number.isFinite(left);
            const rightKnown = Number.isFinite(right);
            if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
            if (leftKnown && scope) {
                const group = scope(a).localeCompare(scope(b), locale());
                if (group) return group;
            }
            if (leftKnown && left !== right) return chartSort === 'asc' ? left - right : right - left;
        }
        return newestRunFirst(a, b);
    });
}

function comparisonOptions() {
    if (!filters.sprint || !filters.scenario) return [];
    return sprintChoices(runs.filter(run => matchesTarget(run) && run.scenario === filters.scenario &&
        (!filters.version || run.scenarioVersion === filters.version))).filter(([id]) => id !== filters.sprint);
}

function renderChart() {
    const section = $('#overview-chart');
    const heading = element('h2', t('Run measurements'));
    heading.id = 'chart-heading';
    const title = element('div', null, 'chart-heading');
    const selectedSprint = filters.sprint;
    const selectedScenario = filters.scenario;
    const canCompare = Boolean(selectedSprint && selectedScenario);
    const compareOptions = comparisonOptions();
    if (!compareOptions.some(([id]) => id === comparison)) comparison = '';
    const selectedMetric = chartMetric || 'fps';
    const [caption, key, unit, scope] = metricConfig[selectedMetric];
    const isFps = selectedMetric === 'fps';
    const isCpu = selectedMetric === 'cpu';
    const reading = isFps ? fpsReading : run => run[key];
    const points = orderChartRuns(comparedRuns(), reading, isFps ? fpsSeries : null);
    const multipleComputers = points.some(run => computer(run) !== computer(points[0]));
    const measuredValues = points.map(reading).filter(Number.isFinite);
    const ram = selectedMetric === 'ram' ? ramChartScale(measuredValues) : null;
    const coverage = t('{valid} of {count} runs measured', {
        valid: fmt(measuredValues.length, 0), count: fmt(points.length, 0),
    });
    const summary = [t(isFps ? 'Each row identifies which frames were measured.' : scope),
        ...(isCpu ? [] : [ram ? ram.unit : t(unit)]), coverage].join(' · ');
    title.append(heading, element('p', summary, 'hint'));
    if (isCpu) title.append(element('p', t(cpuCapacity), 'hint'));
    if (isFps && chartSort !== 'newest' && new Set(points.filter(run => fpsReading(run) !== null).map(fpsSeries)).size > 1) {
        title.append(element('p', t('FPS is sorted within each measurement scope.'), 'hint'));
    }
    const metrics = element('div', null, 'segments');
    metrics.setAttribute('role', 'group');
    metrics.setAttribute('aria-label', t('Metric'));
    for (const [metric, [label]] of Object.entries(metricConfig)) {
        const button = action(t(label), () => {
            chartMetric = metric;
            chartPage = 0;
            saveChartPreference();
            renderChart();
            section.querySelector('[aria-pressed="true"]').focus();
        }, 'metric');
        button.setAttribute('aria-pressed', String(metric === selectedMetric));
        metrics.append(button);
    }
    const sort = element('select');
    sort.id = 'chart-sort';
    sort.add(new Option(t('Newest first'), 'newest'));
    sort.add(new Option(t('Lowest {metric} first', { metric: caption }), 'asc'));
    sort.add(new Option(t('Highest {metric} first', { metric: caption }), 'desc'));
    sort.value = chartSort;
    sort.addEventListener('change', () => {
        chartSort = sort.value;
        chartPage = 0;
        saveChartPreference();
        renderChart();
        $('#chart-sort').focus();
    });
    const sortLabel = element('label', t('Sort by'), 'chart-sort');
    sortLabel.append(sort);
    const controls = element('div', null, 'chart-controls');
    controls.append(metrics, sortLabel);
    const header = element('div', null, 'chart-header card-head');
    header.append(title, controls);
    const body = element('div', null, ram ? 'chart-body ram-chart' : 'chart-body');
    section.replaceChildren(header, body);
    const choices = element('div', null, 'chart-choices');
    if (canCompare) {
        const label = element('label', t('Compare with'), 'chart-compare');
        const select = element('select');
        select.id = 'compare-sprint';
        select.add(new Option(t('No comparison'), ''));
        for (const [id, name] of compareOptions) select.add(new Option(name, id));
        select.value = comparison;
        label.append(select);
        select.addEventListener('change', () => {
            comparison = select.value;
            currentPage = chartPage = 0;
            saveMeasurementFilters();
            renderChart();
            renderRows();
            renderGallery(comparedRuns());
            $('#compare-sprint').focus();
        });
        choices.append(label);
    }
    if (choices.children.length) body.append(choices);
    if (!canCompare && (selectedSprint || selectedScenario) && sprintChoices(runs).length >= 2) {
        body.append(element('p', t('Select a scenario and a group of runs to compare benchmark periods or standalone runs.'), 'hint'));
    }
    if (!points.length) {
        body.append(element('p', t('No runs match these filters.'), 'hint chart-empty'));
        return;
    }
    let step = 25;
    if (ram) {
        step = ram.step;
    } else if (!isCpu) {
        const maximum = measuredValues.reduce((max, value) => Math.max(max, value), 0);
        const scale = 10 ** Math.floor(Math.log10(maximum || 1));
        step = [0.25, 0.5, 1, 2, 2.5].find(value => 4 * value * scale >= maximum) * scale;
    }
    const ceiling = 4 * step;
    if (isCpu || measuredValues.length) {
        const axis = element('div', null, isCpu ? 'chart-axis cpu-ticks' : ram ? 'chart-axis ram-ticks' : 'chart-axis');
        for (let index = 0; index <= 4; index++) {
            const tick = step * index;
            const label = isCpu ? cpuPercent(tick) : ram ? ram.format(tick) : fpsText(tick);
            axis.append(element('span', label));
            if (ram && label.length >= 8) axis.classList.add('wide-ticks');
        }
        const axisRow = element('div', null, isCpu ? 'chart-grid cpu-axis-row' : ram ? 'chart-grid ram-axis-row' : 'chart-grid');
        axisRow.append(element('span', t('Scenario / target')), element('span', t('GPU / recorded')),
            axis, element('span', t(isCpu ? 'Avg. CPU (%)' : caption)));
        axisRow.setAttribute('aria-hidden', 'true');
        body.append(axisRow);
    }
    const pages = Math.ceil(points.length / CHART_PAGE_SIZE);
    chartPage = Math.min(chartPage, pages - 1);
    const list = element('ul', null, 'chart-rows');
    for (const run of points.slice(chartPage * CHART_PAGE_SIZE, (chartPage + 1) * CHART_PAGE_SIZE)) {
        const entry = element('li');
        const button = action('', () => openDetails('api/runs/' + encodeURIComponent(run.id)), 'chart-run chart-grid');
        button.dataset.runId = run.id;
        const identity = element('span', null, 'chart-identity');
        const app = element('span', targetName(run), 'chart-target');
        if (run.targetVersion) {
            app.append(' · ', element('small', t('Version {version}', { version: run.targetVersion }), 'chart-version'));
        }
        identity.append(element('strong', scenarioName(run), 'chart-scenario'), app);
        const hardware = element('span', null, 'chart-hardware');
        const date = element('time', stamp(run.recordedUtc));
        date.dateTime = run.recordedUtc;
        hardware.append(element('span', run.renderGpu || run.gpu || t('GPU not reported')), date);
        const context = [];
        if (multipleComputers) context.push(computer(run));
        else hardware.append(element('span', computer(run), 'visually-hidden'));
        if (canCompare && comparison) context.push(sprintName(run));
        if (context.length) hardware.append(element('small', context.join(' · ')));
        const track = element('span', null, 'chart-track');
        const metric = reading(run);
        const present = Number.isFinite(metric);
        const chartValue = ram ? ram.toUnit(metric) : metric;
        let value = t('Unavailable');
        if (present) {
            if (isCpu) value = cpuPercent(metric);
            else if (ram) value = ram.format(chartValue);
            else value = runFpsText(run) + ' ' + t('FPS');
        }
        track.setAttribute('aria-hidden', 'true');
        if (present) {
            const bar = element('span', null, 'chart-bar');
            const width = Math.max(0, chartValue / ceiling * 100);
            bar.style.width = (isCpu ? Math.min(100, width) : width) + '%';
            track.append(bar);
        } else {
            track.classList.add('no-value');
        }
        if (comparison && sprintKey(run) === comparison) button.classList.add('comparison-point');
        const metricValue = isFps && !present ? fpsUnknown(run) : element('span', value);
        metricValue.classList.add('chart-value');
        if (!present) metricValue.classList.add('missing-value');
        const plot = element('span', null, 'chart-plot');
        plot.append(track);
        if (isFps && present) {
            const details = [fpsScopeHint(run)];
            if (run.effectiveFpsMethod === 'ocr' && run.hudFps && run.hudFps.count < run.hudFps.attempts) {
                details.push(hudSampleCount(run.hudFps));
            }
            plot.append(element('small', details.join(' · '), 'chart-sampling'));
        }
        button.append(identity, hardware, plot, metricValue);
        button.title = scenarioName(run) + ' · ' + stamp(run.recordedUtc) + ' · ' + t('Version {version}', { version: run.scenarioVersion || absent });
        entry.append(button);
        list.append(entry);
    }
    body.append(list);
    if (pages > 1) {
        const pagination = element('div', null, 'chart-pagination');
        const move = (offset, selector) => {
            chartPage += offset;
            renderChart();
            const next = $(selector);
            (next?.disabled ? $('.chart-pagination button:not(:disabled)') : next)?.focus();
        };
        const previous = action(t('Previous'), () => move(-1, '#previous-chart-page'));
        previous.id = 'previous-chart-page';
        previous.disabled = chartPage === 0;
        previous.setAttribute('aria-label', t('Previous chart page'));
        const next = action(t('Next'), () => move(1, '#next-chart-page'));
        next.id = 'next-chart-page';
        next.disabled = chartPage === pages - 1;
        next.setAttribute('aria-label', t('Next chart page'));
        const page = element('span', t('Page {page} of {pages}', { page: chartPage + 1, pages }), 'hint');
        page.setAttribute('role', 'status');
        pagination.append(previous, page, next);
        body.append(pagination);
    }
}

function localizedScenario(scenario) {
    const localized = scenario.translations?.[getLanguage()] || {};
    return {
        name: localized.name || scenario.name,
        description: localized.description || scenario.description,
        details: Object.keys(localized.details || {}).length ? localized.details : (scenario.details || {}),
    };
}

function scenarioDetails(scenario) {
    const localized = localizedScenario(scenario);
    const body = element('div', null, 'stack');
    body.append(scenarioVersion(scenario));
    if (localized.description) body.append(element('p', localized.description, 'preline'));
    const fields = Object.entries(localized.details);
    if (scenario.viewport) fields.unshift([t('Declared web viewport'), dimensions(scenario.viewport) + ' px']);
    if (fields.length) body.append(detailGrid(fields));
    const reference = element('section', null, 'stack');
    reference.append(element('h3', t('Expected screenshot')));
    if (scenario.expectedImageUrl) {
        if (scenario.referenceTargetName) {
            reference.append(element('p', t('Reference application') + ' · ' + scenario.referenceTargetName, 'hint'));
        }
        const image = element('img', null, 'preview-image');
        image.src = locationOf(scenario.expectedImageUrl);
        image.alt = t('Expected output') + ' · ' + localized.name;
        const full = link(t('Open expected screenshot'), scenario.expectedImageUrl, 'link-button');
        full.target = '_blank';
        full.rel = 'noopener';
        reference.append(image, full);
    } else reference.append(element('p', t('No expected screenshot is available.'), 'hint'));
    body.append(scenarioPeriods(scenario), reference);
    return body;
}

function scenarioVersion(scenario, showCurrent = true) {
    const line = element('div', null, 'scenario-version');
    line.append(element('span', t('Version {version}', { version: scenario.version }), 'hint'));
    if (scenario.currentBundle === false || (showCurrent && scenario.currentBundle)) {
        const label = scenario.currentBundle ? 'Current bundle' : 'Historical reference';
        line.append(element('span', t(label), scenario.currentBundle ? 'pill live' : 'hint'));
    }
    return line;
}

function scenarioMeasurements(scenario, period = '') {
    if ($('#dialog').open) $('#dialog').close();
    activateFilter({ scenario: scenario.id, version: scenario.version, sprint: period }, '#version-filter');
}

function scenarioPeriods(scenario) {
    const section = element('section', null, 'scenario-periods');
    const periods = scenario.periods || [];
    if (!periods.length) {
        section.append(element('p', t('No published runs for this version.'), 'hint'));
        return section;
    }
    section.append(element('h3', t('Periods with published runs')));
    const list = element('ul');
    for (const period of periods) {
        const item = element('li');
        const name = period.name || t('Standalone runs');
        const button = action(name, () => scenarioMeasurements(scenario, period.id || UNASSIGNED), 'link-button');
        const count = t(period.runCount === 1 ? '{count} run' : '{count} runs', { count: fmt(period.runCount, 0) });
        item.append(button, element('span', count, 'hint scenario-period-count'));
        if (period.startDate && period.endDate) {
            item.append(element('small', periodDates(period), 'hint scenario-period-dates'));
        }
        list.append(item);
    }
    section.append(list);
    return section;
}

async function openScenario(scenario) {
    const body = scenarioDetails(scenario);
    const packages = element('div');
    packages.hidden = true;
    body.append(packages);
    showDialog(localizedScenario(scenario).name, body);
    let displayedPeriod;
    const renderDownloads = (period, releaseChanged = false) => {
        const key = catalogPeriodKey(period);
        if (displayedPeriod === key && !releaseChanged) return;
        displayedPeriod = key;
        const downloads = contextualDownloads('scenarios', scenario, period);
        if (downloads) downloads.open = !!packages.querySelector('details[open]');
        packages.replaceChildren(...(downloads ? [downloads] : []));
        packages.hidden = !downloads;
    };
    refreshScenarioDownloads = renderDownloads;
    const period = await activePeriodPackage().catch(() => null);
    if (refreshScenarioDownloads === renderDownloads && $('#dialog').open) renderDownloads(period);
}

function renderScenarioSummary() {
    const summary = $('#selected-scenario');
    const references = scenarios.filter(scenario => scenario.id === filters.scenario &&
        (!filters.version || scenario.version === filters.version));
    summary.hidden = !references.length;
    if (!references.length) return;
    const preferred = filters.version || matchingRuns()[0]?.scenarioVersion;
    const scenario = references.find(item => item.version === preferred) || references.find(item => item.currentBundle) || references[0];
    const localized = localizedScenario(scenario);
    const heading = element('div', null, 'stack');
    heading.append(element('h2', localized.name));
    if (localized.description) heading.append(element('p', localized.description, 'hint scenario-description'));
    const details = action(t('Scenario details'), () => openScenario(scenario));
    summary.replaceChildren(heading, details);
}

async function showScenarios({ isCurrent, refreshedCatalog }) {
    const periodRequest = activePeriodPackage().catch(() => null);
    if (!refreshedCatalog) {
        $('#view').replaceChildren(element('p', t('Loading scenarios…'), 'placeholder'));
        const previous = currentBundle;
        const [, feed] = await Promise.all([loadScenarios(), fetchRuns().catch(() => null)]);
        if (!isCurrent()) return;
        if (feed) {
            runs = feed.runs;
            activePeriod = feed.activePeriod ?? null;
            if (previous === currentBundle) applyBundle(feed.bundle);
        }
    }
    const period = await periodRequest;
    if (!isCurrent()) return;
    renderedCatalogPeriod = catalogPeriodKey(period);
    const grid = element('div', null, 'scenario-catalog');
    const pinned = pinnedCatalogRecords(period, 'scenarios');
    const inPeriod = scenario => Number(pinned.has(packageRecordKey('scenarios', scenario)));
    const showCurrent = scenarios.some(scenario => scenario.currentBundle === false);
    const ordered = [...scenarios].sort((a, b) => inPeriod(b) - inPeriod(a) || Boolean(b.currentBundle) - Boolean(a.currentBundle));
    for (const scenario of ordered) {
        const localized = localizedScenario(scenario);
        const card = element('article', null, 'card scenario-card');
        if (scenario.expectedImageUrl) {
            const image = element('img', null, 'scenario-cover');
            image.src = locationOf(scenario.expectedImageUrl);
            image.alt = t('Expected output') + ' · ' + localized.name;
            image.loading = 'lazy';
            card.append(image);
        }
        const content = element('div', null, 'scenario-card-body');
        const version = scenarioVersion(scenario, showCurrent);
        const count = scenario.periods?.reduce((total, entry) => total + entry.runCount, 0);
        if (count != null) {
            const countText = t(count === 1 ? '{count} run' : '{count} runs', { count: fmt(count, 0) });
            version.append(element('span', countText, 'hint scenario-run-count'));
        }
        content.append(element('h2', localized.name), version);
        const buttons = element('div', null, 'actions');
        const details = action(t('Details'), () => openScenario(scenario));
        details.setAttribute('aria-label', t('Scenario details'));
        details.setAttribute('aria-haspopup', 'dialog');
        buttons.append(details);
        if (count !== 0) {
            const measurements = action(t('Measurements'), () => scenarioMeasurements(scenario), 'link-button');
            measurements.setAttribute('aria-label', t('View measurements'));
            buttons.append(measurements);
        }
        content.append(buttons);
        card.append(content);
        grid.append(card);
    }
    $('#view').replaceChildren(scenarios.length ? grid : element('p', t(benchmarkArea === sharedArea
        ? 'No scenario references have been configured.' : 'No application-specific scenarios have been configured.'), 'placeholder'));
}

const applicationKinds = { web: 'Web application', java: 'Java desktop', native: 'Native Windows application' };
const capabilityNames = { icons: 'Moving icons', panzoom: 'Pan and zoom', timed: 'Timed workload' };

function targetCard(target, expanded, period) {
    const { id, version, name, kind, current, capabilities, scenarios: compatible, runCount } = target;
    const key = encodeURIComponent(targetKey(id, version));
    const card = element('article', null, 'card target-card stack');
    const header = element('div', null, 'target-card-header');
    const state = element('span', t(current ? 'Current bundle' : 'Historical version'), current ? 'pill live' : 'hint');
    header.append(element('h2', name || id), state);

    const metadata = element('dl', null, 'target-metadata');
    for (const [label, value] of [
        ['Target ID', id],
        ['Target version', version || absent],
        ['Application type', kind ? t(applicationKinds[kind] || kind) : absent],
        ['Published runs', fmt(runCount, 0)],
    ]) {
        const pair = element('div');
        pair.append(element('dt', t(label)), element('dd', value));
        metadata.append(pair);
    }
    card.append(header, metadata);
    if (capabilities?.length) {
        const supported = capabilities.map(capability => t(capabilityNames[capability] || capability)).join(' · ');
        card.append(element('p', t('Supported workloads · {workloads}', { workloads: supported }), 'hint'));
    }
    if (compatible?.length) {
        const details = element('details', null, 'target-scenarios');
        details.dataset.targetKey = key;
        details.open = expanded.has(key);
        const summary = element('summary', t('Compatible scenarios ({count})', { count: fmt(compatible.length, 0) }));
        summary.id = 'target-scenarios-' + key;
        details.append(summary);
        const list = element('ul');
        for (const scenario of compatible) {
            const caption = scenarioName({ scenario: scenario.id, scenarioVersion: scenario.version });
            list.append(element('li', caption + ' · ' + t('Version {version}', { version: scenario.version })));
        }
        details.append(list);
        card.append(details);
    }
    const button = action(t('View measurements'), () => viewTargetMeasurements(target));
    button.id = 'target-run-' + key;
    button.setAttribute('aria-label', t('View measurements for {name} · {version}', { name: name || id, version }));
    card.append(button);
    const downloads = contextualDownloads('targets', target, period);
    if (downloads) {
        downloads.dataset.targetKey = 'packages-' + key;
        downloads.open = expanded.has(downloads.dataset.targetKey);
        downloads.querySelector('summary').id = 'target-packages-' + key;
        card.append(downloads);
    }
    const item = element('li');
    item.append(card);
    return item;
}

function renderTargets(isCurrent, period) {
    if (!isCurrent()) return;
    renderedCatalogPeriod = catalogPeriodKey(period);
    if (targets === null) {
        const box = element('div', null, 'computer-error');
        const error = element('p', t('Could not load target applications.'), 'error');
        error.setAttribute('role', 'alert');
        const retry = action(t('Retry'), async () => {
            const [, period] = await Promise.all([loadTargets(), activePeriodPackage().catch(() => null)]);
            renderTargets(isCurrent, period)?.focus();
        });
        box.append(error, retry);
        $('#view').replaceChildren(box);
        return retry;
    }
    if (!targets.size) {
        const empty = element('p', t('No target applications have been recorded.'), 'placeholder');
        $('#view').replaceChildren(empty);
        empty.tabIndex = -1;
        return empty;
    }
    const list = element('ul', null, 'target-catalog');
    list.setAttribute('role', 'list');
    const options = { numeric: true, sensitivity: 'base' };
    const pinned = pinnedCatalogRecords(period, 'targets');
    const inPeriod = target => Number(pinned.has(packageRecordKey('targets', target)));
    const ordered = [...targets.values()].sort((a, b) => inPeriod(b) - inPeriod(a) || Number(b.current) - Number(a.current) ||
        (a.name || a.id).localeCompare(b.name || b.id, locale(), options) ||
        b.version.localeCompare(a.version, locale(), options));
    const expanded = new Set([...$('#view').querySelectorAll('details[open][data-target-key]')]
        .map(details => details.dataset.targetKey));
    for (const target of ordered) list.append(targetCard(target, expanded, period));
    $('#view').replaceChildren(list);
    const title = list.querySelector('h2');
    title.tabIndex = -1;
    return title;
}

async function showTargets({ isCurrent, refreshedCatalog }) {
    const periodRequest = activePeriodPackage().catch(() => null);
    if (!refreshedCatalog) {
        const pending = element('p', t('Loading target applications…'), 'placeholder');
        pending.setAttribute('role', 'status');
        $('#view').replaceChildren(pending);
        await loadTargets();
    }
    renderTargets(isCurrent, await periodRequest);
}

function targetChoices() {
    const choices = new Map(filterChoices(run => run.target, targetName));
    for (const target of targets?.values() || []) {
        if (target.current || !choices.has(target.id)) choices.set(target.id,
            target.name && target.name !== target.id ? target.name : fallbackTarget(target.id));
    }
    return [...choices].sort((a, b) => a[1].localeCompare(b[1], locale(), { numeric: true, sensitivity: 'base' }));
}

function showInventory() {
    const search = new URLSearchParams(location.search);
    for (const field of Object.keys(filters)) filters[field] = search.get(measurementParameters[field] || field) || '';
    comparison = search.get('compare') || '';
    chartMetric = ['cpu', 'ram'].includes(search.get('metric')) ? search.get('metric') : 'fps';
    chartSort = ['asc', 'desc'].includes(search.get('sort')) ? search.get('sort') : 'newest';
    $('#view').replaceChildren($('#inventory-template').content.cloneNode(true));
    translateContent($('#view'));
    const period = $('#current-period');
    if (activePeriod) {
        period.append(element('strong', activePeriod.name), element('small', periodDates(activePeriod), 'hint'));
        if (activePeriod.releaseId) {
            const download = link(t('Download packages for this period'), '#downloads', 'link-button');
            download.href = pageUrl(downloadsView.key, { period: activePeriod.id });
            period.append(download);
        }
    } else {
        period.hidden = true;
    }
    const choices = {
        computer: [computerChoices(), 'All computers'],
        target: [targetChoices(), 'All targets'],
        scenario: [[...new Map([...scenarios.map(item => [item.id, localizedScenario(item).name]),
            ...filterChoices(run => run.scenario, scenarioName)])], 'All scenarios'],
        sprint: [sprintChoices(runs), 'All runs'],
        date: [[['7', t('Last 7 days')], ['30', t('Last 30 days')], ['90', t('Last 90 days')]], 'Any date'],
        screen: [filterChoices(run => dimensions(run.screen)), 'All resolutions'],
    };
    for (const [name, [key, caption, label]] of Object.entries(measurementFields)) {
        choices[name] = [filterChoices(key, label), caption];
    }
    const version = $('#version-filter');
    const targetVersion = $('#target-version-filter');
    function updateTargetVersions() {
        const available = new Set();
        for (const target of targets?.values() || []) {
            if (target.id === filters.target && target.version) available.add(target.version);
        }
        for (const run of runs) {
            if (run.target === filters.target && run.targetVersion) available.add(run.targetVersion);
        }
        const options = [...available].sort((a, b) => b.localeCompare(a, locale(), { numeric: true })).map(value => [value, value]);
        filters.targetVersion = populate(targetVersion, options, t('All versions'), filters.target ? filters.targetVersion : '');
        targetVersion.disabled = !options.length;
        targetVersion.labels[0].hidden = !options.length;
    }
    function updateVersions() {
        const available = new Set(
            scenarios.filter(item => item.id === filters.scenario).map(item => item.version),
        );
        for (const run of runs) {
            if (run.scenario === filters.scenario && run.scenarioVersion) available.add(run.scenarioVersion);
        }
        const options = [...available].sort((a, b) => b.localeCompare(a, locale(), { numeric: true })).map(value => [value, value]);
        filters.version = populate(version, options, t('All versions'), filters.scenario ? filters.version : '');
        version.disabled = !options.length;
        version.labels[0].hidden = !options.length;
    }
    if (filters.computer && !choices.computer[0].some(([value]) => value === filters.computer)) {
        // Keep older spellings of a published computer name usable.
        const key = normalizedComputer(filters.computer);
        if (choices.computer[0].some(([value]) => normalizedComputer(value) === key)) {
            choices.computer[0].push([filters.computer, filters.computer]);
        }
    }
    if (filters.sprint && !choices.sprint[0].some(([value]) => value === filters.sprint)) {
        const period = scenarios.map(item => item.periods || []).flat().find(item => (item.id || UNASSIGNED) === filters.sprint) ??
            (activePeriod?.id === filters.sprint ? activePeriod : null);
        if (period || filters.sprint === UNASSIGNED) choices.sprint[0].push([filters.sprint, period?.name ||
            (filters.sprint === UNASSIGNED ? t('Standalone runs') : filters.sprint)]);
    }
    for (const [field, [entries, label]] of Object.entries(choices)) {
        const select = $('#' + field + '-filter');
        filters[field] = populate(select, entries, t(label), filters[field]);
        select.addEventListener('change', () => {
            filters[field] = select.value;
            currentPage = chartPage = 0;
            if (field === 'sprint' || field === 'scenario' || field === 'target') comparison = '';
            if (field === 'scenario') {
                filters.version = '';
                updateVersions();
            }
            if (field === 'target') {
                filters.targetVersion = '';
                updateTargetVersions();
            }
            updateInventory();
            saveMeasurementFilters();
        });
    }
    version.addEventListener('change', () => {
        filters.version = version.value;
        currentPage = chartPage = 0;
        comparison = '';
        updateInventory();
        saveMeasurementFilters();
    });
    targetVersion.addEventListener('change', () => {
        filters.targetVersion = targetVersion.value;
        currentPage = chartPage = 0;
        comparison = '';
        updateInventory();
        saveMeasurementFilters();
    });
    updateVersions();
    updateTargetVersions();
    const resolved = {};
    for (const [field, value] of Object.entries(filters)) {
        const select = field === 'targetVersion' ? targetVersion : $('#' + field + '-filter');
        resolved[measurementParameters[field] || field] = [value, select.getAttribute('aria-label')];
    }
    const validComparison = comparison && comparisonOptions().some(([id]) => id === comparison);
    resolved.compare = [validComparison ? comparison : '', t('Compare with')];
    if (showUnavailableFilters(resolved)) return;
    const extra = $('#extra-filters');
    const toggle = $('#more-filters');
    const count = $('#extra-count');
    const summary = $('#extra-summary');
    const extraFields = [...extra.querySelectorAll('select')];
    function updateExtraFilters() {
        const active = extraFields.filter(select => select.value);
        toggle.setAttribute('aria-expanded', String(!extra.hidden));
        count.hidden = !active.length;
        count.textContent = String(active.length);
        const chips = (box, selects) => {
            box.hidden = !selects.length;
            box.replaceChildren(...selects.map((select, index) => {
                const filter = select.getAttribute('aria-label') + ' · ' + select.selectedOptions[0].textContent;
                const chip = action(filter + ' ×', () => {
                    select.value = '';
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    (box.children[index] || box.lastElementChild || (select.closest('[hidden]') ? toggle : select)).focus();
                }, 'filter-chip');
                chip.setAttribute('aria-label', t('Remove filter: {filter}', { filter }));
                return chip;
            }));
        };
        chips($('#active-filters'), [...document.querySelectorAll('#filters > label select')].filter(s => s.value));
        chips(summary, active);
    }
    extra.hidden = !extraFields.some(select => select.value);
    toggle.onclick = () => {
        extra.hidden = !extra.hidden;
        updateExtraFilters();
    };
    $('#filters').onchange = updateExtraFilters;
    updateExtraFilters();
    $('#filters').addEventListener('reset', event => {
        event.preventDefault();
        for (const key of Object.keys(filters)) {
            filters[key] = '';
            if (key !== 'targetVersion') $('#' + key + '-filter').value = '';
        }
        currentPage = chartPage = 0;
        comparison = '';
        updateVersions();
        updateTargetVersions();
        updateExtraFilters();
        updateInventory();
        saveMeasurementFilters();
    });
    $('#previous-page').onclick = () => {
        currentPage -= 1;
        renderRows();
    };
    $('#next-page').onclick = () => {
        currentPage += 1;
        renderRows();
    };
    $('#show-gallery').onclick = () => $('#gallery-heading').focus();
    updateInventory();
    const linkedRun = search.get('run');
    if (linkedRun) {
        const run = runs.find(item => item.id === linkedRun);
        if (run || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(linkedRun)) {
            openDetails('api/runs/' + encodeURIComponent(linkedRun));
        }
        else $('#view').prepend(element('p', t('This run is not published or is no longer available.'), 'card placeholder'));
        const url = new URL(location.href);
        url.searchParams.delete('run');
        replaceRoute(url);
    }
}

function updateInventory() {
    renderScenarioSummary();
    renderChart();
    renderRows();
    renderGallery(comparedRuns());
}

function drawSeries(canvas, points, read, color, ram, isRam) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    const step = isRam ? ram.step : 25;
    const ceiling = 4 * step;
    const ticks = Array.from({ length: 5 }, (_, index) => {
        const value = step * index;
        return isRam ? ram.format(value) : cpuPercent(value);
    });
    context.font = '12px Segoe UI, sans-serif';
    const ramTicks = isRam ? ticks : ticks.map((_, index) => ram.format(ram.step * index));
    const left = Math.max(48, Math.ceil(Math.max(...ramTicks.map(tick => context.measureText(tick).width))) + 18);
    const right = width - 22;
    const top = 12;
    const bottom = height - 27;
    const duration = Math.max(1000, ...points.map(point => point.atMs));
    const x = at => left + (right - left) * at / duration;
    const y = value => bottom - (bottom - top) * value / ceiling;
    const reading = isRam ? point => ram.toUnit(read(point)) : read;
    context.fillStyle = '#adbcbb';
    context.strokeStyle = '#3b4a48';
    context.textAlign = 'right';
    for (let tick = 0; tick <= 4; tick += 1) {
        const line = y(step * tick);
        context.beginPath();
        context.moveTo(left, line);
        context.lineTo(right, line);
        context.stroke();
        context.fillText(ticks[tick], left - 8, line + 4);
    }
    const timeTickInterval = (right - left) / 4 < 48 ? 2 : 1;
    for (let tick = 0; tick <= 4; tick += timeTickInterval) {
        context.textAlign = tick === 0 ? 'left' : tick === 4 ? 'right' : 'center';
        context.fillText(fmt(duration * tick / 4000, 1) + ' s', x(duration * tick / 4), height - 8);
    }
    if (!isRam) {
        context.save();
        context.beginPath();
        context.rect(left - 2, top, right - left + 4, bottom - top + 2);
        context.clip();
    }
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 2;
    context.beginPath();
    let connected = false;
    for (const point of points) {
        if (Number.isFinite(read(point))) {
            if (connected) context.lineTo(x(point.atMs), y(reading(point)));
            else context.moveTo(x(point.atMs), y(reading(point)));
            connected = true;
        } else connected = false;
    }
    context.stroke();
    for (const point of points) {
        if (!Number.isFinite(read(point))) continue;
        context.beginPath();
        context.arc(x(point.atMs), y(reading(point)), 1.6, 0, 2 * Math.PI);
        context.fill();
    }
    if (!isRam) context.restore();
}

function processSamples(run, cpuExplained) {
    const box = element('section', null, 'samples-section stack');
    const resource = run.resourceLoad;
    const logical = resource?.logicalProcessors || [];
    box.append(element('h3', t(resource ? 'Resource samples' : 'Target process tree samples')));
    const points = (run.series || []).filter(point => Number.isFinite(point.atMs));
    if (!points.length) {
        box.append(element('p', t('No process samples were recorded.'), 'hint'));
        return { box, canvas: null };
    }
    const header = element('div', null, 'sample-header');
    const summaries = element('div', null, 'sample-summaries');
    const toolbar = element('div', null, 'sample-toolbar');
    const controls = element('div', null, 'segments');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', t('Displayed sample metric'));
    const canvas = element('canvas', null, 'sample-chart');
    canvas.setAttribute('role', 'img');
    const unavailable = element('p', t('No samples contain this metric.'), 'hint');
    const plot = element('div', null, 'sample-plot');
    plot.append(canvas, unavailable);
    const ram = ramChartScale(points.map(point => point.ramMiB).filter(Number.isFinite));
    const metrics = [
        ['CPU', 'cpuPercent', t('CPU utilization (%)'), '#b6ed84'],
        ['RAM', 'ramMiB', t('Private working set ({unit})', { unit: ram.unit }), '#8ccfdc'],
        ...(logical.length ? [[t('Logical CPU'), 'cpuLogicalPercent', t('System CPU on logical processor {id} (%)'), '#e6c284']] : []),
        ...(resource ? [
            [t('Target thread'), 'targetThreadPercent', t('Busiest target thread (%)'), '#db8dd9'],
            [t('GPU 3D'), 'gpu3dPercent', t('Target 3D usage on the verified rendering GPU (%)'), '#93b8f2'],
        ] : []),
    ];
    const processorPicker = element('div', null, 'sample-processor');
    const processorLabel = element('label', t('Logical processor'));
    const processor = element('select');
    processor.id = 'sample-logical-processor';
    processorLabel.htmlFor = processor.id;
    processorPicker.append(processorLabel, processor);
    for (const [index, id] of logical.entries()) processor.add(new Option(id, index));
    const controlsByMetric = metrics.map(([caption], index) => action(caption, () => selectMetric(index), 'metric'));
    let selectedMetric = 0;
    function describeMetric(key, title) {
        const processorIndex = processor.value;
        const read = key === 'cpuLogicalPercent' ? point => point.cpuLogicalPercent?.[processorIndex] : point => point[key];
        const metric = key === 'cpuLogicalPercent' ? title.replace('{id}', logical[processorIndex]) : title;
        const count = points.filter(point => Number.isFinite(read(point))).length;
        let summary = t('{metric} · {valid} of {count} samples', { metric, valid: fmt(count, 0), count: fmt(points.length, 0) });
        if (key === 'cpuPercent' && !cpuExplained) {
            const value = Number.isFinite(run.cpuPercent) ? cpuPercent(run.cpuPercent) : t('Unavailable');
            summary += ' · ' + t('Run average {value}', { value }) + '. ' + t(cpuCapacity);
        }
        return { read, metric, count, summary };
    }
    const labels = metrics.map(([, key, title]) => {
        const label = element('p', describeMetric(key, title).summary, 'hint');
        label.id = 'sample-chart-summary-' + key;
        return label;
    });
    summaries.append(...labels);
    function selectMetric(index) {
        selectedMetric = index;
        const [, key, title, color] = metrics[index];
        const { read, metric, count, summary } = describeMetric(key, title);
        const label = labels[index];
        label.textContent = summary;
        labels.forEach((caption, position) => caption.classList.toggle('is-active', position === index));
        processorPicker.classList.toggle('is-active', key === 'cpuLogicalPercent');
        if (key === 'cpuPercent') {
            canvas.setAttribute('aria-label', t('CPU utilization by elapsed time on a 0–100% scale'));
        } else {
            canvas.setAttribute('aria-label', t('{metric} by elapsed time within this run', { metric }));
        }
        canvas.setAttribute('aria-describedby', label.id);
        unavailable.hidden = count > 0;
        canvas.hidden = count === 0;
        canvas.drawChart = () => drawSeries(canvas, points, read, color, ram, key === 'ramMiB');
        canvas.drawChart();
        controlsByMetric.forEach((control, position) => control.setAttribute('aria-pressed', String(position === index)));
    }
    const tableDisclosure = element('details');
    tableDisclosure.append(element('summary', t('Sample table')));
    const scroll = element('div', null, 'scroll');
    const table = element('table');
    const headings = table.createTHead().insertRow();
    for (const title of [t('Elapsed (s)'), t('CPU (%)'), 'RAM (' + ram.unit + ')',
        ...(logical.length ? [t('Logical CPU {id} (%)', { id: logical[0] })] : []),
        ...(resource ? [t('Target thread (%)'), t('GPU 3D (%)')] : []),
    ]) {
        const heading = element('th', title);
        heading.scope = 'col';
        headings.append(heading);
    }
    const body = table.createTBody();
    const logicalCells = [];
    for (const point of points) {
        const row = body.insertRow();
        for (const value of [fmt(point.atMs / 1000, 2), fmt(point.cpuPercent, 2),
            Number.isFinite(point.ramMiB) ? ram.format(ram.toUnit(point.ramMiB)) : absent]) cell(row, value);
        if (logical.length) logicalCells.push(cell(row, fmt(point.cpuLogicalPercent?.[0], 2)));
        if (resource) for (const value of [point.targetThreadPercent, point.gpu3dPercent]) cell(row, fmt(value, 2));
    }
    processor.addEventListener('change', () => {
        headings.cells[3].textContent = t('Logical CPU {id} (%)', { id: logical[processor.value] });
        logicalCells.forEach((reading, index) => { reading.textContent = fmt(points[index].cpuLogicalPercent?.[processor.value], 2); });
        selectMetric(selectedMetric);
    });
    scroll.append(table);
    tableDisclosure.append(scroll);
    controls.append(...controlsByMetric);
    toolbar.append(controls);
    if (logical.length) toolbar.append(processorPicker);
    header.append(summaries, toolbar);
    box.append(header, plot, tableDisclosure);
    selectMetric(0);
    return { box, canvas };
}

function detailGrid(fields, className = 'detail-grid') {
    const grid = element('dl', null, className);
    for (const [label, value] of fields) {
        const entry = element('div');
        const description = element('dd');
        if (value instanceof Node) description.append(value);
        else description.textContent = value;
        entry.append(element('dt', label), description);
        grid.append(entry);
    }
    return grid;
}

function livenessEvidence(liveness) {
    if (!liveness) return t('No responsiveness measurement was recorded.');
    const source = t(liveness.source === 'chrome_cdp_renderer_main_thread' ? 'Chrome renderer main thread' : 'Windows window messages');
    let result;
    if (liveness.status === 'unresponsive') {
        result = t('{missed} of {count} probes timed out during measurement', {
            missed: fmt(liveness.unresponsiveSamples, 0), count: fmt(liveness.samples, 0),
        });
    } else if (liveness.status === 'responsive') {
        result = t('{count} probes received responses during measurement', { count: fmt(liveness.samples, 0) });
    } else {
        const messages = {
            target_liveness_unavailable: 'The responsiveness probe was unavailable.',
            target_liveness_insufficient_evidence: 'Too few consistent responses to assess responsiveness.',
            target_liveness_observation_interrupted: 'Responsiveness sampling was interrupted.',
        };
        result = t(messages[liveness.reason] || 'Responsiveness is unknown.');
    }
    return `${source} · ${result}`;
}

function gpuPeakEvidence(run) {
    if (run.resourceLoad) return null;
    const peak = run.gpu3dPeak;
    if (!Number.isFinite(peak?.percent)) return null;
    const label = peak.activeSampleCount === 1 ? '{peak} · 1 active sample time' : '{peak} · {count} active sample times';
    return [t('Peak sampled target-process 3D engine usage'), t(label, {
        peak: cpuPercent(peak.percent), count: fmt(peak.activeSampleCount, 0),
    })];
}

function evidenceNote(value, message) {
    if (!message) return value;
    const content = element('div');
    content.append(element('span', value), element('small', message, 'hint'));
    return content;
}

function resourceCoverage(count, duration) {
    if (!count) return t('Unavailable');
    return t(count === 1 ? '1 sample · {time} covered' : '{count} samples · {time} covered', {
        count: fmt(count, 0), time: measured(seconds(duration), 's', 2),
    });
}

function resourceStats(stats, scope) {
    if (!stats.count) return evidenceNote(t('Unavailable'), t(scope));
    const rates = t('{mean} average · {peak} peak', {
        mean: cpuPercent(stats.meanPercent), peak: cpuPercent(stats.peakPercent),
    });
    return evidenceNote(rates, `${resourceCoverage(stats.count, stats.validMs)}. ${t(scope)}`);
}

function processorTable(processors, readings) {
    const disclosure = element('details');
    disclosure.append(element('summary', t('Per-logical-processor data')),
        element('p', t('Logical processor readings include all system activity on each processor.'), 'hint'));
    const scroll = element('div', null, 'scroll');
    const table = element('table');
    const heading = table.createTHead().insertRow();
    for (const name of ['Logical processor', 'Average (%)', 'Peak (%)', 'Valid samples', 'Covered time']) {
        const header = element('th', t(name));
        header.scope = 'col';
        heading.append(header);
    }
    const body = table.createTBody();
    for (const [index, id] of processors.entries()) {
        const row = body.insertRow();
        const processor = element('th', id);
        processor.scope = 'row';
        row.append(processor);
        const stats = readings[index];
        for (const value of [fmt(stats.meanPercent, 2), fmt(stats.peakPercent, 2), fmt(stats.count, 0), measured(seconds(stats.validMs), 's', 2)]) {
            cell(row, value, 'numeric');
        }
    }
    scroll.append(table);
    disclosure.append(scroll);
    return disclosure;
}

function resourceEvidence(run) {
    const panel = element('section', null, 'samples-section resource-evidence stack');
    const heading = element('h3', t('Resource load and likely bottleneck'));
    heading.id = 'resource-evidence-heading';
    panel.setAttribute('aria-labelledby', heading.id);
    panel.append(heading);
    const load = run.resourceLoad;
    if (!load) {
        panel.append(element('p', t('No per-processor, target-thread or verified GPU load was recorded.'), 'hint'));
        return panel;
    }
    const assessment = Object.hasOwn(resourceAssessments, load.assessment) ? resourceAssessments[load.assessment] : resourceAssessments.insufficient_data;
    const explanation = load.assessment === 'no_frames' && isObservedFps(run)
        ? 'Resource attribution requires the final frame count for the measurement window.' : assessment[1];
    panel.append(element('p', t(assessment[0]), 'resource-assessment'), element('p', t(explanation), 'hint'));
    const stats = load.summary;
    const paired = resourceCoverage(stats.pairedSamples, stats.pairedMs);
    const planned = measured(seconds(run.benchmarkTiming?.durationMs), 's', 2);
    const coverage = stats.pairedSamples && planned !== absent ? t('{coverage} of {time} planned', { coverage: paired, time: planned }) : paired;
    const fields = [
        [t('Busiest target thread'), resourceStats(stats.targetThread, 'Each sample uses the busiest target thread. 100% represents one logical processor.')],
        [t('Verified rendering GPU 3D'), resourceStats(stats.gpu3d, 'Each sample uses the busiest 3D engine on the verified adapter, based on target activity.')],
        [t('Paired CPU and GPU measurements'), coverage],
    ];
    if (stats.pairedSamples) fields.push([t('Paired high-load intervals'), t('{gpu} GPU · {cpu} CPU · {both} both busy', {
        gpu: measured(seconds(stats.gpuLimitedMs), 's', 2), cpu: measured(seconds(stats.cpuLimitedMs), 's', 2),
        both: measured(seconds(stats.bothBusyMs), 's', 2),
    })]);
    panel.append(detailGrid(fields, 'fps-evidence-grid'));
    if (load.logicalProcessors.length) panel.append(processorTable(load.logicalProcessors, stats.logicalCpu));
    else panel.append(element('p', t('Per-logical-processor readings are unavailable.'), 'hint'));
    return panel;
}

function fpsEvidence(run, fps, frameFields, explainContext, explainCpu) {
    const unresponsive = run.targetLiveness?.status === 'unresponsive';
    const observed = fps !== null && isObservedFps(run);
    const section = element('section', null, fps === null || unresponsive ? 'fps-evidence fps-evidence-warning' : 'fps-evidence');
    const title = element('h3', t(observed ? 'Observed FPS (lower bound)' : fps === null ? 'FPS unavailable' : fps === 0 ? 'Measured 0 FPS' : 'Target response failures during measurement'));
    title.id = 'fps-evidence-heading';
    section.setAttribute('aria-labelledby', title.id);
    section.append(title);
    if (fps === null) section.append(element('p', fpsReasonText(run), 'fps-evidence-reason'));
    if (observed) section.append(element('p', t('The final frame count did not arrive. This lower bound divides observed frames by the full measurement duration. Additional frames may have completed outside the observed interval.'), 'fps-evidence-reason'));
    if (unresponsive) {
        section.append(element('p', livenessEvidence(run.targetLiveness), 'fps-evidence-reason'));
        if (!run.resourceLoad) section.append(element('p', t('The source of any bottleneck remains undetermined.'), 'hint'));
    }

    const elapsed = measured(seconds(run.durationMs), 's', 2);
    const planned = measured(seconds(run.benchmarkTiming?.durationMs), 's', 2);
    const timing = elapsed !== absent && planned !== absent ? t('{elapsed} elapsed · {planned} planned', { elapsed, planned })
        : elapsed !== absent ? elapsed : run.effectiveFpsReason === 'target_ready_timeout' ? t('Measurement did not start.') : t('Unavailable');
    const avgCpu = Number.isFinite(run.cpuPercent) ? cpuPercent(run.cpuPercent) : t('Unavailable');
    const cpuCount = run.cpuSampleCount;
    const cpuPeriod = measured(seconds(run.samplePeriodMs), 's', 2);
    const cpuInfo = [avgCpu];
    if (Number.isInteger(cpuCount)) cpuInfo.push(t(cpuCount === 1 ? '1 valid CPU sample' : '{count} valid CPU samples', { count: fmt(cpuCount, 0) }));
    if (cpuCount > 0 && cpuPeriod !== absent) cpuInfo.push(t('about every {period}', { period: cpuPeriod }));
    const capture = run.imageUrl ? screenshotTime(run) + ' · ' + t('One still image')
        : run.availability?.capture ? reasonText(run.availability.capture) : t('Screenshot unavailable in this view.');
    const logicalCount = run.cpuLogicalProcessors;
    const capacity = Number.isInteger(logicalCount) && logicalCount > 1
        ? t('With {count} logical processors, fully using one accounts for about {value} of total CPU capacity.', {
            count: fmt(logicalCount, 0), value: cpuPercent(100 / logicalCount),
        }) : t(cpuCapacity);
    const cpuNote = explainCpu ? capacity + ' ' + t('A waiting thread can use little CPU while the target is stalled.') : '';
    const captureNote = explainContext && run.imageUrl ? t('Windows can keep displaying the last drawn frame after new frames stop.') : '';
    const fields = [
        [t('Run status'), t(statusNames[run.status] || run.status || 'Unavailable')],
        [t('Measurement duration'), timing],
        ...(fps > 0 ? [[t('FPS'), runFpsText(run) + ' ' + t('FPS')]] : []),
        [t('P95 frame time'), measured(run.frameTimes?.p95Ms, 'ms', 2)],
        [t('Time from launch to ready'), measured(seconds(run.readyMs), 's', 2)],
        ...frameFields,
        ...(!unresponsive ? [[t('Target responsiveness'), livenessEvidence(run.targetLiveness)]] : []),
        [t('Average target process-tree CPU'), evidenceNote(cpuInfo.join(' · '), cpuNote)],
        [t('Screenshot'), evidenceNote(capture, captureNote)],
    ];
    const gpuPeak = gpuPeakEvidence(run);
    if (gpuPeak) fields.push(gpuPeak);
    section.append(detailGrid(fields, 'fps-evidence-grid'));
    return section;
}

function makeDetails(run, peers) {
    const content = element('div', null, 'details-body stack');
    const hud = run.effectiveFpsMethod === 'ocr' ? run.hudFps : null;
    const fps = fpsReading(run);
    const unresponsive = run.targetLiveness?.status === 'unresponsive';
    const showEvidence = fps === null || fps === 0 || unresponsive || isObservedFps(run);
    const explainContext = showEvidence && !['target_ready_timeout', 'target_exited_early'].includes(run.effectiveFpsReason) &&
        (fps === 0 || unresponsive || ['custom_frame_report_missing', 'hud_ocr_target_unresponsive',
            'hud_ocr_frame_progress_unverified'].includes(run.effectiveFpsReason));
    const explainCpu = explainContext && Number.isFinite(run.cpuPercent);
    const frameFields = [[t('FPS measures'), fpsScopeLabel(run, t)]];
    if (hud) {
        frameFields.push([t('HUD sampling'), hudSampleCount(hud)]);
    } else if (Number.isFinite(run.effectiveFpsCount)) {
        const label = isObservedFps(run) ? 'Observed completed frames' :
            { custom: 'Reported completed frames', presentmon: 'Displayed frames' }[run.effectiveFpsMethod] || 'FPS sample count';
        frameFields.push([t(label), fmt(run.effectiveFpsCount, 0)]);
    }
    const frameWindow = measured(seconds(hud ? hud.windowMs : run.effectiveFpsWindowMs), 's', 2);
    if (frameWindow !== absent) frameFields.push([t(hud ? 'HUD measurement window' : 'FPS measurement window'), frameWindow]);
    if (showEvidence) content.append(fpsEvidence(run, fps, frameFields, explainContext, explainCpu));
    if (Object.hasOwn(run, 'frameTimeline')) content.append(measurementTimeline({
        repetition: run.repetition, peers,
        frames: run.frameTimeline, checks: run.probeChecks, durationMs: run.benchmarkTiming.durationMs,
        captureMs: run.imageUrl ? (run.capturePixelsReadAtMs ?? run.captureAtMs) : null,
        captureRead: Number.isFinite(run.capturePixelsReadAtMs), samples: run.series || [],
        processors: run.resourceLoad?.logicalProcessors || [], displayed: run.effectiveFpsMethod === 'presentmon',
        language: getLanguage(),
    }));
    if (Object.hasOwn(run, 'resourceLoad')) content.append(resourceEvidence(run));
    const fields = [
        [t('Computer'), computer(run)], [t('Recorded'), stamp(run.recordedUtc)],
        ...(Object.hasOwn(run, 'applicationId') ? [[t('Benchmark area'), benchmarkLabel(run.applicationId)]] : []),
        [t('Target'), targetName(run)], [t('Target version'), run.targetVersion || absent],
        [t('Benchmark period'), sprintName(run)],
        ...(run.benchmarkPeriod ? [[t('Period package'), run.benchmarkPeriod.bundleId]] : []),
        ...(run.benchmarkRetry ? [[t('Run type'), t('Selected retry')]] : []),
        [t('Scenario'), scenarioName(run)], [t('Scenario version'), run.scenarioVersion || absent],
        [t('Runtime version'), run.runtimeVersion || absent],
        [t('Time from launch to ready'), measured(seconds(run.readyMs), 's', 2)],
        [t('Process samples'), fmt(run.sampleCount, 0)], [t('Avg. RAM'), measured(run.ramMiB, 'MiB')],
        [t('Avg. RAM share'), measured(run.ramPercent, '%', 2)],
        ...(!showEvidence ? [
            [t('Measurement duration'), measured(seconds(run.durationMs), 's', 2)],
            [t('Run status'), t(statusNames[run.status] || run.status)],
            [t('Avg. CPU utilization'), Number.isFinite(run.cpuPercent) ? cpuPercent(run.cpuPercent) : absent],
            [t('FPS'), measuredFps(fps)], ...frameFields,
            ...(run.targetLiveness ? [[t('Target responsiveness'), livenessEvidence(run.targetLiveness)]] : []),
        ] : []),
        [t('Screen resolution'), dimensions(run.screen)],
        [t('Window client area'), dimensions(run.client)], [t('Content viewport'), dimensions(run.viewport)],
        [t('GPU preference'), t(preferences[run.requestedGpu] || run.requestedGpu || absent)],
        ...(run.renderGpuStatus ? [[t(run.targetKind === 'web' ? 'Chrome rendering GPU' : 'Rendering GPU'), run.renderGpu || t('Unverified')]] : []),
        [t('Observed GPU'), run.gpu || absent],
        [t('GPU status'), t(run.comparisonBlocker === 'gpu_mismatch' ? gpuStates.mismatch :
            run.renderGpuStatus === 'verified' ? gpuStates.verified : gpuStates[run.gpuStatus] || run.gpuStatus || absent)],
        ...(run.displayRefreshHz != null ? [[t('Display refresh rate'), measured(run.displayRefreshHz, 'Hz', 2)]] : []),
        ...(run.powerSource ? [[t('Power source'), t({ ac: 'AC power', battery: 'Battery', unknown: 'Unknown' }[run.powerSource])]] : []),
        ...(run.chromeEnergySaverPreference ? [[t('Chrome Energy Saver preference'), t('Disabled')]] : []),
    ];
    if (!showEvidence) {
        const gpuPeak = gpuPeakEvidence(run);
        if (gpuPeak) fields.push(gpuPeak);
    }
    if (run.frameTimes) {
        const times = run.frameTimes;
        if (Number.isInteger(times.sampleCount)) fields.push([t('Measured frame intervals'), fmt(times.sampleCount, 0)]);
        for (const [label, value, minimum] of [
            ['Typical frame interval (P50)', times.p50Ms, 1],
            ['95% of frame intervals at or below (P95)', times.p95Ms, 20],
            ['99% of frame intervals at or below (P99)', times.p99Ms, 100],
        ]) {
            if (Number.isFinite(value)) fields.push([t(label), measured(value, 'ms', 2)]);
            else if (Number.isInteger(times.sampleCount) && times.sampleCount < minimum) {
                fields.push([t(label), t('Requires {count} intervals', { count: minimum })]);
            }
        }
    }
    if (run.repetition) {
        const { seed, repetition, repetitions } = run.repetition;
        const stats = run.repetitionStatistics || {};
        fields.push([t('Comparison seed'), fmt(seed, 0)], [t('Repetition'), `${repetition} / ${repetitions}`],
            [t('Comparable FPS repetitions'), `${stats.count ?? 0} / ${repetitions}`],
            [t('Median FPS'), measuredFps(stats.median)],
            ...(stats.count === repetitions && Number.isFinite(stats.min) && Number.isFinite(stats.max)
                ? [[t('FPS range'), measuredFps(stats.min) + ' – ' + measuredFps(stats.max)]] : []),
            [t('Mean FPS'), measuredFps(stats.mean)],
            [t('Sample standard deviation'), measuredFps(stats.stddev)],
            [t('Coefficient of variation'), measured(stats.cv, '%', 2)]);
    }
    if (Array.isArray(run.activeGpuNames) && run.activeGpuNames.length > 1) {
        const adapters = element('ul', null, 'gpu-activity');
        for (const name of run.activeGpuNames) adapters.append(element('li', name));
        fields.push([t('GPUs with recorded 3D activity'), adapters]);
    }
    for (const [label, value] of [[t('CPU model'), run.cpuModel], [t('System RAM'), measured(gib(run.systemRamMiB, 1024), 'GiB', 2)], [t('Windows build'), run.windowsBuild]]) {
        if (value && value !== absent) fields.push([label, value]);
    }
    if (Array.isArray(run.memoryModules)) {
        const summary = element('div');
        if (run.memoryModules.length) {
            const modules = element('ul', null, 'memory-modules');
            for (const module of run.memoryModules) {
                const capacity = measured(gib(module.capacityBytes, 1073741824), 'GiB', 2);
                const speed = measured(module.configuredSpeedMHz, 'MHz', 0);
                modules.append(element('li', [capacity, speed].map(value => value === absent ? t('Unavailable') : value).join(' · ')));
            }
            summary.append(modules);
        }
        if (run.memoryModulesReason) summary.append(element('p', reasonText(run.memoryModulesReason), 'hint'));
        if (!summary.childNodes.length) summary.textContent = t('Unavailable');
        fields.push([t('Installed memory modules'), summary]);
    }
    content.append(detailGrid(fields));
    const missing = Object.entries(run.availability || {})
        .filter(([key, reason]) => reason && Object.hasOwn(metricNames, key) && !(showEvidence && key === 'capture'));
    if (missing.length) {
        const notes = element('section', null, 'stack');
        const list = element('ul', null, 'missing');
        for (const [key, reason] of missing) {
            list.append(element('li', t(metricNames[key] || key) + ' · ' + reasonText(reason)));
        }
        notes.append(element('h3', t('Measurement notes')), list);
        content.append(notes);
    }
    const { box, canvas } = processSamples(run, explainCpu);
    content.append(box);
    if (run.imageUrl) {
        const figure = element('figure');
        const image = element('img', null, 'preview-image');
        image.src = locationOf(run.imageUrl);
        image.alt = t('{computer} · {target} window', { computer: computer(run), target: targetName(run) });
        const full = link(t('Open full-size screenshot'), run.imageUrl, 'link-button');
        full.target = '_blank';
        full.rel = 'noopener';
        const caption = element('figcaption', screenshotTime(run), 'hint');
        figure.append(element('h3', t('Captured screenshot')), image);
        if (!showEvidence) figure.append(caption);
        figure.append(full);
        content.append(figure);
    }
    content.append(element('p', t('Run ID · {id}', { id: run.id }), 'hint'));
    return { content, canvas };
}

async function openDetails(path, managedRuns = null) {
    const pending = element('p', t('Loading run details…'), 'hint');
    pending.setAttribute('role', 'status');
    showDialog(t('Run details'), pending);
    try {
        const run = await api(path);
        if (!$('#dialog').open || !pending.isConnected) return;
        // Only request visible, comparable peers when timestamp access is granted.
        const candidates = comparableRepeats(run, managedRuns ? (run.repetitionPeers ?? managedRuns) : runs);
        const suffix = managedRuns ? '?manage=1' : '';
        const results = await Promise.allSettled(candidates.map(item => api('api/runs/' + encodeURIComponent(item.id) + suffix)));
        if (!$('#dialog').open || !pending.isConnected) return;
        const peers = results.filter(r => r.status === 'fulfilled').map(r => r.value);
        const { content, canvas } = makeDetails(run, comparableRepeats(run, [run, ...peers]));
        showDialog(computer(run) + ' · ' + scenarioName(run), content);
        if (canvas) {
            observedChart = canvas;
            chartObserver.observe(canvas);
        }
    } catch (error) {
        note(pending, error.status === 404 ? t('This run is not published or is no longer available.') : error.message, true);
    }
}

async function handleSessionFailure(error) {
    if (error.code === 'password_change_required') {
        passwordChange();
        return true;
    }
    if (error.status !== 401) return false;
    $('#dialog').close();
    await initialize();
    return true;
}

let activeRender;
async function render(message = '', refreshedCatalog = false) {
    if (!ready) return;
    activeRender?.abort();
    activeRender = new AbortController();
    const token = ++generation;
    releaseListener = null;
    const requested = window.location.hash.slice(1);
    const page = views.get(requested) || summaryView;
    const area = benchmarkArea;
    const enteringRunView = view !== page.key && (page.key === summaryView.key || page.key === inventory.key);
    view = page.key;
    if (view !== inventory.key) selectedRuns = null;
    areaControl.hidden = Boolean(page.global);
    if (view !== inventory.key) measurementFocus = '';
    if (requested && requested !== view) replaceRoute(pageUrl(view));
    document.title = 'Benchmark Studio · ' + t(page.label, {}, page.messages);
    $('#title').textContent = t(page.title, {}, page.messages);
    $('.brand').href = pageUrl(summaryView.key);
    for (const entry of document.querySelectorAll('[data-view]')) {
        entry.href = pageUrl(entry.dataset.view, entry.dataset.view === inventory.key ? preferredChart() : {});
        if (entry.dataset.view === view) entry.setAttribute('aria-current', 'page');
        else entry.removeAttribute('aria-current');
    }
    const local = (key, args) => t(key, args, page.messages);
    const closeDialog = () => { if ($('#dialog').open) $('#dialog').close(); };
    const isCurrent = () => token === generation && area === benchmarkArea && views.get(page.key) === page &&
        (window.location.hash.slice(1) || summaryView.key) === page.key;
    const areaParam = new URLSearchParams(location.search).get('context');
    if (!page.global && areaParam && !benchmarkAreas.has(areaParam)) {
        const notice = element('section', null, 'card stack');
        notice.setAttribute('role', 'alert');
        notice.append(element('p', t('This benchmark area is unavailable. Choose an area to view its measurements.')),
            action(t('Open shared scenarios'), () => navigateRoute(pageUrl(view, {}, sharedArea)), 'btn'));
        $('#view').removeAttribute('aria-busy');
        $('#view').replaceChildren(notice);
        return;
    }
    if (!page.global && loadedArea !== area) {
        $('#view').setAttribute('aria-busy', 'true');
        $('#view').replaceChildren(element('p', t('Loading measurements…'), 'placeholder'));
        if (!await loadAreaData() || !isCurrent()) return;
        refreshedCatalog = true;
    } else if (enteringRunView || (summaryIndex && !page.global && view !== summaryView.key)) {
        $('#view').replaceChildren(element('p', t('Loading measurements…'), 'placeholder'));
        if (!await loadRuns(isCurrent) || !isCurrent()) return;
    }
    await page.render({
        signal: activeRender.signal,
        container: $('#view'), element, glyph, action, link, note, api, sendFile, handleSessionFailure, openDetails,
        canUpload: views.has('upload'),
        specificApplication: isApplicationArea(area),
        showSummaryCaptures: area !== sharedArea,
        benchmarkLabel,
        areaApi: path => api(areaPath(path, area)),
        replaceRoute, pushRoute: pushSummaryRoute,
        summaryGallery, openScenario, summaryIndex, showUnavailableFilters,
        async loadSummaryRuns(id, version) {
            const query = new URLSearchParams({ limit: '500', scenario: id, scenarioVersion: version });
            const listing = await fetchRuns(areaPath('api/runs?' + query, area));
            if (!isCurrent()) return null;
            runs = listing.runs;
            return runs;
        },
        refreshBenchmarkAreas: loadBenchmarkAreas,
        measurementsUrl: id => pageUrl(inventory.key, {}, id ? 'app:' + id : sharedArea),
        runs, fetchRuns, computer, targetName, scenarioName, stamp, showDialog, closeDialog, isCurrent, fpsReading, fpsUnknown,
        fpsReasonText: fpsRowReasonText, fpsScopeHint, resourceAssessmentText,
        message, t: local, sprintName, periodDates, scenarios, viewMeasurements, scenarioMeasurements, bundleSize, refreshedCatalog,
        watchRelease(listener) {
            if (isCurrent()) releaseListener = listener;
        },
        updateCurrentPeriod(period) {
            if (isCurrent()) activePeriod = period ?? null;
        },
        async refreshScenarios() {
            await loadScenarios();
            return scenarios;
        },
        async refreshCatalog() {
            await Promise.all([loadScenarios(), loadTargets(), loadBenchmarkAreas()]);
            if (isCurrent() && !benchmarkAreas.has(area)) navigateRoute(pageUrl(view, {}, sharedArea));
        },
        refreshRelease: updateRelease,
        refreshDownloads: checkRelease,
        managedRelease: hasManagedRelease,
        async refresh(feedback) {
            const [loaded] = await Promise.all([loadRuns(isCurrent), loadScenarios(), loadTargets(), loadBenchmarkAreas()]);
            if (!loaded || !isCurrent()) return;
            if (!benchmarkAreas.has(area)) navigateRoute(pageUrl(view, {}, sharedArea), feedback);
            else await render(feedback);
        },
    });
    if (isCurrent()) {
        $('#view').removeAttribute('aria-busy');
        if (measurementFocus) {
            $(measurementFocus)?.focus();
            measurementFocus = '';
        }
    }
}

function handleRoute(message) {
    if (location.href === routeHref) return;
    routeHref = location.href;
    const areaChanged = ready && applyBenchmarkArea();
    const search = new URLSearchParams(location.search);
    const requested = location.hash.slice(1) || summaryView.key;
    if (requested === inventory.key) {
        currentPage = chartPage = 0;
    }
    restoreSummaryRoute(requested === summaryView.key ? search : null, areaChanged);
    if ($('#dialog').open) $('#dialog').close();
    render(message);
}

function navigateRoute(url, message) {
    if (url.href === location.href) return;
    history.pushState(null, '', url);
    handleRoute(message);
}

const menuToggle = $('#menu-toggle');
function setMenu(open) {
    menuToggle.setAttribute('aria-expanded', String(open));
    menuToggle.querySelector('[aria-hidden]').textContent = open ? '×' : '☰';
}
menuToggle.onclick = () => setMenu(menuToggle.getAttribute('aria-expanded') !== 'true');
$('#sidebar').addEventListener('keydown', event => {
    if (event.key === 'Escape' && menuToggle.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        menuToggle.focus();
    }
});
matchMedia('(max-width: 810px)').addEventListener('change', () => setMenu(false));
areaControl.addEventListener('change', event => navigateRoute(pageUrl(view, view === inventory.key ? chartQuery() : {}, event.target.value)));
document.addEventListener('click', event => {
    const anchor = event.target.closest('a[data-view], a.brand, a[data-dashboard-route]');
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (menuToggle.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        $('#main').focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }
    navigateRoute(new URL(anchor.href));
});
window.addEventListener('popstate', () => handleRoute());
window.addEventListener('hashchange', () => handleRoute());
window.addEventListener('focus', pollRelease);
document.addEventListener('visibilitychange', pollRelease);
window.setInterval(pollRelease, RELEASE_POLL_MS);
document.documentElement.lang = getLanguage();
updateLanguage();
initialize();
