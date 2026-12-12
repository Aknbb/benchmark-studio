const messages = {
    'Enter a positive wait up to 365 days, or choose Unlimited for no wait.': '365 güne kadar pozitif bir süre girin. Bekleme istemiyorsanız Sınırsız seçin.',
    'Unsaved changes': 'Kaydedilmemiş değişiklikler',
    'Discard drafts': 'Taslakları sil',
    'Discard all unsaved security changes?': 'Kaydedilmemiş tüm güvenlik değişiklikleri silinsin mi?',
    '{n} min left': '{n} dk kaldı',
    '{h} h {n} min left': '{h} sa {n} dk kaldı',
    'Jump to activity': 'Etkinliğe git',
    'Security': 'Güvenlik',
    'Result visibility': 'Sonuç görünürlüğü',
    'Show hardware details to visitors': 'Donanım ayrıntılarını ziyaretçilere göster',
    'Applies to computers with published runs.': 'Yayımlanmış koşusu olan bilgisayarlar için geçerlidir.',
    'Automatically publish client uploads': 'İstemci yüklemelerini otomatik yayımla',
    'Applies to new results accepted from the desktop client. When off, they stay private until an administrator publishes them.': 'Masaüstü istemcisinden kabul edilen yeni sonuçlar için geçerlidir. Kapalıyken sonuçlar yönetici yayımlayana kadar gizli kalır.',
    'Save changes': 'Değişiklikleri kaydet',
    'Changes saved.': 'Değişiklikler kaydedildi.',
    'Loading settings…': 'Ayarlar yükleniyor…',
    'Upload cooldown': 'Yükleme bekleme süresi',
    'Each sender has a separate wait per benchmark period and application. Shared benchmarks have their own wait.': 'Bekleme süresi her gönderici için test dönemine ve uygulamaya göre ayrı hesaplanır. Ortak testlerin kendi bekleme süresi vardır.',
    'Default wait': 'Varsayılan bekleme süresi',
    'Default wait is unlimited.': 'Varsayılan bekleme süresi sınırsız.',
    'Wait amount': 'Bekleme süresi değeri',
    'Time unit': 'Zaman birimi',
    'Days': 'Gün',
    'Hours': 'Saat',
    'Minutes': 'Dakika',
    'Seconds': 'Saniye',
    'Use a whole number between zero and 365 days. Zero allows unlimited uploads.': 'Sıfır ile 365 gün arasında bir tam sayı girin. Sıfır, sınırsız yüklemeye izin verir.',
    'Choose a wait greater than zero and no longer than 365 days.': 'Sıfırdan büyük ve en fazla 365 gün olan bir bekleme süresi seçin.',
    'Per-sender settings': 'Göndericiye özel ayarlar',
    'Sender': 'Gönderici',
    'User account': 'Kullanıcı hesabı',
    'Machine key': 'Makine anahtarı',
    '{name} · {kind}': '{name} · {kind}',
    'No upload senders are configured.': 'Yükleme için yapılandırılmış gönderici yok.',
    'Sender wait': 'Gönderici bekleme süresi',
    'Use default wait': 'Varsayılan beklemeyi kullan',
    'Unlimited': 'Sınırsız',
    'Custom wait': 'Özel bekleme süresi',
    'Save sender settings': 'Gönderici ayarlarını kaydet',
    'Last accepted upload': 'Son kabul edilen yükleme',
    'Active waits': 'Aktif beklemeler',
    'Available now': 'Şu anda yüklenebilir',
    'Outside benchmark periods': 'Sprint dışı',
    'Shared benchmark': 'Ortak test',
    'Reset wait': 'Beklemeyi sıfırla',
    'Resets all current waits for this sender and keeps upload history.': 'Bu göndericinin tüm beklemelerini sıfırlar ve yükleme geçmişini korur.',
    'Wait reset.': 'Bekleme sıfırlandı.',
    'Could not load upload cooldown settings.': 'Yükleme bekleme süresi ayarları alınamadı.',
    'Could not save upload cooldown settings.': 'Yükleme bekleme süresi ayarları kaydedilemedi.',
    'Security activity': 'Güvenlik etkinliği',
    'Event type': 'Olay türü',
    'All event types': 'Tüm olay türleri',
    'Outcome': 'Sonuç',
    'All outcomes': 'Tüm sonuçlar',
    'Unsuccessful': 'Başarısız',
    'Manual results use an account session. Automated submissions use a machine key.': 'Elle sonuç gönderimi hesap oturumu, otomatik gönderim makine anahtarı kullanır.',
    'Refresh activity': 'Etkinliği yenile',
    'Load older events': 'Eski olayları yükle',
    'Loading activity…': 'Etkinlik yükleniyor…',
    'No security events recorded yet.': 'Henüz kaydedilmiş güvenlik olayı yok.',
    'No events match these filters.': 'Filtrelerle eşleşen olay yok.',
    'Could not load security activity.': 'Güvenlik etkinliği yüklenemedi.',
    'Showing {count} events.': '{count} olay gösteriliyor.',
    'IP address': 'IP adresi',
    'Identity': 'Kimlik',
    'Unavailable': 'Kayıt yok',
    'Sign-in': 'Oturum açma',
    'Result submission · user account': 'Sonuç gönderimi · kullanıcı hesabı',
    'Result submission · machine key': 'Sonuç gönderimi · makine anahtarı',
    'Client bundle publication': 'İstemci paketi yayını',
    'Successful': 'Başarılı',
    'Rejected': 'Reddedildi',
    'Failed': 'Başarısız',
    'Signed in': 'Oturum açıldı',
    'Upload accepted': 'Yükleme kabul edildi',
    'Run already received': 'Koşu daha önce alınmış',
    'Client bundle published': 'İstemci paketi yayımlandı',
    'Client bundle already published': 'İstemci paketi zaten yayımlanmış',
    'Invalid client bundle': 'Geçersiz istemci paketi',
    'Scenario version conflict': 'Senaryo sürümü çakışıyor',
    'Client bundle upload already in progress': 'İstemci paketi yüklemesi zaten sürüyor',
    'Insufficient server storage': 'Sunucu depolama alanı yetersiz',
    'Client bundle upload timed out': 'İstemci paketi yüklemesi zaman aşımına uğradı',
    'Invalid credentials': 'Geçersiz kullanıcı adı veya parola',
    'Sign-in rate limit reached': 'Oturum açma denemesi sınırına ulaşıldı',
    'Sign-in required': 'Oturum açılması gerekiyor',
    'Access denied': 'Erişim reddedildi',
    'Initial password change required': 'İlk parolanın değiştirilmesi gerekiyor',
    'Missing or invalid machine credential': 'Makine anahtarı eksik veya geçersiz',
    'Request origin blocked': 'İstek kaynağı engellendi',
    'Invalid session security token': 'Geçersiz oturum güvenlik belirteci',
    'Uploads paused': 'Yüklemeler duraklatılmış',
    'Outside an upload window': 'Yükleme dönemi dışında',
    'Invalid result package': 'Geçersiz sonuç paketi',
    'Complete benchmark ZIP required': 'Tam test ZIP’i gerekiyor',
    'Run ID conflict': 'Koşu kimliği çakışıyor',
    'Authorization changed': 'Yetkilendirme değişti',
    'Upload queue full': 'Yükleme kuyruğu dolu',
    'Upload timed out': 'Yükleme zaman aşımına uğradı',
    'Upload cooldown active': 'Yükleme bekleme süresi devam ediyor',
    'Unsupported content type': 'Desteklenmeyen içerik türü',
    'Content length required': 'İçerik uzunluğu gerekli',
    'Request body too large': 'İstek gövdesi çok büyük',
    'Incomplete request': 'Eksik istek',
    'Invalid JSON': 'Geçersiz JSON',
    'Invalid host': 'Geçersiz sunucu adı',
    'Unsupported transfer encoding': 'Desteklenmeyen aktarım kodlaması',
    'Invalid request path': 'Geçersiz istek yolu',
    'Invalid request': 'Geçersiz istek',
    'Invalid operation': 'Geçersiz işlem',
    'Request interrupted': 'İstek kesildi',
    'Method not allowed': 'İstek yöntemi desteklenmiyor',
    'Server error': 'Sunucu hatası',
    'Pair a desktop client': 'Masaüstü istemcisini eşleştir',
    'On an allowed network, choose Send to dashboard in the desktop app. The first upload registers the computer automatically. Only use a code for manual pairing.': 'İzinli ağda masaüstü uygulamasından Dashboard’a gönder seçeneğini kullanın. Bilgisayar ilk gönderimde otomatik kaydolur. Kod yalnızca elle eşleştirme için gerekir.',
    'Give the workstation a name. Reuse its existing name to replace an active key and keep the upload wait.': 'Bilgisayara bir ad verin. Etkin anahtarı değiştirirken yükleme bekleme süresini korumak için mevcut adı kullanın.',
    'Workstation name': 'Bilgisayar adı',
    'Enter a workstation name. Spaces alone are not enough.': 'Bilgisayar adını girin. Yalnızca boşluk kullanamazsınız.',
    'Create pairing code': 'Eşleştirme kodu oluştur',
    'Pairing code': 'Eşleştirme kodu',
    'Register this code on the workstation with send-result.ps1 -Root . -PairCodeFromStdin. It can be used once within 10 minutes.': 'Bu kodu iş istasyonunda send-result.ps1 -Root . -PairCodeFromStdin komutuyla kaydedin. Kod 10 dakika içinde bir kez kullanılabilir.',
    'Copy code': 'Kodu kopyala',
    'Code copied.': 'Kod kopyalandı.',
    'Press Ctrl+C to copy the selected code.': 'Seçili kodu kopyalamak için Ctrl+C tuşlarına basın.',
    'The code expired. Create a new one to continue.': 'Kodun süresi doldu. Devam etmek için yeni bir kod oluşturun.',
    'Use HTTPS to pair with a remote dashboard.': 'Uzak panelle eşleştirmek için HTTPS kullanın.',
    'Could not create a code. Check the workstation name or ask the administrator to review its key.': 'Kod oluşturulamadı. Bilgisayar adını kontrol edin veya yöneticiden anahtarı incelemesini isteyin.',
};

const actions = new Map([
    ['login', 'Sign-in'], ['manual_upload', 'Result submission · user account'], ['machine_upload', 'Result submission · machine key'],
    ['client_bundle', 'Client bundle publication'],
]);

const reasons = new Map([
    ['signed_in', 'Signed in'], ['upload_accepted', 'Upload accepted'], ['duplicate_upload', 'Run already received'],
    ['bundle_published', 'Client bundle published'], ['bundle_unchanged', 'Client bundle already published'],
    ['client_bundle_invalid', 'Invalid client bundle'],
    ['scenario_version_conflict', 'Scenario version conflict'],
    ['bundle_upload_busy', 'Client bundle upload already in progress'],
    ['bundle_storage_full', 'Insufficient server storage'],
    ['bundle_upload_timeout', 'Client bundle upload timed out'],
    ['invalid_credentials', 'Invalid credentials'], ['rate_limited', 'Sign-in rate limit reached'],
    ['login_required', 'Sign-in required'], ['forbidden', 'Access denied'],
    ['password_change_required', 'Initial password change required'],
    ['machine_authorization_required', 'Missing or invalid machine credential'],
    ['origin', 'Request origin blocked'], ['csrf', 'Invalid session security token'],
    ['uploads_closed', 'Uploads paused'], ['outside_upload_window', 'Outside an upload window'],
    ['invalid_package', 'Invalid result package'], ['suite_archive_required', 'Complete benchmark ZIP required'], ['run_conflict', 'Run ID conflict'],
    ['authorization_changed', 'Authorization changed'], ['upload_busy', 'Upload queue full'], ['upload_timeout', 'Upload timed out'],
    ['upload_cooldown', 'Upload cooldown active'],
    ['content_type', 'Unsupported content type'], ['length_required', 'Content length required'],
    ['too_large', 'Request body too large'], ['incomplete_request', 'Incomplete request'],
    ['invalid_json', 'Invalid JSON'], ['invalid_host', 'Invalid host'], ['transfer_encoding', 'Unsupported transfer encoding'],
    ['invalid_path', 'Invalid request path'], ['invalid_request', 'Invalid request'], ['invalid_operation', 'Invalid operation'],
    ['request_interrupted', 'Request interrupted'], ['unsupported_method', 'Method not allowed'], ['server_error', 'Server error'],
]);

function eventRow(event, formatter, { element, t }) {
    const row = element('li', null, 'security-event');
    const name = element('div');
    const timestamp = new Date(event.at);
    name.append(element('strong', t(actions.get(event.action) ?? event.action)));
    if (Number.isFinite(timestamp.getTime())) {
        const time = element('time', formatter.format(timestamp) + ' UTC', 'security-event-label');
        time.dateTime = event.at;
        name.append(time);
    }

    function field(label, value) {
        const block = element('div');
        block.append(element('small', t(label), 'security-event-label'), element('span', value || t('Unavailable')));
        return block;
    }

    const successful = event.outcome === 'success';
    const result = successful ? 'Successful' : event.status >= 400 && event.status < 500 ? 'Rejected' : 'Failed';
    const outcome = element('div');
    const summary = element('div', null, 'security-event-outcome');
    summary.append(element('span', t(result), successful ? 'pill live' : 'pill paused'));
    if (event.status) summary.append(element('small', 'HTTP ' + event.status, 'security-event-label'));
    outcome.append(summary, element('span', t(reasons.get(event.code) ?? event.code), 'security-event-label'));
    row.append(name, outcome, field('Identity', event.actor), field('IP address', event.ip));
    return row;
}

async function showActivity(panel, context) {
    const { api, element, action, t, note, isCurrent, handleSessionFailure } = context;
    const formatter = new Intl.DateTimeFormat(document.documentElement.lang, {
        timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'medium',
    });
    panel.setAttribute('aria-labelledby', 'security-activity-title');
    const heading = element('h2', t('Security activity'));
    heading.id = 'security-activity-title';
    const header = element('div', null, 'card-head security-activity-head');
    const latest = action(t('Refresh activity'), () => load(null));
    const older = action(t('Load older events'), () => load(before));
    const filters = element('div', null, 'security-filters');
    const type = filter('Event type', 'All event types', actions);
    const outcome = filter('Outcome', 'All outcomes', [['success', 'Successful'], ['failure', 'Unsuccessful']]);
    type.value = activityFilters.type;
    outcome.value = activityFilters.outcome;
    const status = element('p', null, 'security-activity-status hint');
    status.setAttribute('role', 'status');
    const entries = element('ol', null, 'security-events');
    entries.setAttribute('role', 'list');
    const footer = element('div', null, 'pagination');
    footer.hidden = true;
    footer.append(older);
    header.append(heading, latest);
    const channelNote = element('p', t('Manual results use an account session. Automated submissions use a machine key.'), 'hint security-channel-note');
    panel.append(header, filters, channelNote, status, entries, footer);
    let before = null;
    let request = 0;

    function filter(label, all, choices) {
        const control = element('select');
        control.append(new Option(t(all), ''));
        for (const [value, caption] of choices) control.append(new Option(t(caption), value));
        const wrapper = element('label', t(label));
        wrapper.append(control);
        filters.append(wrapper);
        control.onchange = () => {
            activityFilters = { type: type.value, outcome: outcome.value };
            entries.replaceChildren();
            before = null;
            footer.hidden = true;
            load(null, true);
        };
        return control;
    }

    async function load(cursor, replacePending = false) {
        if (!isCurrent() || (!replacePending && entries.getAttribute('aria-busy') === 'true')) return;
        const token = ++request;
        const active = () => isCurrent() && token === request;
        const params = new URLSearchParams();
        if (type.value) params.set('action', type.value);
        if (outcome.value) params.set('outcome', outcome.value);
        if (cursor !== null) params.set('before', cursor);
        const path = 'api/admin/security/events' + (params.size ? '?' + params : '');
        for (const button of [latest, older]) button.setAttribute('aria-disabled', 'true');
        entries.setAttribute('aria-busy', 'true');
        status.classList.toggle('sr', entries.childElementCount > 0);
        note(status, t('Loading activity…'));
        try {
            const { events, nextBefore } = await api(path);
            if (!active()) return;
            const rows = events.map(event => eventRow(event, formatter, context));
            if (cursor === null) entries.replaceChildren(...rows);
            else entries.append(...rows);
            before = nextBefore;
            if (cursor !== null && document.activeElement === older && rows.length) {
                rows[0].tabIndex = -1;
                rows[0].focus();
            } else if (before === null && document.activeElement === older) {
                latest.focus();
            }
            footer.hidden = before === null;
            const count = entries.childElementCount;
            status.classList.toggle('sr', count > 0);
            note(status, count ? t('Showing {count} events.', { count }) : t(type.value || outcome.value
                ? 'No events match these filters.' : 'No security events recorded yet.'));
        } catch (error) {
            if (!active() || await handleSessionFailure(error) || !active()) return;
            status.classList.remove('sr');
            note(status, t('Could not load security activity.'), true);
        } finally {
            if (active()) {
                for (const button of [latest, older]) button.removeAttribute('aria-disabled');
                entries.removeAttribute('aria-busy');
            }
        }
    }
    await load(null);
}

// Limited to the current signed-in session. Pairing codes never enter drafts.
const drafts = new Map();
let activityFilters = { type: '', outcome: '' };
let selectedSender;
function confirmLeave(event) {
    event.preventDefault();
    event.returnValue = true;
}
function resetDrafts() {
    drafts.clear();
    selectedSender = undefined;
    window.removeEventListener('beforeunload', confirmLeave);
}
function remember(key, value) {
    if (value == null) drafts.delete(key);
    else drafts.set(key, value);
    if (drafts.size) window.addEventListener('beforeunload', confirmLeave);
    else window.removeEventListener('beforeunload', confirmLeave);
    const indicator = document.querySelector('#security-pending');
    if (indicator) indicator.hidden = !drafts.size;
}

async function showPolicy(panel, context) {
    const { element, action, api, t, note, handleSessionFailure, isCurrent } = context;
    panel.replaceChildren(element('p', t('Loading settings…'), 'placeholder'));
    let settings;
    try {
        settings = await api('api/admin/security');
    } catch (error) {
        if (!isCurrent() || await handleSessionFailure(error) || !isCurrent()) return;
        const failure = element('div', null, 'stack');
        failure.append(element('p', error.message, 'error'), action(t('Retry'), () => showPolicy(panel, context)));
        panel.replaceChildren(failure);
        return;
    }
    if (!isCurrent()) return;
    const form = element('form', null, 'card setting-card');
    const heading = element('h2', t('Result visibility'));
    heading.id = 'result-visibility-title';
    form.setAttribute('aria-labelledby', heading.id);
    form.append(heading);
    const row = element('div', null, 'setting-actions');
    const submit = element('button', t('Save changes'), 'btn accent');
    submit.type = 'submit';
    submit.disabled = true;
    const feedback = feedbackLine(element);
    row.append(submit, feedback);
    let lastChanged;
    const choices = [
        ['publicHardware', 'Show hardware details to visitors', 'hardware-policy-scope',
            'Applies to computers with published runs.'],
        ['autoPublishMachineRuns', 'Automatically publish client uploads', 'client-publication-scope',
            'Applies to new results accepted from the desktop client. When off, they stay private until an administrator publishes them.'],
    ].map(([key, caption, helpId, helpText]) => {
        const label = element('label', null, 'setting-choice');
        const toggle = element('input');
        toggle.type = 'checkbox';
        toggle.checked = drafts.get('visibility')?.[key] ?? settings[key];
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-describedby', helpId);
        const help = element('p', t(helpText), 'hint');
        help.id = helpId;
        label.append(toggle, element('strong', t(caption)));
        form.append(label, help);
        toggle.onchange = () => {
            lastChanged = toggle;
            trackChanges();
            note(feedback, '');
        };
        return [key, toggle];
    });
    form.append(row);
    function trackChanges() {
        const changes = changedChoices();
        submit.disabled = !changes.length;
        form.classList.toggle('pending-change', !!changes.length);
        remember('visibility', changes.length ? Object.fromEntries(changes.map(([key, input]) => [key, input.checked])) : null);
    }
    trackChanges();

    function changedChoices() {
        return choices.filter(([key, toggle]) => toggle.checked !== settings[key]);
    }

    form.onsubmit = async event => {
        event.preventDefault();
        if (!isCurrent() || submit.disabled) return;
        const changes = Object.fromEntries(changedChoices().map(([key, toggle]) => [key, toggle.checked]));
        submit.disabled = true;
        for (const [, toggle] of choices) toggle.disabled = true;
        try {
            settings = await api('api/admin/security', 'POST', changes);
            if (!isCurrent()) return;
            for (const [key, toggle] of choices) toggle.checked = settings[key];
            trackChanges();
            note(feedback, t('Changes saved.'));
        } catch (error) {
            if (isCurrent() && !await handleSessionFailure(error) && isCurrent()) note(feedback, error.message, true);
        } finally {
            if (isCurrent()) {
                for (const [, toggle] of choices) toggle.disabled = false;
                submit.disabled = !changedChoices().length;
                lastChanged?.focus();
            }
        }
    };
    panel.replaceChildren(form);
}

const cooldownPath = 'api/admin/upload-cooldown';
const maxCooldown = 365 * 24 * 60 * 60;
const cooldownUnits = [['Days', 86400], ['Hours', 3600], ['Minutes', 60], ['Seconds', 1]];

function durationField(context, heading, changed) {
    const { element, t } = context;
    const fields = element('div', null, 'cooldown-duration');
    const amountLabel = element('label', t(heading));
    const amount = element('input');
    Object.assign(amount, { type: 'number', min: '0', step: '1', required: true });
    amountLabel.append(amount);
    const unitLabel = element('label', t('Time unit'));
    const unit = element('select');
    unit.setAttribute('aria-label', t('Time unit'));
    for (const [label, size] of cooldownUnits) unit.append(new Option(t(label), String(size)));
    unitLabel.append(unit);
    fields.append(amountLabel, unitLabel);
    amount.oninput = unit.onchange = changed;
    return {
        fields, amount,
        read: () => ({ amount: amount.value, unit: unit.value }),
        restore(value) { amount.value = value.amount; unit.value = value.unit; },
        value: () => amount.valueAsNumber * Number(unit.value),
        set(seconds) {
            const [, size] = (seconds && cooldownUnits.find(([, step]) => seconds % step === 0)) || cooldownUnits[1];
            amount.value = String(seconds / size);
            unit.value = String(size);
        },
        disable(disabled) { amount.disabled = unit.disabled = disabled; },
    };
}

function feedbackLine(element) {
    const feedback = element('p');
    feedback.hidden = true;
    feedback.setAttribute('role', 'status');
    return feedback;
}

function inputError(input, feedback, message, note) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', feedback.id);
    note(feedback, message, true);
    input.focus();
}

function clearFeedback(input, feedback, note) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
    note(feedback, '');
}

async function showCooldown(panel, context) {
    const { element, action, api, t, note, handleSessionFailure, isCurrent } = context;
    panel.replaceChildren(element('p', t('Loading settings…'), 'placeholder'));
    let settings;
    try {
        settings = await api(cooldownPath);
    } catch (error) {
        if (!isCurrent() || await handleSessionFailure(error) || !isCurrent()) return;
        panel.replaceChildren(element('p', t('Could not load upload cooldown settings.'), 'error'),
            action(t('Retry'), () => showCooldown(panel, context)));
        return;
    }
    if (!isCurrent()) return;

    const heading = element('h2', t('Upload cooldown'));
    heading.id = 'upload-cooldown-title';
    panel.setAttribute('aria-labelledby', heading.id);
    const help = element('p', t('Each sender has a separate wait per benchmark period and application. Shared benchmarks have their own wait.'), 'hint');
    const defaultForm = element('form', null, 'cooldown-form');
    const defaultDuration = durationField(context, 'Default wait', () => {
        clearFeedback(defaultDuration.amount, defaultFeedback, note);
        update();
    });
    const defaultHelp = element('p', t('Use a whole number between zero and 365 days. Zero allows unlimited uploads.'), 'hint');
    const defaultButton = element('button', t('Save changes'), 'btn accent');
    defaultButton.type = 'submit';
    const defaultFeedback = feedbackLine(element);
    defaultFeedback.id = 'default-wait-feedback';
    const defaultRow = element('div', null, 'setting-actions');
    defaultRow.append(defaultButton, defaultFeedback);
    defaultForm.append(defaultDuration.fields, defaultHelp, defaultRow);
    const senderSection = element('div', null, 'cooldown-sender');
    senderSection.append(element('h3', t('Per-sender settings')));
    panel.replaceChildren(heading, help, defaultForm, senderSection);

    const senderForm = element('form', null, 'cooldown-form');
    const senderLabel = element('label', t('Sender'));
    const senderChoice = element('select');
    senderChoice.setAttribute('aria-label', t('Sender'));
    senderLabel.append(senderChoice);
    const overrideLabel = element('label', t('Sender wait'));
    const override = element('select');
    override.setAttribute('aria-label', t('Sender wait'));
    for (const [value, label] of [['default', 'Use default wait'], ['unlimited', 'Unlimited'], ['custom', 'Custom wait']]) {
        override.append(new Option(t(label), value));
    }
    overrideLabel.append(override);
    const overrideDuration = durationField(context, 'Wait amount', changeSenderWait);
    const saveSender = element('button', t('Save sender settings'), 'btn accent');
    saveSender.type = 'submit';
    const reset = element('button', t('Reset wait'), 'btn quiet');
    reset.type = 'button';
    const resetHelp = element('p', t('Resets all current waits for this sender and keeps upload history.'), 'hint');
    resetHelp.id = 'cooldown-reset-help';
    reset.setAttribute('aria-describedby', resetHelp.id);
    const senderFeedback = feedbackLine(element);
    senderFeedback.id = 'sender-wait-feedback';
    const senderRow = element('div', null, 'setting-actions');
    senderRow.append(saveSender, reset, senderFeedback);
    const last = element('dd');
    const next = element('dd');
    const dates = element('dl', null, 'cooldown-dates');
    dates.append(element('dt', t('Last accepted upload')), last, element('dt', t('Active waits')), next);
    senderForm.append(senderLabel, dates, overrideLabel, overrideDuration.fields, senderRow, resetHelp);
    const noSenders = element('p', t('No upload senders are configured.'), 'hint');
    senderSection.append(senderForm, noSenders);

    const formatter = new Intl.DateTimeFormat(document.documentElement.lang, {
        timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short',
    });
    let busy = false;
    const selected = () => settings.senders[senderChoice.selectedIndex];
    const keyFor = sender => JSON.stringify([sender.kind, sender.id]);
    const deadline = time => {
        const minutes = Math.max(1, Math.ceil((time - Date.now()) / 60000));
        const remaining = minutes < 60 ? t('{n} min left', { n: minutes })
            : t('{h} h {n} min left', { h: Math.floor(minutes / 60), n: minutes % 60 });
        return formatter.format(time) + ' UTC · ' + remaining;
    };
    const wait = () => override.value === 'default' ? null : override.value === 'unlimited' ? 0 : overrideDuration.value();

    function valid(seconds, minimum = 0) {
        return Number.isSafeInteger(seconds) && seconds >= minimum && seconds <= maxCooldown;
    }

    function update() {
        const sender = selected();
        const custom = override.value === 'custom';
        overrideDuration.fields.hidden = !custom;
        overrideDuration.disable(busy || !custom);
        defaultDuration.disable(busy);
        senderChoice.disabled = override.disabled = busy;
        const nextTime = Date.parse(sender?.nextAllowedUtc);
        const waiting = Number.isFinite(nextTime) && nextTime > Date.now();
        defaultButton.disabled = busy || defaultDuration.value() === settings.defaultSeconds;
        const invalidCustom = custom && !valid(wait(), 1);
        saveSender.disabled = busy || !sender || (!invalidCustom && wait() === sender.cooldownSeconds);
        if (!busy) {
            remember('default', defaultButton.disabled ? null : defaultDuration.read());
            defaultForm.classList.toggle('pending-change', !defaultButton.disabled);
            senderForm.classList.toggle('pending-change', !saveSender.disabled);
            if (sender) {
                selectedSender = keyFor(sender);
                remember(selectedSender, saveSender.disabled ? null : { mode: override.value, ...overrideDuration.read() });
                for (const [i, item] of settings.senders.entries()) {
                    const option = senderChoice.options[i];
                    option.textContent = option.dataset.label + (drafts.has(keyFor(item)) ? ' •' : '');
                }
            }
        }
        reset.disabled = busy || !waiting;
        const lastTime = Date.parse(sender?.lastAcceptedUtc);
        last.textContent = Number.isFinite(lastTime) ? formatter.format(lastTime) + ' UTC' : t('Unavailable');
        const activeScopes = sender?.activeScopes?.filter(scope => Date.parse(scope.nextAllowedUtc) > Date.now()) || [];
        if (activeScopes.length) {
            const list = element('ul');
            for (const scope of activeScopes) {
                const period = scope.sprintName || t('Outside benchmark periods');
                const application = scope.applicationId || t('Shared benchmark');
                const until = deadline(Date.parse(scope.nextAllowedUtc));
                list.append(element('li', [period, application, until].join(' · ')));
            }
            next.replaceChildren(list);
        } else {
            next.textContent = waiting ? deadline(nextTime) : t('Available now');
        }
    }

    function showSender() {
        const value = selected()?.cooldownSeconds;
        override.value = value == null ? 'default' : value === 0 ? 'unlimited' : 'custom';
        overrideDuration.set(value || settings.defaultSeconds || 3600);
        const draft = selected() && drafts.get(keyFor(selected()));
        if (draft) {
            override.value = draft.mode;
            overrideDuration.restore(draft);
        }
        changeSenderWait();
    }

    function changeSenderWait() {
        clearFeedback(overrideDuration.amount, senderFeedback, note);
        if (override.value === 'custom' && !valid(wait(), 1)) {
            overrideDuration.amount.setAttribute('aria-invalid', 'true');
            overrideDuration.amount.setAttribute('aria-describedby', senderFeedback.id);
            note(senderFeedback, t('Enter a positive wait up to 365 days, or choose Unlimited for no wait.'), true);
        }
        update();
    }

    function showSettings(previous, keepDefault = false, keepSender = false) {
        if (!keepDefault) defaultDuration.set(settings.defaultSeconds);
        if (drafts.has('default')) defaultDuration.restore(drafts.get('default'));
        senderChoice.replaceChildren(...settings.senders.map(sender => new Option(t('{name} · {kind}', {
            name: sender.name,
            kind: t(sender.kind === 'user' ? 'User account' : 'Machine key'),
        }))));
        for (const option of senderChoice.options) option.dataset.label = option.textContent;
        const index = settings.senders.findIndex(sender => keyFor(sender) === (previous ? keyFor(previous) : selectedSender));
        if (index >= 0) senderChoice.selectedIndex = index;
        senderForm.hidden = !settings.senders.length;
        noSenders.hidden = !senderForm.hidden;
        if (keepSender && index >= 0) update();
        else showSender();
    }

    async function save(body, feedback, message, focus) {
        if (busy || !isCurrent()) return;
        const current = selected();
        // The response contains both forms. Refresh only saved or untouched values.
        const keepDefault = !('defaultSeconds' in body) && defaultDuration.value() !== settings.defaultSeconds;
        const keepSender = !('cooldownSeconds' in body) && current && wait() !== current.cooldownSeconds;
        busy = true;
        update();
        note(feedback, '');
        try {
            settings = await api(cooldownPath, 'POST', body);
            if (!isCurrent()) return;
            if ('defaultSeconds' in body) remember('default', null);
            if ('cooldownSeconds' in body) remember(keyFor(current), null);
            showSettings(current, keepDefault, keepSender);
            note(feedback, t(message));
        } catch (error) {
            if (isCurrent() && !await handleSessionFailure(error) && isCurrent()) {
                note(feedback, t('Could not save upload cooldown settings.'), true);
            }
        } finally {
            if (isCurrent()) {
                busy = false;
                update();
                focus.focus();
            }
        }
    }

    defaultForm.onsubmit = event => {
        event.preventDefault();
        const seconds = defaultDuration.value();
        if (!valid(seconds)) return inputError(defaultDuration.amount, defaultFeedback,
            t('Use a whole number between zero and 365 days. Zero allows unlimited uploads.'), note);
        save({ defaultSeconds: seconds }, defaultFeedback, 'Changes saved.', defaultDuration.amount);
    };
    senderChoice.onchange = showSender;
    override.onchange = changeSenderWait;
    senderForm.onsubmit = event => {
        event.preventDefault();
        const sender = selected();
        if (!sender) return;
        const seconds = wait();
        if (override.value === 'custom' && !valid(seconds, 1)) {
            return inputError(overrideDuration.amount, senderFeedback,
                t('Enter a positive wait up to 365 days, or choose Unlimited for no wait.'), note);
        }
        save({ kind: sender.kind, id: sender.id, cooldownSeconds: seconds }, senderFeedback, 'Changes saved.', override);
    };
    reset.onclick = () => {
        const sender = selected();
        if (sender) save({ kind: sender.kind, id: sender.id, reset: true }, senderFeedback, 'Wait reset.', senderChoice);
    };
    showSettings();
    const timer = setInterval(() => { if (isCurrent() && !busy) update(); }, 30000);
    context.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}

function showPairing(panel, { element, t, api, note, isCurrent, handleSessionFailure }) {
    const title = element('h2', t('Pair a desktop client'));
    title.id = 'pairing-heading';
    panel.setAttribute('aria-labelledby', title.id);
    const automatic = element('p', t('On an allowed network, choose Send to dashboard in the desktop app. The first upload registers the computer automatically. Only use a code for manual pairing.'), 'hint');
    const hint = element('p', t('Give the workstation a name. Reuse its existing name to replace an active key and keep the upload wait.'), 'hint');
    const form = element('form', null, 'stack');
    form.noValidate = true;
    const nameLabel = element('label', t('Workstation name'));
    const name = element('input');
    name.id = 'pairing-machine-name';
    name.required = true;
    name.maxLength = 128;
    name.autocomplete = 'off';
    nameLabel.htmlFor = name.id;
    const create = element('button', t('Create pairing code'), 'btn accent');
    create.type = 'submit';
    const result = element('div', null, 'stack');
    result.hidden = true;
    const codeLabel = element('label', t('Pairing code'));
    const code = element('input');
    code.id = 'pairing-code';
    codeLabel.htmlFor = code.id;
    code.readOnly = true;
    code.autocomplete = 'off';
    code.spellcheck = false;
    const copy = element('button', t('Copy code'), 'btn quiet');
    copy.type = 'button';
    const feedback = feedbackLine(element);
    feedback.id = 'pairing-feedback';
    let expiry;
    result.append(codeLabel, code, copy);
    form.append(nameLabel, name, create);
    panel.append(title, automatic, hint, form, result, feedback);
    function clearPairing() {
        clearTimeout(expiry);
        code.value = '';
        result.hidden = true;
        clearFeedback(name, feedback, note);
    }
    name.value = drafts.get('workstation') || '';
    name.oninput = () => {
        clearPairing();
        remember('workstation', name.value.trim() ? name.value : null);
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (create.disabled || !isCurrent()) return;
        clearPairing();
        const workstation = name.value.trim();
        if (!workstation) return inputError(name, feedback,
            t('Enter a workstation name. Spaces alone are not enough.'), note);
        name.readOnly = create.disabled = true;
        try {
            const reply = await api('api/admin/machine-pairings', 'POST', { name: workstation });
            if (!isCurrent()) return;
            code.value = reply.code;
            remember('workstation', null);
            result.hidden = false;
            note(feedback, t('Register this code on the workstation with send-result.ps1 -Root . -PairCodeFromStdin. It can be used once within 10 minutes.'));
            expiry = setTimeout(() => {
                code.value = '';
                result.hidden = true;
                feedback.textContent = t('The code expired. Create a new one to continue.');
            }, Math.max(0, Math.min(600000, Date.parse(reply.expiresUtc) - Date.now())));
            code.focus();
            code.select();
        } catch (error) {
            if (!isCurrent() || await handleSessionFailure(error) || !isCurrent()) return;
            note(feedback, t(error.code === 'pairing_requires_https'
                ? 'Use HTTPS to pair with a remote dashboard.'
                : 'Could not create a code. Check the workstation name or ask the administrator to review its key.'), true);
        } finally {
            name.readOnly = create.disabled = false;
        }
    };
    copy.onclick = async () => {
        try {
            await navigator.clipboard.writeText(code.value);
            feedback.textContent = t('Code copied.');
        } catch {
            code.focus();
            code.select();
            feedback.textContent = t('Press Ctrl+C to copy the selected code.');
        }
    };
}

export default {
    key: 'security',
    hasDrafts: () => drafts.size > 0,
    resetDrafts() {
        resetDrafts();
        activityFilters = { type: '', outcome: '' };
    },
    title: 'Security',
    label: 'Security',
    icon: 'M12 2.5 20 6v5.5c0 4.4-3.5 7.9-8 10-4.5-2.1-8-5.6-8-10V6z M8.5 12l2.3 2.3 4.7-5',
    messages,
    async render(context) {
        const { container, element } = context;
        const layout = element('div', null, 'security-layout');
        const general = element('div', null, 'stack');
        const policy = element('div');
        const pairing = element('section', null, 'card setting-card pairing-panel');
        const cooldown = element('section', null, 'card setting-card cooldown-policy');
        const activity = element('section', null, 'card security-activity');
        general.append(policy, pairing);
        layout.append(general, cooldown, activity);
        const tools = element('div', null, 'security-tools');
        const pending = element('div', null, 'security-pending');
        pending.id = 'security-pending';
        pending.hidden = !drafts.size;
        pending.append(element('span', context.t('Unsaved changes')), context.action(context.t('Discard drafts'), () => {
            if (!confirm(context.t('Discard all unsaved security changes?'))) return;
            resetDrafts();
            context.refresh();
        }, 'link-button'));
        activity.tabIndex = -1;
        const jump = context.action(context.t('Jump to activity'), () => {
            activity.focus({ preventScroll: true });
            activity.scrollIntoView({ block: 'start' });
        });
        tools.append(pending, jump);
        container.replaceChildren(tools, layout);
        showPairing(pairing, context);
        await Promise.all([showPolicy(policy, context), showCooldown(cooldown, context), showActivity(activity, context)]);
    },
};
