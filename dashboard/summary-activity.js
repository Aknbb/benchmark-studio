import { locale } from './i18n.js';

export const activityMessages = {
    'Run activity': 'Koşu etkinliği',
    'Activity window': 'Etkinlik aralığı',
    '7 days': '7 gün',
    '30 days': '30 gün',
    'Window ends on the date of the latest matching run.': 'Aralık, filtrelere uyan son koşunun tarihinde biter.',
    'Daily counts': 'Günlük koşu sayıları',
    'Date (UTC)': 'Tarih (UTC)',
    'Runs': 'Koşular',
    'No matching runs to chart.': 'Grafikte gösterilecek eşleşen koşu yok.',
    'No recorded dates for matching runs.': 'Eşleşen koşuların kayıt tarihi yok.',
    '{date} · {runs}': '{date} · {runs}',
};

const dayMs = 86_400_000;
const svgNamespace = 'http://www.w3.org/2000/svg';

function countsByDay(matches) {
    const counts = new Map();
    let latest = -Infinity;
    for (const run of matches) {
        const time = Date.parse(run.recordedUtc);
        if (!Number.isFinite(time)) continue;
        const day = Math.floor(time / dayMs);
        counts.set(day, (counts.get(day) ?? 0) + 1);
        latest = Math.max(latest, day);
    }
    return { counts, latest };
}

function svgElement(tag, attributes = {}) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
}

function runCountTicks(peak) {
    const interval = Math.ceil(peak / 3);
    const magnitude = 10 ** Math.floor(Math.log10(interval));
    const step = [1, 2, 5, 10].map(factor => factor * magnitude).find(value => value >= interval);
    const steps = Math.ceil(peak / step);
    return Array.from({ length: steps + 1 }, (_, index) => (steps - index) * step);
}

function activityPlot({ element, t }, days, dates, numbers, shortDates) {
    const chart = element('div', null, 'summary-activity-plot');
    chart.setAttribute('aria-hidden', 'true');
    const labels = element('div', null, 'summary-activity-ticks');
    const ticks = runCountTicks(Math.max(...days.map(day => day.count)));
    const maximum = ticks[0];
    const slot = 10;
    const width = days.length * slot;
    const plot = svgElement('svg', { viewBox: `0 0 ${width} 100`, preserveAspectRatio: 'none' });

    for (const tick of ticks) {
        const y = 100 * (1 - tick / maximum);
        labels.append(element('span', numbers.format(tick)));
        plot.append(svgElement('line', { x1: 0, x2: width, y1: y, y2: y,
            class: tick === 0 ? 'summary-activity-gridline is-baseline' : 'summary-activity-gridline' }));
    }
    days.forEach(({ date, count }, index) => {
        const height = 100 * count / maximum;
        const latest = index === days.length - 1;
        const day = svgElement('g', { class: 'summary-activity-day' });
        const runs = t(count === 1 ? '{count} run' : '{count} runs', { count: numbers.format(count) });
        const title = svgElement('title');
        title.textContent = t('{date} · {runs}', { date: dates.format(date), runs });
        day.append(title, svgElement('rect', { x: index * slot, y: 0, width: slot, height: 100,
            class: 'summary-activity-hit' }));
        if (count > 0) {
            day.append(svgElement('rect', { x: index * slot + 2, y: 100 - height, width: 6, height, rx: .7,
                class: latest ? 'summary-activity-bar is-latest' : 'summary-activity-bar' }));
        }
        plot.append(day);
    });
    const axis = element('div', null, 'summary-activity-dates');
    for (const index of [0, Math.floor((days.length - 1) / 2), days.length - 1]) {
        axis.append(element('span', shortDates.format(days[index].date)));
    }
    chart.append(labels, plot, axis);
    return chart;
}

function dailyCounts({ element, t }, days, dates, numbers) {
    const details = element('details', null, 'summary-activity-details');
    const summary = element('summary', t('Daily counts'));
    summary.id = 'summary-activity-counts';
    const scroll = element('div', null, 'summary-activity-scroll');
    if (days.length > 7) {
        scroll.tabIndex = 0;
        scroll.setAttribute('role', 'region');
        scroll.setAttribute('aria-labelledby', summary.id);
    }
    const table = element('table');
    table.setAttribute('aria-labelledby', summary.id);
    const headings = table.createTHead().insertRow();
    for (const heading of ['Date (UTC)', 'Runs']) {
        const column = element('th', t(heading));
        column.scope = 'col';
        headings.append(column);
    }
    const body = table.createTBody();
    for (const { date, count } of days) {
        const row = body.insertRow();
        const label = element('th');
        label.scope = 'row';
        const time = element('time', dates.format(date));
        time.dateTime = date.toISOString().slice(0, 10);
        label.append(time);
        row.append(label, element('td', numbers.format(count)));
    }
    scroll.append(table);
    details.append(summary, scroll);
    return details;
}

export function runActivity(ctx, matches, windowDays, onWindowChange) {
    const { element, t } = ctx;
    const { counts, latest } = countsByDay(matches);
    const card = element('section', null, 'card summary-activity');
    card.id = 'summary-activity';
    const head = element('div', null, 'summary-activity-head');
    const title = element('h2', t('Run activity'));
    title.id = 'summary-activity-title';
    card.setAttribute('aria-labelledby', title.id);
    const windowSelect = element('select', null, 'summary-activity-window');
    windowSelect.setAttribute('aria-label', t('Activity window'));
    for (const [value, label] of [[7, '7 days'], [30, '30 days']]) {
        const option = element('option', t(label));
        option.value = value;
        windowSelect.append(option);
    }
    windowSelect.value = windowDays;
    windowSelect.disabled = !counts.size;
    head.append(title, windowSelect);
    card.append(head);

    if (!counts.size) {
        const empty = t(matches.length ? 'No recorded dates for matching runs.' : 'No matching runs to chart.');
        card.append(element('p', empty, 'summary-activity-empty'));
        return card;
    }

    const dates = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeZone: 'UTC' });
    const shortDates = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const numbers = new Intl.NumberFormat(locale());
    const range = element('p', null, 'summary-activity-range');
    const totalRuns = element('strong', null, 'summary-activity-total');
    const rangeDates = element('span', null, 'summary-activity-period');
    range.append(totalRuns, ' ', rangeDates);
    range.setAttribute('aria-live', 'polite');
    range.setAttribute('aria-atomic', 'true');
    const anchor = element('p', t('Window ends on the date of the latest matching run.'), 'summary-activity-anchor');
    anchor.id = 'summary-activity-anchor';
    windowSelect.setAttribute('aria-describedby', anchor.id);
    const body = element('div');
    let details;
    function renderWindow() {
        const first = latest - windowDays + 1;
        const days = Array.from({ length: windowDays }, (_, offset) => {
            const day = first + offset;
            return { date: new Date(day * dayMs), count: counts.get(day) ?? 0 };
        });
        const total = days.reduce((count, day) => count + day.count, 0);
        totalRuns.textContent = t(total === 1 ? '{count} run' : '{count} runs', { count: numbers.format(total) });
        rangeDates.textContent = dates.formatRange(days[0].date, days.at(-1).date) + ' · UTC';
        const updatedDetails = dailyCounts(ctx, days, dates, numbers);
        updatedDetails.open = details?.open ?? false;
        body.replaceChildren(activityPlot(ctx, days, dates, numbers, shortDates), updatedDetails);
        details = updatedDetails;
    }
    windowSelect.addEventListener('change', () => {
        windowDays = Number(windowSelect.value);
        renderWindow();
        onWindowChange(windowDays);
    });
    card.append(range, anchor, body);
    renderWindow();
    return card;
}
