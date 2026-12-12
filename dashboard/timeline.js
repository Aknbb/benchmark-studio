// The same module is embedded in the offline report and imported by the panel.
// The group fingerprint already includes the suite, benchmark settings, source and hardware.
// Only unique, eligible repetitions can contribute a lane.
export function comparableRepeats(current, runs) {
    const info = current.repetition;
    if (!info?.eligible || !info.group || info.repetitions !== 3 || ![1, 2, 3].includes(info.repetition) ||
        !current.frameTimeline?.complete || !current.frameTimeline.source) return [];
    const matches = runs.filter(r => r.repetition?.eligible && r.repetition.group === info.group);
    const unique = number => matches.filter(r => r.repetition.repetition === number).length === 1;
    if (!unique(info.repetition)) return [];
    return matches.filter(r => r.id !== current.id && r.repetition.repetition !== info.repetition &&
        [1, 2, 3].includes(r.repetition.repetition) && unique(r.repetition.repetition));
}

function frameIntervals(frames) {
    const times = frames?.frameMs || [];
    return times.slice(1).map((end, index) => ({ start: times[index], end, ms: end - times[index] }));
}

function windowStats(trace, from, to, threshold) {
    const { frames, gaps, samples } = trace;
    const overlap = (a, b) => Math.max(0, Math.min(to, b) - Math.max(from, a));
    const coverage = frames ? overlap(frames.startMs, frames.endMs) : 0;
    const events = (frames?.frameMs || []).filter(ms => ms >= from && (ms < to || ms === to && to === frames.endMs));
    const full = [];
    let long = 0, slowMs = 0, pairedMs = 0;
    for (const { start, end, ms } of gaps) {
        if (start >= from && end <= to) full.push(ms);
        const span = overlap(start, end);
        pairedMs += span;
        if (span && ms > threshold) {
            long++;
            slowMs += span;
        }
    }
    full.sort((a, b) => a - b);
    function average(read) {
        let total = 0, weight = 0;
        for (const sample of samples) {
            const value = read(sample);
            const span = overlap(sample.atMs - sample.intervalMs, sample.atMs);
            if (span > 0 && Number.isFinite(value) && value >= 0) {
                total += span * value;
                weight += span;
            }
        }
        return weight ? total / weight : null;
    }
    return {
        count: coverage ? events.length : null, fps: coverage ? 1000 * events.length / coverage : null,
        long: pairedMs ? long : null, share: pairedMs ? 100 * slowMs / pairedMs : null,
        longest: full.at(-1) ?? null,
        p95: full.length >= 20 ? full[Math.ceil(full.length * .95) - 1] : null,
        cpu: average(s => s.cpuPercent ?? s.targetCpuPercent), gpu: average(s => s.gpu3dPercent), ram: average(s => s.ramMiB),
    };
}

export function measurementTimeline({ repetition, peers = [], frames, checks, durationMs, captureMs, captureRead, samples = [], processors = [], displayed, language }) {
    const t = (en, tr) => language === 'tr' ? tr : en;
    const digits = new Intl.NumberFormat(language, { maximumFractionDigits: 3 });
    const seconds = ms => digits.format(ms / 1000) + ' s';
    const unknown = '—';
    const pct = n => Number.isFinite(n) ? new Intl.NumberFormat(language, {
        style: 'percent', maximumFractionDigits: 1,
    }).format(n / 100) : unknown;
    function node(tag, text, className) {
        const result = document.createElement(tag);
        if (text !== undefined) result.textContent = text;
        if (className) result.className = className;
        return result;
    }
    const section = node('section', undefined, 'measurement-timeline');
    section.append(node('h3', t('Frame and response timeline', 'Kare ve yanıt zaman çizelgesi')));
    const events = frames?.frameMs || [];
    const probes = checks || [];
    if ((!frames && !probes.length && !samples.some(s => s.intervalMs > 0 && Number.isFinite(s.atMs))) || !(durationMs > 0)) {
        section.append(node('p', t('This run has no timestamped frame or response checks.',
            'Bu koşuda zaman damgalı kare veya yanıt kontrolü kaydı yok.')));
        return section;
    }
    // Advance only across the contiguous part witnessed by the frame observer.
    // Two frames in the same millisecond remain distinct events.
    let gap = null;
    if (frames && frames.endMs > frames.startMs) {
        let previous = frames.startMs;
        function consider(end, followedByFrame) {
            if (!gap || end - previous > gap.end - gap.start) gap = { start: previous, end, followedByFrame };
            previous = end;
        }
        for (const frame of events) consider(frame, true);
        consider(frames.endMs, false);
    }
    if (gap) {
        const headline = node('p');
        headline.append(node('strong', t('Longest observed gap including window edges', 'Pencere sınırları dahil en uzun karesiz süre') +
            ' · ' + seconds(gap.end - gap.start)), ' (' + seconds(gap.start) + ' – ' + seconds(gap.end) + '). ');
        headline.append(gap.followedByFrame ? t('A frame was observed at the end of this gap.', 'Aralığın sonunda bir kare gözlendi.')
            : t('No later frame was observed within coverage.', 'Gözlem süresi bitene kadar başka kare görülmedi.'));
        section.append(headline);
    }
    if (frames && frames.endMs > frames.startMs) {
        const label = displayed ? t('Displayed frames', 'Ekrana sunulan kareler') : t('Completed frames', 'Tamamlanan kareler');
        const coverage = t('Frame observation', 'Kare gözlemi') + ' · ' + seconds(frames.startMs) + ' – ' + seconds(frames.endMs);
        section.append(node('p', coverage + ' · ' + label + ' ' + digits.format(events.length) + '. ' +
            (frames.complete ? '' : t('Frame observation was partial. Activity outside this interval is unknown.',
                'Kare gözlemi kısmi. Bu aralığın dışındaki kare hareketi bilinmiyor.'))));
        if (!frames.complete && frames.endMs < durationMs) {
            const tail = t('Time after frame observation ended', 'Kare izlemesi bittikten sonra geçen süre') +
                ' · ' + seconds(durationMs - frames.endMs) + '.';
            section.append(node('p', events.length ? t('Last observed frame', 'Gözlenen son kare') +
                ' · ' + seconds(events.at(-1)) + '. ' + tail : tail));
        }
    } else {
        section.append(node('p', t('Frame timestamps are unavailable. The longest frame gap is unknown.',
            'Kare zamanları kaydedilemedi. En uzun karesiz süre bilinmiyor.')));
    }
    const lastMiss = probes.findLastIndex(check => check.outcome === 'timeout');
    if (lastMiss >= 0) {
        const miss = probes[lastMiss];
        const reply = probes.slice(lastMiss + 1).find(check => check.outcome === 'response');
        const interval = seconds(miss.startMs) + ' – ' + seconds(miss.endMs);
        section.append(node('p', t('Last timed-out check', 'Zaman aşımına uğrayan son kontrol') + ' · ' + interval + '. ' +
            (reply ? t('The next observed reply arrived at ', 'Sonraki yanıtın gözlendiği an ') + seconds(reply.endMs) + '.'
                : t('A subsequent reply was not observed.', 'Sonraki kontrollerde yeniden yanıt gözlenmedi.'))));
        const recovery = node('details');
        recovery.append(node('summary', t('Timeouts and observed recoveries', 'Zaman aşımları ve yeniden alınan yanıtlar')));
        recovery.addEventListener('toggle', () => {
            if (!recovery.open || recovery.querySelector('table')) return;
            const table = node('table');
            const header = table.createTHead().insertRow();
            for (const text of [t('First delayed check', 'İlk geciken kontrol'), t('Last timeout', 'Son zaman aşımı'),
                t('First later reply', 'Sonraki ilk yanıt')]) {
                const th = node('th', text); th.scope = 'col'; header.append(th);
            }
            const body = table.createTBody();
            let first = null, last = null;
            function append(replyAt) {
                const row = body.insertRow();
                for (const value of [seconds(first), seconds(last),
                    replyAt === null ? t('Unobserved', 'Gözlenmedi') : seconds(replyAt)]) row.insertCell().textContent = value;
                first = null;
            }
            for (const p of probes) {
                if (p.outcome === 'timeout') { first ??= p.startMs; last = p.endMs; }
                else if (first !== null) append(p.endMs);
            }
            if (first !== null) append(null);
            recovery.append(table);
        });
        section.append(recovery);
    }
    const ns = 'http://www.w3.org/2000/svg';
    const width = 1000, height = 26;
    const x = ms => Math.min(width, Math.max(0, ms * width / durationMs));
    const position = ms => +x(ms).toFixed(3);
    const marker = Number.isFinite(captureMs) && captureMs >= 0 && captureMs <= durationMs ? captureMs : null;
    const plots = [];
    function addPath(svg, d, color, weight = 1.5) {
        if (!d) return;
        const path = document.createElementNS(ns, 'path');
        for (const [key, value] of Object.entries({ d, fill: 'none', stroke: color,
            'stroke-width': weight, 'vector-effect': 'non-scaling-stroke' })) path.setAttribute(key, value);
        svg.append(path);
    }
    function lane(label) {
        const row = node('div', undefined, 'time-lane');
        row.append(node('span', label));
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('aria-hidden', 'true');
        row.append(svg);
        section.append(row);
        plots.push(svg);
        return svg;
    }
    const captureColor = '#eab976';
    const traces = [{ frames, samples, repetition, active: true }];
    for (const peer of peers) {
        const other = peer.frameTimeline;
        if (other?.complete && other.source && other.source === frames?.source &&
            (peer.configuredDurationMs ?? peer.benchmarkTiming?.durationMs) === durationMs) {
            traces.push({ frames: other, samples: peer.resourceIntervals ?? peer.series ?? [], repetition: peer.repetition });
        }
    }
    traces.sort((a, b) => a.repetition.repetition - b.repetition.repetition);
    const controls = node('div', undefined, 'time-controls');
    function field(label, control) {
        const wrap = node('label', label);
        wrap.append(control);
        controls.append(wrap);
        return control;
    }
    function timeInput(label, ms) {
        const input = field(label, node('input'));
        input.type = 'number';
        input.min = '0';
        input.max = String(durationMs / 1000);
        input.step = '.001';
        input.value = String(ms / 1000);
        return input;
    }
    const fromInput = timeInput(t('Start (s)', 'Başlangıç (s)'), 0);
    const toInput = timeInput(t('End (s)', 'Bitiş (s)'), durationMs);
    const threshold = node('select');
    for (const ms of [33, 50, 100, 150, 200]) {
        const option = node('option', '> ' + ms + ' ms');
        option.value = String(ms);
        threshold.append(option);
    }
    threshold.value = '100';
    if (events.length > 1) field(t('Long gap', 'Uzun aralık'), threshold);
    const reset = node('button', t('Full range', 'Tüm süre'));
    reset.type = 'button';
    controls.append(reset);
    const summary = node('p', '', 'time-summary');
    summary.setAttribute('aria-live', 'polite');
    section.append(controls, node('p', t('Drag across any track to select a range. Click to inspect an instant.',
        'Aralık seçmek için bir satırda sürükleyin. Tek bir anı incelemek için tıklayın.'), 'time-caption'), summary);
    for (const trace of traces) {
        const label = traces.length === 1 ? t('Frames', 'Kareler') :
            t('Repeat ', 'Tekrar ') + trace.repetition.repetition + (trace.active ? t(' · selected', ' · seçili') : '');
        const plot = lane(label);
        trace.gaps = frameIntervals(trace.frames);
        if (trace.frames) {
            addPath(plot, 'M' + position(trace.frames.startMs) + ',22H' + position(trace.frames.endMs), '#76958c', 2);
            const pixels = new Set(trace.frames.frameMs.map(ms => Math.round(x(ms))));
            addPath(plot, [...pixels].map(px => 'M' + px + ',3V20').join(''), '#6cdbc0');
        }
        trace.marks = document.createElementNS(ns, 'g');
        plot.append(trace.marks);
        trace.text = node('div', undefined, 'time-stats');
        plot.parentNode.append(trace.text);
    }
    if (events.length > 1) {
        const help = node('details', undefined, 'time-help');
        help.append(node('summary', t('How to read long gaps', 'Uzun aralıklar nasıl yorumlanır?')),
            node('p', t('Orange marks show consecutive frame gaps above the threshold. Counts include gaps crossing a selection edge. The share uses only the time inside the selection between observed frames. P95 requires 20 full intervals. These are signs of possible stutter, not proof of a freeze.',
            'Turuncu çizgiler, art arda iki kare arasında eşiği aşan süreleri gösterir. Sınırı kesen aralıklar sayılır. Süre payı, seçimin içinde gözlenen kare çiftlerinin kapsadığı süreye göre hesaplanır. P95 için en az 20 tam aralık gerekir. Uzun aralık tek başına donma kanıtı değildir.')),
            node('p', t('FPS uses the observed part of the selection. Target CPU, GPU 3D and RAM are averaged by sample overlap. Missing values are omitted. The lower tracks belong to the selected run.',
            'FPS seçimin gözlenen kısmını kullanır. Hedef CPU, GPU 3D ve RAM ortalamaları örneklerin seçimle örtüşme süresine göre hesaplanır. Eksik değerler atlanır. Alt satırlar seçili koşuyu gösterir.')));
        section.append(help);
    }
    const probeLane = lane(t('Response checks', 'Yanıt kontrolleri'));
    for (const status of ['response', 'timeout']) {
        const path = probes.filter(p => p.outcome === status).map(p => {
            const start = position(p.startMs), end = position(p.endMs);
            return 'M' + start + ',14H' + end + 'M' + end + ',6V21';
        }).join('');
        addPath(probeLane, path, status === 'timeout' ? '#ff977f' : '#9ccef1', status === 'timeout' ? 3 : 1.5);
    }
    const counts = probes.reduce((n, p) => n + (p.outcome === 'timeout'), 0);
    section.append(node('p', t('Replies', 'Yanıtlar') + ' ' + (checks ? digits.format(probes.length - counts) : unknown) +
        ' · ' + t('Timeouts', 'Zaman aşımları') + ' ' + (checks ? digits.format(counts) : unknown), 'time-caption'));
    const choice = node('select');
    const choices = [['targetThreadPercent', t('Busiest target thread', 'En yoğun hedef iş parçacığı')],
        ['cpuPercent', t('Target CPU across processors', 'Tüm işlemcilerde hedef CPU yükü')],
        ...processors.map((id, i) => [String(i), t('Host CPU ', 'Sistem işlemcisi ') + id])];
    for (const [value, label] of choices) {
        const option = node('option', label);
        option.value = value;
        choice.append(option);
    }
    if (!samples.some(p => Number.isFinite(p.targetThreadPercent)) &&
        samples.some(p => Number.isFinite(p.cpuPercent ?? p.targetCpuPercent))) choice.value = 'cpuPercent';
    if (samples.length) {
        const selectLabel = node('label', t('CPU series', 'CPU serisi') + ' ');
        selectLabel.append(choice);
        section.append(selectLabel);
    }
    const intervals = samples.filter(p => Number.isFinite(p.atMs) && Number.isFinite(p.intervalMs) && p.intervalMs > 0)
        .map(p => ({ start: Math.max(0, p.atMs - p.intervalMs), end: Math.min(durationMs, p.atMs), sample: p }))
        .filter(p => p.end > p.start);
    const cpuValue = s => choice.value === 'cpuPercent' ? (s.cpuPercent ?? s.targetCpuPercent)
        : choice.value === 'targetThreadPercent' ? s.targetThreadPercent : s.cpuLogicalPercent?.[Number(choice.value)];
    const cpuLane = samples.length ? lane(t('CPU load · 0–100%', 'CPU yükü · %0–100')) : null;
    const gpuLane = samples.length ? lane(t('Target GPU 3D · 0–100%', 'Hedef GPU 3D · %0–100')) : null;
    function resourcePath(value) {
        return intervals.map(p => {
            const n = value(p.sample);
            if (!Number.isFinite(n) || n < 0 || n > 100) return '';
            const y = (height - 2 - n / 100 * (height - 4)).toFixed(2);
            return 'M' + position(p.start) + ',' + y + 'H' + position(p.end);
        }).join('');
    }
    if (samples.length) {
        addPath(cpuLane, resourcePath(cpuValue), '#87bff5', 2);
        addPath(gpuLane, resourcePath(s => s.gpu3dPercent), '#e2aeeb', 2);
    }
    const cursors = [];
    for (const plot of plots) {
        if (marker !== null) addPath(plot, 'M' + position(marker) + ',0V26', captureColor, 2);
        const cursor = document.createElementNS(ns, 'line');
        cursor.setAttribute('y1', '0');
        cursor.setAttribute('y2', height);
        cursor.setAttribute('stroke', 'currentColor');
        cursor.setAttribute('stroke-dasharray', '2 2');
        cursor.setAttribute('vector-effect', 'non-scaling-stroke');
        plot.append(cursor);
        cursors.push(cursor);
    }
    const axis = node('div', undefined, 'time-axis');
    for (const ms of [0, durationMs / 2, durationMs]) axis.append(node('span', seconds(ms)));
    section.append(axis);
    if (Number.isFinite(captureMs)) {
        const label = captureRead ? t('Screenshot pixels read', 'Ekran görüntüsünün okunduğu an')
            : t('Screenshot requested', 'Ekran görüntüsünün istendiği an');
        section.append(node('p', label + ' · ' + seconds(captureMs) +
            (marker === null ? ' · ' + t('Outside the measurement window', 'Ölçüm aralığının dışında') : ''), 'time-capture'));
    }
    const scrubber = node('input');
    scrubber.type = 'range';
    scrubber.min = '0';
    scrubber.max = String(durationMs);
    scrubber.step = '1';
    scrubber.value = String(Math.round(lastMiss >= 0 ? probes[lastMiss].endMs : gap ? (gap.start + gap.end) / 2 : durationMs / 2));
    const scrubberLabel = node('label', t('Inspect measurement time', 'Ölçüm anını incele'));
    scrubberLabel.append(scrubber);
    const readout = node('output');
    section.append(scrubberLabel, readout);
    function inspect() {
        const ms = Number(scrubber.value);
        for (const cursor of cursors) for (const edge of ['x1', 'x2']) cursor.setAttribute(edge, position(ms));
        scrubber.setAttribute('aria-valuetext', seconds(ms));
        const sample = intervals.find(p => p.start <= ms && (ms < p.end || ms === durationMs && ms === p.end))?.sample;
        const previous = events.findLast(frame => frame <= ms), next = events.find(frame => frame > ms);
        const probe = probes.find(p => p.startMs <= ms && ms <= p.endMs);
        const probeLabel = probe ? (probe.outcome === 'timeout' ? t('Timed out', 'Zaman aşımı') : t('Answered', 'Yanıtlandı')) : unknown;
        const items = [seconds(ms), t('Previous frame', 'Önceki kare') + ' ' + (previous === undefined ? unknown : seconds(previous)),
            t('Next frame', 'Sonraki kare') + ' ' + (next === undefined ? unknown : seconds(next)),
            t('Check', 'Kontrol') + ' ' + probeLabel];
        if (samples.length) items.push('CPU ' + pct(sample && cpuValue(sample)), 'GPU 3D ' + pct(sample?.gpu3dPercent));
        readout.textContent = items.join(' · ');
    }
    choice.addEventListener('change', () => {
        const savedCursor = cursors[plots.indexOf(cpuLane)];
        cpuLane.replaceChildren();
        addPath(cpuLane, resourcePath(cpuValue), '#87bff5', 2);
        if (marker !== null) addPath(cpuLane, 'M' + position(marker) + ',0V26', captureColor, 2);
        cpuLane.append(savedCursor, bands[plots.indexOf(cpuLane)]);
        inspect();
    });
    let from = 0, to = durationMs;
    const decimal = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
    const number = n => Number.isFinite(n) ? decimal.format(n) : unknown;
    const bands = plots.map(plot => {
        const band = document.createElementNS(ns, 'rect');
        band.setAttribute('height', height);
        band.setAttribute('class', 'time-band');
        plot.append(band);
        return band;
    });
    function paint(a, b) {
        fromInput.value = String(a / 1000);
        toInput.value = String(b / 1000);
        for (const band of bands) {
            band.setAttribute('x', position(a));
            band.setAttribute('width', a === 0 && b === durationMs ? 0 : position(b) - position(a));
        }
    }
    function selectRange(a, b) {
        if (a >= 0 && b <= durationMs && a < b) { from = a; to = b; }
        paint(from, to);
        reset.disabled = from === 0 && to === durationMs;
        let observed = 0, affected = 0;
        for (const trace of traces) {
            const s = windowStats(trace, from, to, +threshold.value);
            const items = [];
            if (trace.frames) {
                items.push(number(s.count) + t(' frames', ' kare'), number(s.fps) + ' FPS',
                    t('Long gaps ', 'Uzun aralık ') + number(s.long), t('Time share ', 'Süre payı ') + pct(s.share),
                    s.longest === null ? t('No complete frame pair', 'Tam kare çifti yok')
                        : t('Longest frame interval ', 'En uzun kare aralığı ') + number(s.longest) + ' ms',
                    'P95 ' + (s.p95 === null ? unknown : number(s.p95) + ' ms'));
            }
            if (s.long !== null) {
                observed++;
                if (s.long) affected++;
            }
            if (trace.samples.length) items.push('CPU ' + pct(s.cpu), 'GPU 3D ' + pct(s.gpu),
                'RAM ' + (s.ram === null ? unknown : number(s.ram) + ' MiB'));
            trace.text.textContent = items.join(' · ');
        }
        summary.textContent = seconds(from) + ' – ' + seconds(to) + (observed > 1 ?
            t(' · Repeats with long gaps in this range ', ' · Bu kesitte uzun aralık görülen tekrar ') + affected + '/' + observed : '');
    }
    function markGaps() {
        for (const trace of traces) {
            trace.marks.replaceChildren();
            const path = trace.gaps.filter(g => g.ms > +threshold.value)
                .map(g => 'M' + position(g.start) + ',13H' + position(g.end)).join('');
            addPath(trace.marks, path, '#ff9562', 5);
        }
        selectRange(from, to);
    }
    threshold.addEventListener('change', markGaps);
    reset.addEventListener('click', () => selectRange(0, durationMs));
    for (const input of [fromInput, toInput]) {
        input.addEventListener('change', () =>
            selectRange(Math.round(fromInput.valueAsNumber * 1000), Math.round(toInput.valueAsNumber * 1000)));
        input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
    }
    for (const plot of plots) {
        let anchor = null;
        function at(event) {
            const box = plot.getBoundingClientRect();
            return Math.max(0, Math.min(durationMs, Math.round((event.clientX - box.left) / box.width * durationMs)));
        }
        plot.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            plot.setPointerCapture(event.pointerId);
            anchor = { ms: at(event), x: event.clientX, id: event.pointerId };
        });
        plot.addEventListener('pointermove', event => {
            if (event.pointerId !== anchor?.id) return;
            const ms = at(event);
            paint(Math.min(ms, anchor.ms), Math.max(ms, anchor.ms));
        });
        plot.addEventListener('pointerup', event => {
            if (event.pointerId !== anchor?.id) return;
            const ms = at(event);
            if (Math.abs(event.clientX - anchor.x) >= 3) {
                selectRange(Math.min(ms, anchor.ms), Math.max(ms, anchor.ms));
            } else {
                paint(from, to);
                scrubber.value = String(ms);
                inspect();
            }
            anchor = null;
        });
        plot.addEventListener('lostpointercapture', () => { anchor = null; paint(from, to); });
    }
    markGaps();
    scrubber.addEventListener('input', inspect);
    inspect();
    return section;
}
