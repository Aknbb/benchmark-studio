const messages = {
    'Finish missing runs before uploading the .benchmark-suite.zip. New measurements, including the computer name, are published immediately. Screenshots stay private.': 'Eksik koşuları tamamladıktan sonra .benchmark-suite.zip dosyasını yükleyin. Yeni ölçümler bilgisayar adıyla birlikte hemen yayımlanır. Ekran görüntüleri özel kalır.',
    'Received: {count} · Currently published: {published}': 'Alınan ölçüm sayısı {count} · Şu anda yayında {published}',
    'View measurements': 'Ölçümleri görüntüle',
    'This session was already submitted with different measurements. Retry in a new session and upload the new ZIP.': 'Bu oturum farklı ölçümlerle teslim edilmiş. Yeni oturumda tekrarlayın ve yeni ZIP’i yükleyin.',
    'Upload results': 'Sonuçları yükle',
    'Result ZIP': 'Sonuç ZIP’i',
    'Upload the complete benchmark ZIP or a standalone result ZIP. Maximum file size is 256 MiB.': 'Testin tam ZIP arşivini veya bağımsız bir sonuç ZIP’ini yükleyin. En büyük dosya boyutu 256 MiB.',
    'Upload ZIP': 'ZIP’i yükle',
    'Uploading ZIP…': 'ZIP yükleniyor…',
    'This result is already stored.': 'Bu sonuç zaten kayıtlı.',
    'Result stored and published.': 'Sonuç kaydedildi ve yayımlandı.',
    'Benchmark stored and published with {count} measurements.': 'Test {count} ölçümle kaydedildi ve yayımlandı.',
    'This benchmark is already stored with {count} measurements.': 'Bu test {count} ölçümle zaten kayıtlı.',
    'Received in {period}.': '{period} dönemine kaydedildi.',
    'Saved as a standalone run.': 'Bağımsız koşu olarak kaydedildi.',
    'Saved outside a benchmark period.': 'Test dönemi dışında kaydedildi.',
    'Uploads are paused. Contact your administrator.': 'Yüklemeler duraklatıldı. Yöneticinizle iletişime geçin.',
    'No benchmark period is accepting uploads today. Contact your administrator.': 'Bugün yükleme kabul eden bir test dönemi yok. Yöneticinizle iletişime geçin.',
    'This result archive could not be validated.': 'Bu sonuç arşivi doğrulanamadı.',
    'Download the benchmark period package before recording results for this period.': 'Bu dönem için sonuç kaydetmeden önce test dönemi paketini indirin.',
    'The benchmark period for this result is unavailable.': 'Bu sonucun test dönemi kullanılamıyor.',
    'The result was recorded with a different client package. Download the package for this benchmark period.': 'Sonuç farklı bir istemci paketiyle kaydedilmiş. Bu test dönemine ait paketi indirin.',
    'The application or scenario version differs from the period package.': 'Uygulama veya senaryo sürümü, test döneminin paketinden farklı.',
    'The test data differs from the period package.': 'Test verisi, dönemin paketindeki veriden farklı.',
    'The benchmark period for this result has not started.': 'Bu sonucun test dönemi henüz başlamadı.',
    'The upload deadline for this benchmark period has passed.': 'Bu test döneminin gönderim süresi doldu.',
    'This ZIP contains one measurement from a benchmark. Upload the complete .benchmark-suite.zip.': 'Bu ZIP bir testin tek ölçümünü içeriyor. Tam .benchmark-suite.zip dosyasını yükleyin.',
    'This ZIP exceeds the upload limit of 256 MiB.': 'Bu ZIP, 256 MiB yükleme sınırını aşıyor.',
    'The upload timed out. Check the connection and try again.': 'Yükleme zaman aşımına uğradı. Bağlantıyı kontrol edip tekrar deneyin.',
    'This run ID is already stored with different data.': 'Bu koşu kimliği farklı verilerle kayıtlı.',
    'Upload limit reached. Try again in {wait}. Contact your administrator if you need to upload sooner.': 'Yükleme sınırına ulaşıldı. {wait} sonra tekrar deneyin. Daha erken yüklemeniz gerekiyorsa yöneticinizle iletişime geçin.',
    'Upload limit reached. Contact your administrator.': 'Yükleme sınırına ulaşıldı. Yöneticinizle iletişime geçin.',
};

function formatWait(seconds) {
    const units = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
    const language = document.documentElement.lang;
    return units.map(([unit, size]) => {
        const value = Math.floor(seconds / size);
        seconds %= size;
        return value ? [new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'long' }).format(value)] : [];
    }).flat().join(' ');
}

export default {
    key: 'upload',
    label: 'Upload results',
    title: 'Upload results',
    icon: 'M12 16V3 M7 8l5-5 5 5 M4 15v5h16v-5',
    messages,
    render({ container, element, api, note, isCurrent, handleSessionFailure, refreshBenchmarkAreas, measurementsUrl, t }) {
        const form = element('form', null, 'stack');
        const label = element('label', t('Result ZIP'));
        const file = element('input');
        Object.assign(file, { type: 'file', accept: '.zip,application/zip', required: true });
        const help = element('p', t('Upload the complete benchmark ZIP or a standalone result ZIP. Maximum file size is 256 MiB.'), 'hint');
        help.id = 'result-upload-help';
        file.setAttribute('aria-describedby', help.id);
        label.append(file);
        const submit = element('button', t('Upload ZIP'), 'btn accent');
        const feedback = element('p');
        feedback.setAttribute('role', 'status');
        feedback.hidden = true;
        const visibility = element('p', t('Finish missing runs before uploading the .benchmark-suite.zip. New measurements, including the computer name, are published immediately. Screenshots stay private.'), 'hint');
        visibility.id = 'result-visibility';
        file.setAttribute('aria-describedby', help.id + ' ' + visibility.id);
        const details = element('div', null, 'stack');
        form.append(label, help, visibility, submit, feedback, details);
        form.onsubmit = async event => {
            event.preventDefault();
            const archive = file.files[0];
            if (!isCurrent() || !archive) return;
            details.replaceChildren();
            if (archive.size > 256 * 1024 * 1024) return note(feedback, t('This ZIP exceeds the upload limit of 256 MiB.'), true);
            submit.disabled = true;
            note(feedback, t('Uploading ZIP…'));
            try {
                const receipt = await api('api/upload', 'POST', archive, true);
                const suite = Number.isInteger(receipt.count) && receipt.count > 0;
                const message = suite
                    ? t(receipt.duplicate ? 'This benchmark is already stored with {count} measurements.'
                        : 'Benchmark stored and published with {count} measurements.', { count: receipt.count })
                    : t(receipt.duplicate ? 'This result is already stored.' : 'Result stored and published.');
                const assignment = receipt.sprintName
                    ? t('Received in {period}.', { period: receipt.sprintName })
                    : t(suite ? 'Saved outside a benchmark period.' : 'Saved as a standalone run.');
                if (!isCurrent()) return;
                note(feedback, message + ' ' + assignment);
                if (Number.isInteger(receipt.publishedCount)) {
                    details.append(element('p', t('Received: {count} · Currently published: {published}', {
                        count: suite ? receipt.count : 1, published: receipt.publishedCount,
                    }), 'hint'));
                    if (receipt.publishedCount > 0) {
                        const link = element('a', t('View measurements'));
                        link.href = measurementsUrl(receipt.applicationId);
                        details.append(link);
                    }
                }
                form.reset();
                if ((suite || receipt.applicationId) && !receipt.duplicate) await refreshBenchmarkAreas();
            } catch (error) {
                if (!isCurrent() || await handleSessionFailure(error) || !isCurrent()) return;
                const codes = {
                    uploads_closed: 'Uploads are paused. Contact your administrator.',
                    outside_upload_window: 'No benchmark period is accepting uploads today. Contact your administrator.',
                    sprint_context_required: 'Download the benchmark period package before recording results for this period.',
                    sprint_unknown: 'The benchmark period for this result is unavailable.',
                    sprint_package_mismatch: 'The result was recorded with a different client package. Download the package for this benchmark period.',
                    sprint_catalog_mismatch: 'The application or scenario version differs from the period package.',
                    sprint_inputs_mismatch: 'The test data differs from the period package.',
                    sprint_not_started: 'The benchmark period for this result has not started.',
                    sprint_upload_expired: 'The upload deadline for this benchmark period has passed.',
                    invalid_package: 'This result archive could not be validated.',
                    suite_archive_required: 'This ZIP contains one measurement from a benchmark. Upload the complete .benchmark-suite.zip.',
                    too_large: 'This ZIP exceeds the upload limit of 256 MiB.',
                    upload_timeout: 'The upload timed out. Check the connection and try again.',
                    suite_conflict: 'This session was already submitted with different measurements. Retry in a new session and upload the new ZIP.',
                    run_conflict: 'This run ID is already stored with different data.',
                };
                let message = Object.hasOwn(codes, error.code) ? t(codes[error.code]) : error.message;
                if (error.code === 'upload_cooldown') {
                    message = error.retryAfterSeconds
                        ? t('Upload limit reached. Try again in {wait}. Contact your administrator if you need to upload sooner.',
                            { wait: formatWait(error.retryAfterSeconds) })
                        : t('Upload limit reached. Contact your administrator.');
                }
                note(feedback, message, true);
            } finally {
                submit.disabled = false;
            }
        };
        const card = element('section', null, 'card form-card');
        card.append(form);
        container.replaceChildren(card);
    },
};
