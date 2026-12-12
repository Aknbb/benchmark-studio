import { locale } from './i18n.js';

const messages = {
    'Computers': 'Bilgisayarlar',
    'Published runs': 'Yayımlanan koşular',
    'Latest run': 'Son koşu',
    'Specifications': 'Donanım özellikleri',
    'Specifications for {computer}': '{computer} donanım özellikleri',
    'View measurements for {computer}': '{computer} ölçümlerini görüntüle',
    'Hardware details are private.': 'Donanım ayrıntıları gizli.',
    'Hardware recorded': 'Donanım kayıt tarihi',
    'Some specifications were not reported.': 'Bazı donanım özellikleri bildirilmemiş.',
    'No hardware specifications were reported for this computer.': 'Bu bilgisayar için donanım özellikleri bildirilmemiş.',
    'Not reported': 'Bildirilmemiş',
    'Logical processors': 'Mantıksal işlemciler',
    'Graphics adapters': 'Grafik bağdaştırıcıları',
    'Windows version': 'Windows sürümü',
    'Monitor resolution': 'Monitör çözünürlüğü',
    'Capacity not reported': 'Kapasite bildirilmemiş',
    'Speed not reported': 'Hız bildirilmemiş',
    'Loading computers…': 'Bilgisayarlar yükleniyor…',
    'Could not load computers.': 'Bilgisayarlar yüklenemedi.',
    'No named computers have published runs.': 'Adı kayıtlı bilgisayarlar için yayımlanmış koşu yok.',
};

const memoryReasons = new Map([
    ['not_recorded', 'Not recorded in this archive.'],
    ['memory_modules_not_reported', 'Windows reported no memory modules.'],
    ['memory_module_inventory_unavailable', 'Windows could not report the memory inventory.'],
    ['memory_module_data_incomplete', 'Some module information is unavailable.'],
]);

const number = (value, maximumFractionDigits = 0) => value.toLocaleString(locale(), { maximumFractionDigits });
const inGiB = (value, unitsPerGiB, missing) => Number.isFinite(value)
    ? number(value / unitsPerGiB, 2) + ' GiB' : missing;

function definitionList(element, className, entries) {
    const list = element('dl', null, className);
    for (const [label, value] of entries) {
        const pair = element('div');
        const description = element('dd');
        description.append(value);
        pair.append(element('dt', label), description);
        list.append(pair);
    }
    return list;
}

function datetime({ element, stamp, t }, utc) {
    if (!utc || !Number.isFinite(Date.parse(utc))) return t('Not reported');
    const time = element('time', stamp(utc));
    time.dateTime = utc;
    return time;
}

function partsList(element, parts) {
    const list = element('ul', null, 'computer-parts');
    for (const part of parts) list.append(element('li', part));
    return list;
}

function memoryDetails({ element, t }, hardware) {
    const result = element('div', null, 'computer-memory');
    if (hardware.memoryModules.length) {
        const items = hardware.memoryModules.map(({ capacityBytes, configuredSpeedMHz }) => {
            const capacity = inGiB(capacityBytes, 1073741824, t('Capacity not reported'));
            const speed = Number.isFinite(configuredSpeedMHz) && configuredSpeedMHz > 0
                ? number(configuredSpeedMHz) + ' MHz' : t('Speed not reported');
            return capacity + ' · ' + speed;
        });
        result.append(partsList(element, items));
    }
    const reason = hardware.memoryModulesReason &&
        (memoryReasons.get(hardware.memoryModulesReason) || 'Some module information is unavailable.');
    if (reason) result.append(element('p', t(reason), 'hint'));
    if (!result.childNodes.length) result.textContent = t('Not reported');
    return result;
}

function specifications(context, computer) {
    const { element, t } = context;
    const hardware = computer.hardware;
    const details = element('details', null, 'computer-details');
    const toggle = element('summary', t('Specifications'));
    toggle.setAttribute('aria-label', t('Specifications for {computer}', { computer: computer.computerName }));
    const body = element('div', null, 'computer-specifications');
    details.append(toggle, body);

    if (hardware.coverage === 'unavailable') {
        body.append(element('p', t('No hardware specifications were reported for this computer.'), 'hint'));
        return details;
    }

    body.append(definitionList(element, 'computer-source', [[t('Hardware recorded'), datetime(context, hardware.recordedUtc)]]));
    if (hardware.coverage === 'partial') body.append(element('p', t('Some specifications were not reported.'), 'hint'));
    const missing = t('Not reported');
    const logical = Number.isFinite(hardware.logicalProcessors) && hardware.logicalProcessors > 0
        ? number(hardware.logicalProcessors) : missing;
    const monitor = hardware.monitor;
    const resolution = monitor ? monitor.width + ' × ' + monitor.height + ' px' : missing;
    const adapters = hardware.gpuAdapters.map(({ name, integrated }) => {
        if (integrated === true) return name + ' · ' + t('Integrated');
        if (integrated === false) return name + ' · ' + t('Discrete');
        return name;
    });
    const entries = [
        [t('CPU model'), hardware.cpuModel || missing],
        [t('Logical processors'), logical],
        [t('System RAM'), inGiB(hardware.systemRamMiB, 1024, missing)],
        [t('Installed memory modules'), memoryDetails(context, hardware)],
        [t('Graphics adapters'), adapters.length ? partsList(element, adapters) : missing],
        [t('Windows build'), hardware.windowsBuild || missing],
        [t('Monitor resolution'), resolution],
    ];
    if (hardware.windowsDisplayVersion) entries.splice(5, 0, [t('Windows version'), hardware.windowsDisplayVersion]);
    body.append(definitionList(element, 'computer-spec-grid', entries));
    return details;
}

function computerCard(context, computer) {
    const { element, action, t, viewMeasurements } = context;
    const { computerName, latestRecordedUtc, runCount, hardware } = computer;
    const card = element('article', null, 'card computer-card');
    const header = element('div', null, 'computer-card-head');
    const open = action(t('View measurements'), () => viewMeasurements(computerName));
    open.setAttribute('aria-label', t('View measurements for {computer}', { computer: computerName }));
    header.append(element('h2', computerName), definitionList(element, 'computer-activity', [
        [t('Published runs'), number(runCount)],
        [t('Latest run'), datetime(context, latestRecordedUtc)],
    ]), open);
    card.append(header);
    if (hardware) card.append(specifications(context, computer));
    const item = element('li');
    item.append(card);
    return item;
}

async function showComputers(context) {
    const { container, element, action, areaApi, isCurrent, t } = context;

    async function load(fromRetry = false) {
        if (!isCurrent()) return;
        const pending = element('p', t('Loading computers…'), 'placeholder');
        pending.setAttribute('role', 'status');
        container.replaceChildren(pending);
        let focusTarget;
        try {
            const { computers } = await areaApi('api/computers');
            if (!isCurrent()) return;
            if (!Array.isArray(computers)) throw new Error('Invalid computers response');
            if (!computers.length) {
                const empty = element('p', t('No named computers have published runs.'), 'placeholder');
                container.replaceChildren(empty);
                focusTarget = empty;
            } else {
                const list = element('ul', null, 'computers-list');
                list.setAttribute('role', 'list');
                for (const computer of computers) list.append(computerCard(context, computer));
                const policy = computers.every(computer => computer.hardware === null)
                    ? [element('p', t('Hardware details are private.'), 'computer-policy hint')] : [];
                container.replaceChildren(...policy, list);
                focusTarget = list.querySelector('h2');
            }
        } catch {
            if (!isCurrent()) return;
            const error = element('div', null, 'computer-error');
            const description = element('p', t('Could not load computers.'), 'error');
            description.setAttribute('role', 'alert');
            const retry = action(t('Retry'), () => load(true));
            error.append(description, retry);
            container.replaceChildren(error);
            focusTarget = retry;
        }
        if (fromRetry) {
            if (focusTarget.tabIndex < 0) focusTarget.tabIndex = -1;
            focusTarget.focus();
        }
    }

    await load();
}

export default {
    key: 'computers',
    label: 'Computers',
    title: 'Computers',
    messages,
    render: showComputers,
};
