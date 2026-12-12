(() => {
    'use strict';

    const $ = selector => document.querySelector(selector);
    const { language: initialLanguage, runs, skipped } = JSON.parse($('#result-data').textContent);
    const metricOrder = ['fps', 'cpu', 'ram'];
    const metricConfig = {
        fps: { value: run => observedFps(run) ? null : fpsReading(run).fps, unit: 'FPS', scope: 'fpsScope' },
        cpu: { value: run => run.cpuPercent, unit: '%', scope: 'cpuScope' },
        ram: { value: run => divide(run.ramBytes, 1048576), unit: 'MiB', scope: 'ramScope' },
    };
    const resourceDiagnostics = new Set(['missingCustomReport', 'zeroCompletedFrames', 'zeroDisplayedFrames']);
    const resourceAssessments = {
        gpu_likely: { title: 'resourceGpuLikely', span: 'gpuLimitedMs' },
        cpu_likely: { title: 'resourceCpuLikely', span: 'cpuLimitedMs' },
        both_busy: { title: 'resourceBothBusy', span: 'bothBusyMs' },
        no_clear_limit: { title: 'resourceNoClearLimit' },
        near_refresh: { title: 'resourceNearRefresh' },
        unresponsive: { title: 'resourceUnresponsive' },
        no_frames: { title: 'resourceNoFrames' },
        insufficient_data: { title: 'resourceInsufficient' },
    };
    const pageSize = 12;
    const sortKeys = ['newest', 'oldest', 'fps-desc', 'fps-asc', 'cpu-desc', 'cpu-asc', 'ram-desc', 'ram-asc'];
    const recorded = new Map(runs.map(run => [run, Date.parse(run.recordedUtc)]));
    runs.sort(compareNewest);
    let language = initialLanguage === 'tr' ? 'tr' : 'en';
    let selected = runs[0];
    let page = 0;
    let chosenMetric = '';
    const filterKeys = ['benchmarkScope', 'computer', 'target', 'scenario', 'gpu'];
    const applicationNames = new Map(runs.filter(run => run.applicationId)
        .map(run => [run.applicationId, run.targetName || run.target]));
    const filterValues = Object.fromEntries(filterKeys.map(key => [key, new Set(runs.map(run => filterValue(run, key)).filter(Boolean))]));
    const reason = code => Object.hasOwn(descriptions, code) ? descriptions[code][language === 'tr' ? 1 : 0]
        : typeof code === 'string' && code ? t('frameNote', { code }) : t('earlier');
    const localized = value => Object.hasOwn(english, value) ? t(value) : value || t('unavailable');
    const requestedGpuLabel = run => run.requestedGpuId && run.gpuAdapters.filter(name => name === run.requestedGpu).length > 1
        ? run.requestedGpu + ' · ' + run.requestedGpuId : run.requestedGpu;
    const number = (value, digits = 2) => new Intl.NumberFormat(language, { maximumFractionDigits: digits }).format(value);
    const fpsText = value => value > 99999 || (value > 0 && value < .01)
        ? value.toLocaleString(language, { notation: 'scientific', maximumFractionDigits: 2 }) : number(value);
    const cpuPercent = value => new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 2 }).format(value / 100);
    const divide = (value, divisor) => Number.isFinite(value) ? value / divisor : null;
    const format = (value, unit = '', digits = 2) => Number.isFinite(value)
        ? (unit === 'FPS' ? fpsText(value) : number(value, digits)) + (unit ? ' ' + unit : '') : t('unavailable');
    const localizedUnit = unit => Object.hasOwn(english, unit) ? t(unit) : unit;
    const hudSampleCount = hud => t('hudSamples', { count: number(hud.count, 0), attempts: number(hud.attempts, 0) });
    const date = value => Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(language, {
        year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
    }).format(new Date(value)) : t('unavailable');
    const dimensions = ([width, height]) => width > 0 && height > 0
        ? number(width, 0) + ' × ' + number(height, 0) + ' px' : t('unavailable');

    function t(key, values = {}) {
        const dictionary = language === 'tr' ? turkish : english;
        return dictionary[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
    }

    function element(tag, value, className) {
        const node = document.createElement(tag);
        if (value !== undefined) node.textContent = value;
        if (className) node.className = className;
        return node;
    }

    function runTitle(run) {
        return localized(run.target) + ' · ' + localized(run.scenario);
    }

    function fpsReading(run) {
        return run.fps || { method: 'ocr', ...run.hud };
    }

    function observedFps(run) {
        const reading = fpsReading(run);
        return run.fpsDiagnostic === 'missingCustomReport' && reading.scope === 'observed_frame_lower_bound'
            && reading.fps > 0 ? reading : null;
    }

    function lowerBoundText(reading) {
        const lower = Math.floor(reading.count * 10_000_000 / reading.windowMs) / 10_000;
        return '≥ ' + number(lower, 4);
    }

    function observedCount(reading) {
        return t('observedFramesInWindow', { count: number(reading.count, 0), seconds: number(reading.windowMs / 1000, 3) });
    }

    function fpsSourceLabel(run) {
        const { method, source, version } = fpsReading(run);
        if (method === 'ocr') return t(method);
        return [t(method), method === 'custom' ? source : null, version].filter(Boolean).join(' · ');
    }

    function repetitionStatistics(run) {
        const matches = new Map();
        for (const item of runs) {
            if (!item.repetition?.eligible || item.repetition.group !== run.repetition.group) continue;
            const reading = fpsReading(item).fps;
            if (!Number.isFinite(reading)) continue;
            const { repetition } = item.repetition;
            const values = matches.get(repetition) || [];
            values.push(reading);
            matches.set(repetition, values);
        }
        const samples = [...matches.values()].filter(values => values.length === 1).map(([value]) => value).sort((a, b) => a - b);
        const count = samples.length;
        if (!count) return { count };
        const mean = samples.reduce((sum, value) => sum + value, 0) / count;
        const median = (samples[Math.floor((count - 1) / 2)] + samples[Math.floor(count / 2)]) / 2;
        const stddev = count > 1 ? Math.sqrt(samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (count - 1)) : null;
        return { count, mean, median, min: samples[0], max: samples[count - 1], stddev, cv: stddev !== null && mean > 0 ? 100 * stddev / mean : null };
    }

    function filterValue(run, key) {
        if (key === 'benchmarkScope') return run.applicationId ? 'app:' + run.applicationId : 'shared';
        if (key !== 'gpu') return run[key];
        const model = run.rendererGpu?.trim() || run.gpu?.trim();
        if (model) return 'model:' + model;
        const requested = run.requestedGpu?.trim();
        return requested ? 'requested:' + requested : 'unknown';
    }

    function filterLabel(key, value) {
        if (key === 'benchmarkScope') {
            if (value === 'shared') return t('sharedBenchmark');
            const id = value.slice('app:'.length);
            return t('specialScenarios', { name: applicationNames.get(id) || id });
        }
        if (key === 'gpu') {
            if (value === 'unknown') return t('unknownGpu');
            if (value.startsWith('requested:')) return t('requestedUnverified', { name: value.slice('requested:'.length) });
            return value.slice('model:'.length);
        }
        return key === 'computer' ? value : localized(value);
    }

    function runGpuLabel(run) {
        const key = filterValue(run, 'gpu');
        const label = filterLabel('gpu', key);
        const requested = requestedGpuLabel(run);
        if (key.startsWith('model:') && requested && requested !== label) {
            return [label, t('requestedGpu'), requested].join(' · ');
        }
        return label;
    }

    function compareReadings(left, right, descending) {
        if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
        if (!Number.isFinite(right)) return -1;
        return descending ? right - left : left - right;
    }

    function subMilliseconds(timestamp) {
        // Date.parse drops digits beyond milliseconds. Archived timestamps can carry nanoseconds.
        const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/i.exec(timestamp)?.[1] || '';
        return Number(fraction.slice(3, 9).padEnd(6, '0'));
    }

    function compareRecorded(left, right, descending) {
        const leftTime = recorded.get(left);
        const rightTime = recorded.get(right);
        return compareReadings(leftTime, rightTime, descending)
            || (Number.isFinite(leftTime) && compareReadings(subMilliseconds(left.recordedUtc), subMilliseconds(right.recordedUtc), descending))
            || left.id.localeCompare(right.id);
    }

    function compareNewest(left, right) {
        return compareRecorded(left, right, true);
    }

    function renderMetrics(run) {
        const cards = metricOrder.map(key => {
            const { unit, value, scope } = metricConfig[key];
            const card = element('article', undefined, 'metric-card ' + key);
            const current = value(run);
            const bound = key === 'fps' && observedFps(run);
            const readingValue = element('p', undefined, 'value');
            if (bound) {
                readingValue.append(lowerBoundText(bound) + ' ', element('span', 'FPS', 'unit'));
            } else if (Number.isFinite(current)) {
                if (key === 'cpu') readingValue.textContent = cpuPercent(current);
                else readingValue.append((key === 'fps' ? fpsText(current) : number(current)) + ' ', element('span', localizedUnit(unit), 'unit'));
            } else {
                readingValue.textContent = t(key === 'fps' ? 'unknown' : 'unavailable');
                readingValue.classList.add('unavailable');
            }
            card.append(element('h3', t(key)), readingValue);
            if (key === 'fps') {
                const reading = fpsReading(run);
                card.append(element('p', bound ? observedCount(bound) : fpsSourceLabel(run)));
                if (bound) card.append(element('p', t('observedFpsLabel')));
                else if (Number.isFinite(reading.count) && Number.isFinite(reading.attempts)) card.append(element('p', hudSampleCount(reading)));
                else if (Number.isFinite(reading.count)) card.append(element('p', t('frameCount', { count: number(reading.count, 0) })));
                if (!bound && Number.isFinite(reading.windowMs)) card.append(element('p', t('window', { value: format(divide(reading.windowMs, 1000), 's') })));
                if (!run.fpsDiagnostic && (reading.reason || !Number.isFinite(current))) {
                    card.append(element('p', reading.reason ? reason(reading.reason) : t(reading.method === 'ocr' ? 'noHudFps' : 'earlier'), 'reason'));
                }
            } else {
                card.append(element('p', t(scope)));
                card.append(element('p', t('samples', { count: number(run.sampleCount, 0) })));
                if (run[key + 'Reason']) card.append(element('p', reason(run[key + 'Reason']), 'reason'));
            }
            return card;
        });
        function timingCard(label, value) {
            const card = element('article', undefined, 'metric-card fps');
            card.append(element('h3', t(label)), element('p', value, 'value'));
            return card;
        }
        cards[0].firstChild.textContent = t('averageFps');
        if (run.repetition) {
            const stats = repetitionStatistics(run);
            const summary = stats.count === run.repetition.repetitions
                ? t('compareRange', { median: number(stats.median), low: number(stats.min), high: number(stats.max) })
                : t('comparableRepetitions') + ' · ' + stats.count + ' / ' + run.repetition.repetitions;
            cards[0].append(element('p', summary));
        }
        $('#metrics').replaceChildren(cards[0], timingCard('shortP95', format(fpsReading(run).frameTimes?.p95Ms, 'ms')),
            timingCard('shortReady', format(divide(run.readyMs, 1000), 's')), ...cards.slice(1));
    }

    function gpuEngineReading(peak) {
        return t('gpuEnginePeakReading', { percent: cpuPercent(peak.percent), count: number(peak.samples, 0) });
    }

    function renderDiagnostic(run) {
        const { fpsDiagnostic, targetLiveness, gpuEnginePeak } = run;
        const panel = $('#fps-diagnostic');
        panel.hidden = !fpsDiagnostic && !targetLiveness;
        if (panel.hidden) return;
        const unresponsive = targetLiveness?.status === 'unresponsive';
        const highlightUnresponsive = unresponsive && (!fpsDiagnostic || resourceDiagnostics.has(fpsDiagnostic));
        const title = highlightUnresponsive
            ? (targetLiveness.source === 'win32_window_message_pump' ? 'windowUnresponsive' : 'chromeUnresponsive')
            : fpsDiagnostic || 'targetResponsiveness';
        panel.classList.toggle('has-fps-diagnostic', Boolean(fpsDiagnostic) || unresponsive);
        $('#fps-diagnostic-title').textContent = t(title);
        const lines = [];
        if (fpsDiagnostic) lines.push(t(observedFps(run) ? 'observedFpsDetail' : fpsDiagnostic + 'Detail'));
        if (targetLiveness) {
            const { source, status, samples, unresponsiveSamples, reason: livenessReason } = targetLiveness;
            const message = { responsive: 'responsiveChecks', unresponsive: 'unresponsiveChecks' }[status] || 'unknownChecks';
            const reading = t(message, {
                count: number(samples, 0), unresponsive: number(unresponsiveSamples, 0),
            });
            lines.push(t(source) + ' · ' + reading + (livenessReason ? ' ' + t(livenessReason) : ''));
        } else if (fpsDiagnostic === 'missingCustomReport') {
            lines.push(t('missingResponseEvidence'));
        }
        if (resourceDiagnostics.has(fpsDiagnostic)) {
            if (Number.isFinite(run.cpuPercent)) {
                const count = run.logicalProcessors;
                const normalization = Number.isInteger(count) && count > 0
                    ? t('cpuOneProcessor', { count: number(count, 0), share: cpuPercent(100 / count) })
                    : t('cpuNormalization');
                lines.push(normalization + ' ' + t('cpuWaiting'));
            }
            if (!run.resourceLoad) lines.push(gpuEnginePeak ? t('gpuEnginePeak') + ' · ' + gpuEngineReading(gpuEnginePeak) + '.'
                : t('gpuEngineUnavailable'));
        }
        $('#fps-diagnostic-content').replaceChildren(...lines.map(line => element('p', line)));
    }

    function resourceTable(caption, columns, rows) {
        const table = element('table', undefined, 'resource-table');
        const head = element('thead');
        const titles = element('tr');
        for (const column of columns) {
            const cell = element('th', t(column));
            cell.scope = 'col';
            titles.append(cell);
        }
        head.append(titles);
        const body = element('tbody');
        for (const [label, ...values] of rows) {
            const row = element('tr');
            const title = element('th', label);
            title.scope = 'row';
            row.append(title, ...values.map(value => element('td', value ?? t('unavailable'), value == null ? 'unavailable' : '')));
            body.append(row);
        }
        table.append(element('caption', t(caption), 'sr'), head, body);
        return table;
    }

    function resourceDisclosure(label, ...children) {
        const block = element('details');
        block.append(element('summary', t(label)), ...children);
        return block;
    }

    function renderResourceLoad(run) {
        const region = $('#resource-load-content');
        const load = run.resourceLoad;
        if (!load) {
            region.replaceChildren(element('p', t('resourceLoadUnavailable'), 'evidence'));
            return;
        }
        const { assessment, summary, logicalProcessors } = load;
        const info = resourceAssessments[assessment] || resourceAssessments.insufficient_data;
        const time = ms => format(divide(ms, 1000), 's');
        const utilization = value => Number.isFinite(value) ? cpuPercent(value) : null;
        const stats = value => [
            utilization(value.meanPercent), utilization(value.peakPercent), t('resourceCoverage', {
                count: number(value.count, 0), duration: time(value.validMs),
            }),
        ];
        const columns = ['resourceMean', 'resourcePeak', 'resourceValidSamples'];
        const target = [
            [t('resourceThread'), ...stats(summary.targetThread)],
            [t('resourceGpu') + (run.rendererGpu && load.gpuAdapterLuid ? ' · ' + run.rendererGpu : ''), ...stats(summary.gpu3d)],
        ];
        const content = [
            element('p', t(info.title), 'assessment'),
            element('p', t(info.title + 'Detail', {
                span: time(summary[info.span]), paired: time(summary.pairedMs),
                cpu: time(summary.cpuLimitedMs), gpu: time(summary.gpuLimitedMs), both: time(summary.bothBusyMs),
            }), 'evidence'),
            element('p', t('resourcePairedCoverage', { count: number(summary.pairedSamples, 0), duration: time(summary.pairedMs) }), 'evidence'),
            resourceTable('resourceTargetMetrics', ['target', ...columns], target),
            element('p', t('resourceThreadScope'), 'evidence'),
            element('p', t('resourceGpuScope'), 'evidence'),
        ];
        if (info.span || assessment === 'no_clear_limit') {
            content.splice(2, 0, element('p', t('resourceCpuEvidenceScope') + ' ' + t('resourceLimitThreshold'), 'evidence'));
        }
        if (logicalProcessors.length) {
            const rows = logicalProcessors.map((id, i) => [id, ...stats(summary.logicalCpu[i])]);
            content.push(resourceDisclosure('resourceHostCpu', element('p', t('resourceHostScope'), 'evidence'),
                resourceTable('resourceHostCpu', ['resourceProcessor', ...columns], rows)));
        }
        if (run.resourceIntervals?.length) {
            const scroll = element('div', undefined, 'resource-timeline-scroll');
            scroll.tabIndex = 0;
            scroll.setAttribute('role', 'region');
            scroll.setAttribute('aria-label', t('resourceTimeline'));
            const timeline = resourceDisclosure('resourceTimeline');
            const columns = ['resourceAt', 'resourceInterval', 'resourceTotalCpu', 'resourceThread', 'resourceGpu'];
            const hasCores = logicalProcessors.length > 0;
            const renderTimeline = core => {
                const rows = run.resourceIntervals.map(sample => [time(sample.atMs), time(sample.intervalMs),
                    utilization(sample.targetCpuPercent), utilization(sample.targetThreadPercent), utilization(sample.gpu3dPercent),
                    ...(hasCores ? [utilization(sample.cpuLogicalPercent?.[core])] : []),
                ]);
                scroll.replaceChildren(resourceTable('resourceTimeline',
                    [...columns, ...(hasCores ? ['resourceCoreTimeline'] : [])], rows));
            };
            if (hasCores) {
                const control = element('label', undefined, 'resource-core-selection');
                const select = element('select');
                logicalProcessors.forEach((id, index) => select.add(new Option(id, index)));
                select.addEventListener('change', () => renderTimeline(Number(select.value)));
                control.append(element('span', t('resourceCoreSelection')), select);
                timeline.append(control);
            }
            renderTimeline(0);
            timeline.append(scroll);
            content.push(timeline);
        }
        region.replaceChildren(...content);
    }

    function renderFrameTimes(run) {
        const { frameTimes: times, method } = fpsReading(run);
        $('#frame-timing').hidden = !times;
        if (!times) return;
        const scope = t(method === 'presentmon' ? 'displayedIntervals' : 'completedIntervals');
        const count = times.sampleCount;
        $('#interval-source').textContent = Number.isInteger(count)
            ? scope + ' · ' + t('measuredIntervals', { count: number(count, 0) }) : scope;
        const entries = [];
        for (const [key, minimum] of [['p50Ms', 1], ['p95Ms', 20], ['p99Ms', 100]]) {
            let reading;
            if (Number.isFinite(times[key])) reading = format(times[key], 'ms');
            else if (Number.isInteger(count) && count < minimum) reading = t('intervalsRequired', { count: minimum });
            else continue;
            const entry = element('div');
            entry.append(element('dt', t(key)), element('dd', reading));
            entries.push(entry);
        }
        $('#intervals').replaceChildren(...entries);
    }

    function renderDevice(run) {
        const entries = [];
        function fact(key, value, wide = false) {
            const wrapper = element('div', undefined, wide ? 'wide' : '');
            const description = element('dd');
            if (value instanceof Node) description.append(value);
            else description.textContent = value || t('unavailable');
            wrapper.append(element('dt', t(key)), description);
            entries.push(wrapper);
        }
        fact('computer', run.computer);
        fact('cpuModel', run.cpuModel);
        fact('systemRam', format(divide(run.systemRamBytes, 1073741824), 'GiB'));
        fact('gpuPreference', localized(run.gpuPreference));
        if (run.requestedGpu) fact('requestedGpu', requestedGpuLabel(run));
        const preferenceStatus = run.requestedGpu ? run.requestedGpuStatus : run.gpuPreference !== 'default' && run.gpuStatus;
        if (run.gpuPreferenceReason || preferenceStatus) {
            fact('gpuVerification', [preferenceStatus && localized(preferenceStatus), run.gpuPreferenceReason && reason(run.gpuPreferenceReason)]
                .filter(Boolean).join(' · '), true);
        }
        if (run.rendererGpu || run.rendererGpuReason || run.requestedGpu) {
            fact('rendererGpu', run.rendererGpu || reason(run.rendererGpuReason), true);
        }
        const observed = [run.gpu, run.gpuReason && run.gpuReason !== run.gpuPreferenceReason && reason(run.gpuReason)]
            .filter(Boolean).join(' · ');
        fact('observedGpu', observed, true);
        if (run.gpuEnginePeak && !run.resourceLoad && !resourceDiagnostics.has(run.fpsDiagnostic)) {
            fact('gpuEnginePeak', gpuEngineReading(run.gpuEnginePeak), true);
        }
        const adapters = [...new Set(run.gpuAdapters)];
        if (adapters.length) fact('adapters', adapters.join(' · '), true);
        const modules = element('div');
        if (run.memoryModules.length) {
            const list = element('ul', undefined, 'module-list');
            for (const module of run.memoryModules) {
                list.append(element('li', format(divide(module.capacityBytes, 1073741824), 'GiB') +
                    ' · ' + format(module.configuredSpeedMHz, 'MHz', 0)));
            }
            modules.append(list);
        }
        if (run.memoryModulesReason || !run.memoryModules.length) modules.append(element('p', reason(run.memoryModulesReason)));
        fact('modules', modules, true);
        fact('screen', dimensions(run.screen));
        fact('client', dimensions(run.client));
        fact('viewport', dimensions(run.viewport));
        if (Number.isFinite(run.displayRefreshHz)) fact('displayRefresh', format(run.displayRefreshHz, 'Hz'));
        if (run.powerSource) fact('powerSource', localized(run.powerSource));
        if (run.chromeEnergySaverPreference === 'disabled') fact('energySaver', t('disabled'));
        fact('readyMs', format(divide(run.readyMs, 1000), 's'));
        fact('duration', format(divide(run.durationMs, 1000), 's'));
        for (const key of ['warmupMs', 'configuredDurationMs', 'configuredCaptureMs']) {
            if (Number.isFinite(run[key])) fact(key, format(divide(run[key], 1000), 's'));
        }
        fact('runtime', run.runtimeVersion);
        fact('processSamples', format(run.sampleCount, '', 0));
        fact('targetVersion', run.targetVersion);
        fact('scenarioVersion', run.scenarioVersion);
        fact('benchmarkScope', filterLabel('benchmarkScope', filterValue(run, 'benchmarkScope')));
        if (run.repetition) {
            const { seed, repetition, repetitions } = run.repetition;
            const stats = repetitionStatistics(run);
            fact('comparisonSeed', number(seed, 0));
            fact('repetition', `${repetition} / ${repetitions}`);
            fact('comparableRepetitions', `${stats.count} / ${repetitions}`);
            fact('fpsMedian', format(stats.median, 'FPS'));
            fact('fpsMean', format(stats.mean, 'FPS'));
            fact('fpsStddev', format(stats.stddev, 'FPS'));
            fact('fpsCv', format(stats.cv, '%'));
        }
        $('#device').replaceChildren(...entries);
    }

    function renderCapture(run) {
        const region = $('#capture');
        if (!run.capture || !/^[a-f0-9-]{36}\.png$/.test(run.capture)) {
            region.replaceChildren(element('p', reason(run.captureReason), 'capture-empty'));
            return;
        }
        const figure = element('figure');
        const button = element('button', undefined, 'capture-zoom');
        button.type = 'button';
        button.setAttribute('aria-label', t('zoom'));
        const image = element('img');
        image.src = 'captures/' + run.capture;
        image.alt = t('captureAlt', { target: runTitle(run), computer: run.computer || t('unavailable') });
        image.loading = 'lazy';
        image.addEventListener('error', () => {
            if (figure.isConnected) region.replaceChildren(element('p', t('failedImage'), 'capture-empty'));
        });
        button.addEventListener('click', () => {
            $('#large-image').src = image.src;
            $('#large-image').alt = image.alt;
            $('#full-capture').showModal();
        });
        button.append(image);
        const stamp = run.capturePixelsReadAtMs ?? run.captureAtMs;
        const time = Number.isFinite(stamp) ? t(Number.isFinite(run.capturePixelsReadAtMs) ? 'captureTime' : 'captureRequestTime',
            { time: format(stamp / 1000, 's') }) : t('captureTimeUnavailable');
        const caption = element('figcaption', t('captureCaption', { size: dimensions(run.captureDimensions), time }));
        if (resourceDiagnostics.has(run.fpsDiagnostic)) caption.append(element('p', t('captureLastFrame')));
        figure.append(button, caption);
        region.replaceChildren(figure);
    }

    function renderRun() {
        $('#run-label').textContent = t(selected === runs[0] ? 'latestRun' : 'selectedRun');
        $('#latest').hidden = selected === runs[0];
        $('#run-heading').textContent = runTitle(selected);
        $('#run-description').textContent = [
            selected.computer || t('unavailable'), date(selected.recordedUtc), localized(selected.status), runGpuLabel(selected),
        ].filter(Boolean).join(' · ');
        renderMetrics(selected);
        renderDiagnostic(selected);
        $('#measurement-timeline').replaceChildren(measurementTimeline({
            repetition: selected.repetition, peers: comparableRepeats(selected, runs),
            frames: selected.frameTimeline, checks: selected.probeChecks, durationMs: selected.configuredDurationMs,
            captureMs: selected.capture ? (selected.capturePixelsReadAtMs ?? selected.captureAtMs) : null,
            captureRead: Number.isFinite(selected.capturePixelsReadAtMs), samples: selected.resourceIntervals || [],
            processors: selected.resourceLoad?.logicalProcessors || [], displayed: selected.fps?.method === 'presentmon', language,
        }));
        renderResourceLoad(selected);
        renderFrameTimes(selected);
        renderDevice(selected);
        renderCapture(selected);
    }

    function selectRun(run) {
        selected = run;
        renderRun();
        renderHistory();
        $('#run-heading').focus();
    }

    function matchingRuns() {
        const active = filterKeys.map(key => [key, $('#' + key).value]).filter(([, value]) => value);
        const order = $('#sort').value;
        const matches = active.length ? runs.filter(run => active.every(([key, value]) => filterValue(run, key) === value)) : runs;
        if (order === 'newest') return matches;
        if (order === 'oldest') return [...matches].sort((left, right) => compareRecorded(left, right, false));
        const [metric, direction] = order.split('-');
        const { value } = metricConfig[metric];
        return [...matches].sort((left, right) => compareReadings(value(left), value(right), direction === 'desc')
            || compareNewest(left, right));
    }

    function renderHistory() {
        const matches = matchingRuns();
        const metric = chosenMetric || 'fps';
        $('#metric').value = metric;
        const isCpu = metric === 'cpu';
        const { value, unit: unitKey, scope } = metricConfig[metric];
        const unit = localizedUnit(unitKey);
        const total = Math.max(Math.ceil(matches.length / pageSize), 1);
        page = Math.min(page, total - 1);
        let valid = 0;
        let max = 0;
        for (const run of matches) {
            const reading = value(run);
            if (Number.isFinite(reading)) {
                max = Math.max(max, reading);
                valid++;
            }
        }
        const bounds = metric === 'fps' ? matches.filter(observedFps).length : 0;
        const coverage = t('measured', { valid: number(valid, 0), total: number(matches.length, 0) }) +
            (bounds ? ' · ' + t('lowerBoundRuns', { count: number(bounds, 0) }) : '');
        $('#chart-description').textContent = isCpu ? t(scope) + ' · ' + coverage + '. ' + t('cpuScale')
            : t(scope) + ' · ' + unit + ' · ' + coverage;
        const axis = $('#cpu-axis');
        axis.hidden = !isCpu || !matches.length;
        if (!axis.hidden) {
            axis.firstElementChild.replaceChildren(...[0, 25, 50, 75, 100].map(tick => element('span', cpuPercent(tick))));
        }
        const ceiling = isCpu ? 100 : max;
        const rows = matches.slice(page * pageSize, (page + 1) * pageSize).map(run => {
            const listItem = element('li');
            const button = element('button', undefined, 'chart-row ' + metric);
            button.type = 'button';
            if (run === selected) button.setAttribute('aria-current', 'true');
            const name = element('span', undefined, 'chart-name');
            const info = [filterLabel('benchmarkScope', filterValue(run, 'benchmarkScope')), run.computer || t('unavailable'), date(run.recordedUtc)];
            info.push(runGpuLabel(run));
            const bound = metric === 'fps' && observedFps(run);
            if (metric === 'fps') {
                const reading = fpsReading(run);
                info.push(bound ? observedCount(bound) : t(reading.method));
                if (Number.isFinite(reading.count) && Number.isFinite(reading.attempts)) info.push(hudSampleCount(reading));
                if (!Number.isFinite(reading.fps)) info.push(reading.reason ? reason(reading.reason) : t(reading.method === 'ocr' ? 'noHudFps' : 'earlier'));
            }
            name.append(element('strong', runTitle(run)), element('small', info.join(' · ')));
            const reading = value(run);
            const available = Number.isFinite(reading);
            const track = element('span', undefined, available ? 'chart-track' : 'chart-track missing');
            track.setAttribute('aria-hidden', 'true');
            if (available && ceiling > 0) {
                const bar = element('span', undefined, 'chart-bar');
                bar.style.width = (isCpu ? Math.min(100, reading) : 100 * (reading / ceiling)) + '%';
                track.append(bar);
            }
            const formatted = bound ? lowerBoundText(bound) + ' FPS' : metric === 'fps' && !available ? t('unknown')
                : isCpu && available ? cpuPercent(reading) : format(reading, unit);
            button.append(name, track, element('span', formatted, available || bound ? 'chart-value' : 'chart-value missing'));
            button.addEventListener('click', () => selectRun(run));
            listItem.append(button);
            return listItem;
        });
        $('#chart').replaceChildren(...rows);
        $('#no-matches').hidden = matches.length !== 0;
        $('#pagination').hidden = total < 2;
        $('#previous').disabled = page === 0;
        $('#next').disabled = page + 1 >= total;
        $('#page').textContent = t('page', { page: number(page + 1, 0), total: number(total, 0) });
    }

    function updateLanguage() {
        document.documentElement.lang = language;
        document.title = t('title') + ' · Benchmark Studio';
        $('#language').value = language;
        for (const node of document.querySelectorAll('[data-label]')) node.textContent = t(node.dataset.label);
        $('#pagination').setAttribute('aria-label', t('pageLabel'));
        $('#inventory-count').textContent = t(runs.length === 1 ? 'inventoryOne' : 'inventory', { count: number(runs.length, 0) });
        $('#skipped').hidden = !skipped;
        $('#skipped').textContent = t(skipped === 1 ? 'skippedOne' : 'skipped', { count: number(skipped, 0) });
        $('#results').hidden = !selected;
        $('#empty').hidden = Boolean(selected);
        if (!selected) return;
        $('#metric').replaceChildren(...metricOrder.map(key => new Option(t(key), key)));
        const sort = $('#sort');
        const previousSort = sort.value || 'newest';
        sort.replaceChildren(...sortKeys.map(key => new Option(t(key), key)));
        sort.value = previousSort;
        for (const key of filterKeys) {
            const control = $('#' + key);
            const previous = control.value;
            const options = [...filterValues[key]].map(value => new Option(filterLabel(key, value), value));
            options.sort((left, right) => left.text.localeCompare(right.text, language, { numeric: true }));
            const choices = document.createDocumentFragment();
            choices.append(new Option(t('any'), ''));
            for (const option of options) choices.append(option);
            control.replaceChildren(choices);
            control.value = previous;
        }
        renderRun();
        renderHistory();
    }

    $('#language').addEventListener('change', event => {
        language = event.target.value;
        updateLanguage();
    });
    $('#filters').addEventListener('reset', event => {
        event.preventDefault();
        for (const key of filterKeys) $('#' + key).value = '';
        page = 0;
        renderHistory();
    });
    for (const key of [...filterKeys, 'metric', 'sort']) {
        $('#' + key).addEventListener('change', () => {
            if (key === 'metric') chosenMetric = $('#metric').value;
            page = 0;
            renderHistory();
        });
    }
    function changePage(offset) {
        page += offset;
        renderHistory();
        const moved = $(offset > 0 ? '#next' : '#previous');
        if (moved.disabled) $('#pagination button:enabled').focus();
    }
    $('#previous').addEventListener('click', () => changePage(-1));
    $('#next').addEventListener('click', () => changePage(1));
    $('#latest').addEventListener('click', () => selectRun(runs[0]));
    $('#full-capture').addEventListener('close', () => $('#large-image').removeAttribute('src'));
    updateLanguage();
})();
