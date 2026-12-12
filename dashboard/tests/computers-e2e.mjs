import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const chrome = process.env.MAPBENCH_TEST_CHROME;
if (!chrome) throw new Error('Set MAPBENCH_TEST_CHROME to the Chrome executable.');

const address = 'http://benchmark.test/test/';
const longName = 'QA-' + 'LONG-COMPUTER-NAME-'.repeat(6) + '01';
const older = '2026-11-22T09:00:00Z';
const latest = '2026-11-23T15:30:00Z';
const other = 'Legacy station';
const emptyHardware = 'Incomplete station';
const hardware = {
    runId: '1', recordedUtc: older, coverage: 'partial', cpuModel: 'QA desktop CPU', logicalProcessors: 8,
    systemRamMiB: 16384, memoryModules: [
        { capacityBytes: 8589934592, configuredSpeedMHz: 2666 },
        { capacityBytes: 8589934592, configuredSpeedMHz: null },
    ], memoryModulesReason: 'memory_module_data_incomplete',
    gpuAdapters: [{ name: 'QA integrated GPU', integrated: true }, { name: 'QA discrete GPU', integrated: false },
        { name: 'QA GPU', integrated: null }],
    windowsBuild: '19045.6466', windowsDisplayVersion: '22H2', monitor: { width: 1920, height: 1080 },
};
const computers = [
    { computerName: longName, runCount: 2, latestRunId: '2', latestRecordedUtc: latest, hardware },
    { computerName: other, runCount: 1, latestRunId: '3', latestRecordedUtc: older, hardware: {
        ...hardware, recordedUtc: older, memoryModules: [], memoryModulesReason: 'not_recorded',
        gpuAdapters: [], windowsDisplayVersion: null, monitor: null,
    } },
    { computerName: emptyHardware, runCount: 1, latestRunId: '4', latestRecordedUtc: older, hardware: {
        ...hardware, coverage: 'unavailable', cpuModel: null, logicalProcessors: null, systemRamMiB: null,
        memoryModules: [], gpuAdapters: [], windowsBuild: null, windowsDisplayVersion: null, monitor: null,
    } },
];
const makeRun = (id, computerName, recordedUtc) => ({
    id, computerName, status: 'complete', target: 'web', scenario: 'icons', recordedUtc,
    cpuPercent: 0, sampleCount: 4, ramMiB: 380,
});
const runs = [makeRun('2', longName, latest), makeRun('1', ' ' + longName.toLowerCase() + ' ', older),
    makeRun('3', other, older), makeRun('4', emptyHardware, older)];
const anonymous = { user: null, modules: [] };
const admin = { user: 'qa-admin', csrf: 'qa-test-token', modules: ['assets/security.js'] };
const rejected = { id: 2, at: latest, action: 'machine_upload', outcome: 'failure', actor: null,
    ip: '2001:db8:1234:5678:9abc:def0:1234:5678', code: 'machine_authorization_required', status: 401 };
const accepted = { id: 1, at: older, action: 'login', outcome: 'success', actor: admin.user,
    ip: null, code: 'signed_in', status: 200 };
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

const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let session = anonymous;
    let publicHardware = false;
    let autoPublishMachineRuns = true;
    let defaultSeconds = 3600;
    const sender = { kind: 'user', id: 'qa', name: 'QA sender', cooldownSeconds: null };
    let failure = false;
    let empty = false;
    let activityUnavailable = false;
    let waitForActivity;
    let blockNextDirectory = null;
    async function serve(route, useSession) {
        const request = route.request();
        const path = new URL(request.url()).pathname.slice('/test/'.length);
        const identity = useSession ? session : anonymous;
        if (path === 'api/session') return route.fulfill({ json: identity });
        if (path === 'api/contexts') return route.fulfill({ json: { contexts: [{ id: 'shared', name: 'Shared benchmark' }] } });
        if (path === 'api/client-bundles') return route.fulfill({ json: { revision: null, bundles: [] } });
        if (path === 'api/benchmark-periods') return route.fulfill({ json: { activePeriodId: null, periods: [] } });
        if (path === 'api/login') {
            session = admin;
            return route.fulfill({ json: session });
        }
        if (path === 'api/logout') {
            session = anonymous;
            return route.fulfill({ json: session });
        }
        if (path === 'assets/security.js' && identity === admin) {
            const body = await readFile(new URL('../restricted/security.js', import.meta.url), 'utf8');
            return route.fulfill({ body, contentType: 'text/javascript' });
        }
        if (path === 'api/admin/security') {
            if (identity !== admin) return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
            if (request.method() === 'POST') {
                assert.equal(request.headers()['x-csrf-token'], admin.csrf);
                const changes = request.postDataJSON();
                if ('publicHardware' in changes) publicHardware = changes.publicHardware;
                if ('autoPublishMachineRuns' in changes) autoPublishMachineRuns = changes.autoPublishMachineRuns;
            }
            return route.fulfill({ json: { publicHardware, autoPublishMachineRuns } });
        }
        if (path === 'api/admin/upload-cooldown' && identity === admin) {
            if (request.method() === 'POST') {
                const changes = request.postDataJSON();
                if ('defaultSeconds' in changes) defaultSeconds = changes.defaultSeconds;
                if ('cooldownSeconds' in changes) sender.cooldownSeconds = changes.cooldownSeconds;
            }
            return route.fulfill({ json: { defaultSeconds, senders: [sender,
                { kind: 'machine', id: 'qa', name: 'QA computer', cooldownSeconds: null,
                    nextAllowedUtc: new Date(Date.now() + 9 * 60000).toISOString() }] } });
        }
        if (path === 'api/admin/machine-pairings' && identity === admin) {
            return route.fulfill({ json: { code: 'fixture', expiresUtc: new Date(Date.now() + 600000).toISOString() } });
        }
        if (path === 'api/admin/security/events') {
            if (identity !== admin) return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
            if (activityUnavailable) return route.fulfill({ status: 503, json: { error: 'Test outage.' } });
            const params = new URL(request.url()).searchParams;
            const before = params.get('before');
            if (waitForActivity && params.get('action') === 'machine_upload') {
                const wait = waitForActivity;
                waitForActivity = null;
                wait.requested();
                await wait.release;
            }
            if (params.has('action') || params.has('outcome')) {
                const events = [rejected, accepted].filter(event =>
                    (!params.has('action') || event.action === params.get('action')) &&
                    (!params.has('outcome') || event.outcome === params.get('outcome')) &&
                    (!before || event.id < Number(before)));
                return route.fulfill({ json: { events, nextBefore: null } });
            }
            assert.ok(before === null || before === '2');
            return route.fulfill({ json: before === '2' ? { events: [accepted], nextBefore: null } :
                { events: [rejected], nextBefore: 2 } });
        }
        if (path === 'api/runs') return route.fulfill({ json: { runs } });
        if (path === 'api/scenarios') return route.fulfill({ json: { scenarios: [] } });
        if (path === 'api/computers') {
            const visible = empty ? [] : computers;
            const projected = identity === admin || publicHardware ? visible :
                visible.map(computer => ({ ...computer, hardware: null }));
            if (blockNextDirectory) {
                const block = blockNextDirectory;
                blockNextDirectory = null;
                block.requested();
                await block.release;
            }
            return failure ? route.fulfill({ status: 503, json: { error: 'Test outage.' } }) :
                route.fulfill({ json: { computers: projected } });
        }
        const [file, contentType] = files.get(path) || [];
        return file ? route.fulfill({ body: await readFile(new URL('../' + file, import.meta.url)), contentType }) :
            route.abort();
    }
    await page.route(address + '**', route => serve(route, true));

    const namedCard = name => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const directoryLink = page.getByRole('link', { name: 'Computers', exact: true });
    const securityLink = page.getByRole('link', { name: 'Security', exact: true });
    const policy = page.getByText('Hardware details are private.', { exact: true });
    const dialog = page.getByRole('dialog');

    await page.goto(address + '#measurements');
    await page.getByRole('heading', { name: 'Recorded runs' }).waitFor();
    await directoryLink.focus();
    await page.keyboard.press('Enter');
    await policy.waitFor();
    assert.equal(new URL(page.url()).hash, '#computers');
    assert.equal(await directoryLink.getAttribute('aria-current'), 'page');
    assert.equal(await page.getByRole('article').count(), 3);
    assert.equal(await securityLink.count(), 0);
    const primary = namedCard(longName);
    await primary.getByText('Published runs', { exact: true }).waitFor();
    await primary.getByText('2', { exact: true }).waitFor();
    assert.equal(await primary.locator('time').getAttribute('datetime'), latest);
    assert.equal(await page.locator('.computer-details').count(), 0);
    assert.equal(await page.getByText('QA desktop CPU', { exact: true }).count(), 0);

    const measurements = primary.getByRole('button', { name: 'View measurements for ' + longName });
    await measurements.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Recorded runs' }).waitFor();
    assert.equal(new URL(page.url()).hash, '#measurements');
    const selectedComputer = await page.locator('#computer-filter option:checked').textContent();
    assert.equal(selectedComputer.trim().toLowerCase(), longName.toLowerCase());
    assert.equal(await page.locator('#rows > tr').count(), 2);
    assert.ok(await page.locator('#computer-filter').evaluate(node => node === document.activeElement));

    const newComputer = 'Newly published station';
    computers.push({ computerName: newComputer, runCount: 1, latestRunId: '5', latestRecordedUtc: latest, hardware });
    runs.unshift(makeRun('5', newComputer, latest));
    await directoryLink.click();
    await namedCard(newComputer).getByRole('button', { name: 'View measurements for ' + newComputer }).press('Enter');
    await page.getByRole('heading', { name: 'Recorded runs' }).waitFor();
    assert.equal(await page.locator('#computer-filter').inputValue(), newComputer);
    assert.equal(await page.locator('#rows > tr').count(), 1);
    await page.locator('#rows').getByText(newComputer, { exact: true }).waitFor();

    await directoryLink.click();
    await policy.waitFor();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await dialog.getByLabel('Username').fill('qa-admin');
    await dialog.getByLabel('Password').fill('fixture-only-password');
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
    const toggle = primary.locator('summary');
    await toggle.focus();
    await page.keyboard.press('Space');
    const details = primary.locator('details');
    await details.getByText('QA desktop CPU', { exact: true }).waitFor();
    assert.equal(await policy.count(), 0);
    assert.equal(await details.locator('time').getAttribute('datetime'), older);
    for (const text of ['16 GiB', '8 GiB · 2,666 MHz', '8 GiB · Speed not reported', 'Some module information is unavailable.',
        'QA integrated GPU · Integrated', 'QA discrete GPU · Discrete', 'QA GPU', '19045.6466', '22H2', '1920 × 1080 px']) {
        await details.getByText(text, { exact: true }).waitFor();
    }
    await page.keyboard.press('Enter');
    assert.equal(await details.getByText('QA desktop CPU', { exact: true }).isVisible(), false);
    assert.ok(await toggle.evaluate(node => node === document.activeElement));
    await namedCard(other).locator('summary').click();
    await namedCard(other).getByText('Not recorded in this archive.', { exact: true }).waitFor();
    await namedCard(emptyHardware).locator('summary').click();
    await namedCard(emptyHardware).getByText('No hardware specifications were reported for this computer.', { exact: true }).waitFor();

    await page.setViewportSize({ width: 320, height: 740 });
    await page.locator('#language').click();
    await page.getByRole('button', { name: 'Türkçe' }).click();
    await page.getByRole('heading', { name: 'Bilgisayarlar', exact: true }).waitFor();
    await primary.getByText('Donanım özellikleri', { exact: true }).click();
    await primary.getByText('8 GiB · 2.666 MHz', { exact: true }).waitFor();
    await primary.getByText('8 GiB · Hız bildirilmemiş', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.MAPBENCH_TEST_SCREENSHOTS) {
        await mkdir(process.env.MAPBENCH_TEST_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: join(process.env.MAPBENCH_TEST_SCREENSHOTS, 'qa-computers-mobile.png'), fullPage: true });
    }
    await page.locator('#language').click();
    await page.getByRole('button', { name: 'English' }).click();
    await primary.getByText('Specifications', { exact: true }).waitFor();

    const guest = await browser.newPage({ locale: 'en-US' });
    guest.on('pageerror', error => errors.push(error.message));
    await guest.route(address + '**', route => serve(route, false));
    await guest.goto(address + '#computers');
    const guestPolicy = guest.getByText('Hardware details are private.', { exact: true });
    const guestSecurity = guest.getByRole('link', { name: 'Security', exact: true });
    await guestPolicy.waitFor();
    assert.equal(await guestSecurity.count(), 0);
    await page.locator('#menu-toggle').click();
    await securityLink.click();
    assert.ok(await page.locator('#workspace-nav').isHidden());
    await page.getByText(/The first upload registers the computer automatically/).waitFor();
    const name = page.getByLabel('Workstation name');
    await name.fill('   ');
    await name.press('Enter');
    assert.equal(await name.getAttribute('aria-invalid'), 'true', 'A blank workstation needs an inline error');
    await name.fill('QA station');
    assert.notEqual(await name.getAttribute('aria-invalid'), 'true');
    await name.press('Enter');
    const code = page.getByLabel('Pairing code', { exact: true });
    await code.waitFor();
    await name.fill('Different station');
    assert.ok(await code.isHidden(), 'Editing the workstation must hide the previous code');
    assert.equal(await code.inputValue(), '');
    const globalWait = page.getByLabel('Default wait', { exact: true });
    const customWait = page.getByLabel('Wait amount');
    const senderSave = page.getByRole('button', { name: 'Save sender settings' });
    await page.getByLabel('Sender wait', { exact: true }).selectOption('custom');
    await customWait.fill('0');
    await senderSave.click();
    assert.equal(await customWait.getAttribute('aria-invalid'), 'true');
    assert.ok(await customWait.evaluate(input => input === document.activeElement));
    await customWait.fill('3');
    const senderChoice = page.getByLabel('Sender', { exact: true });
    await senderChoice.selectOption({ index: 1 });
    assert.ok(await customWait.isHidden());
    assert.match(await page.locator('.cooldown-dates').innerText(), /min left/);
    await senderChoice.selectOption({ index: 0 });
    assert.equal(await customWait.inputValue(), '3');
    assert.ok(await page.locator('.cooldown-sender .error').isHidden());
    await globalWait.fill('7');
    await senderSave.click();
    await page.locator('.cooldown-sender').getByText('Changes saved.').waitFor();
    assert.equal(await globalWait.inputValue(), '7', 'Saving a sender must preserve the default draft');
    await customWait.fill('8');
    await page.locator('.cooldown-policy > form button[type=submit]').click();
    await page.locator('.cooldown-policy > form').getByText('Changes saved.').waitFor();
    assert.equal(await customWait.inputValue(), '8', 'Saving the default must preserve the sender draft');
    await page.setViewportSize({ width: 1440, height: 900 });
    const policyBox = await page.locator('#result-visibility-title').boundingBox();
    const waitBox = await page.locator('#upload-cooldown-title').boundingBox();
    assert.ok(waitBox.x > policyBox.x && Math.abs(waitBox.y - policyBox.y) < 5, 'Both policy groups are visible side by side');
    await page.setViewportSize({ width: 320, height: 740 });
    const activity = page.getByRole('region', { name: 'Security activity' });
    const event = activity.getByRole('listitem').filter({ hasText: rejected.ip });
    await event.getByText('Missing or invalid machine credential', { exact: true }).waitFor();
    assert.equal(await event.locator('time').getAttribute('datetime'), rejected.at);
    await event.getByText('HTTP 401', { exact: true }).waitFor();
    const olderEvents = activity.getByRole('button', { name: 'Load older events' });
    await olderEvents.press('Enter');
    const signIn = activity.getByRole('listitem').filter({ hasText: 'Signed in' });
    await signIn.waitFor();
    assert.ok(await signIn.evaluate(node => node === document.activeElement));
    assert.equal(await olderEvents.isVisible(), false);
    const refreshActivity = activity.getByRole('button', { name: 'Refresh activity' });
    activityUnavailable = true;
    await refreshActivity.press('Enter');
    await activity.getByText('Could not load security activity.', { exact: true }).waitFor();
    assert.equal(await activity.getByRole('listitem').count(), 2);
    activityUnavailable = false;
    await refreshActivity.press('Enter');
    await olderEvents.waitFor();
    assert.equal(await activity.getByRole('listitem').count(), 1);
    const eventType = activity.getByLabel('Event type');
    const outcome = activity.getByLabel('Outcome');
    let markActivityRequested, releaseActivity;
    const firstActivityRequest = new Promise(resolve => { markActivityRequested = resolve; });
    const heldActivity = new Promise(resolve => { releaseActivity = resolve; });
    waitForActivity = { requested: markActivityRequested, release: heldActivity };
    await eventType.selectOption('machine_upload');
    await firstActivityRequest;
    await eventType.selectOption('login');
    await signIn.waitFor();
    const lateResponse = page.waitForResponse(response => response.url().endsWith('events?action=machine_upload'));
    releaseActivity();
    await lateResponse;
    assert.equal(await activity.getByRole('listitem').count(), 1);
    assert.equal(await event.count(), 0);
    assert.equal(await olderEvents.isVisible(), false);
    await outcome.selectOption('failure');
    await activity.getByText('No events match these filters.', { exact: true }).waitFor();
    await eventType.selectOption('machine_upload');
    await event.getByText('Result submission · machine key', { exact: true }).waitFor();
    await eventType.selectOption('');
    await outcome.selectOption('');
    await olderEvents.waitFor();
    await outcome.selectOption('success');
    await page.locator('#language').click();
    await page.getByRole('button', { name: 'Türkçe' }).click();
    await page.locator('.security-filters select').last().waitFor();
    assert.equal(await page.locator('.security-filters select').last().inputValue(), 'success');
    await page.locator('.security-filters select').last().selectOption('');
    await page.getByText('Makine anahtarı eksik veya geçersiz', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.MAPBENCH_TEST_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.MAPBENCH_TEST_SCREENSHOTS, 'qa-security-mobile.png'), fullPage: true });
    }
    await page.locator('#language').click();
    await page.getByRole('button', { name: 'English' }).click();
    const togglePolicy = page.getByRole('switch', { name: 'Show hardware details to visitors' });
    await customWait.waitFor();
    assert.equal(await customWait.inputValue(), '8');
    assert.equal(await name.inputValue(), 'Different station');
    await page.setViewportSize({ width: 1440, height: 900 });
    const policyForm = page.locator('form').filter({ has: togglePolicy });
    const savePolicy = policyForm.getByRole('button', { name: 'Save changes', exact: true });
    const saved = policyForm.getByRole('status').filter({ hasText: 'Changes saved.' });
    await togglePolicy.waitFor();
    assert.equal(await togglePolicy.isChecked(), false);
    assert.ok(await savePolicy.isDisabled());
    await togglePolicy.press('Space');
    await savePolicy.press('Enter');
    await saved.waitFor();
    assert.ok(await togglePolicy.evaluate(node => node === document.activeElement));
    await guest.reload();
    await guest.getByText('Specifications', { exact: true }).first().click();
    await guest.getByText('QA desktop CPU', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await guestPolicy.count(), 0);
    assert.equal(await guestSecurity.count(), 0);
    await togglePolicy.press('Space');
    await savePolicy.press('Enter');
    await saved.waitFor();
    await guest.reload();
    await guestPolicy.waitFor();
    assert.equal(await guest.locator('.computer-details').count(), 0);
    await guest.close();

    let release;
    let requested;
    const requestStarted = new Promise(resolve => { requested = resolve; });
    blockNextDirectory = { requested, release: new Promise(resolve => { release = resolve; }) };
    await page.getByRole('navigation').getByRole('link', { name: 'Measurements', exact: true }).click();
    await directoryLink.click();
    await page.getByText('Loading computers…').waitFor();
    await requestStarted;
    await page.getByRole('button', { name: 'qa-admin' }).click();
    page.once('dialog', prompt => prompt.accept());
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
    await policy.waitFor();
    assert.equal(await securityLink.count(), 0);
    const delayed = page.waitForResponse(address + 'api/computers?context=shared');
    release();
    await (await delayed).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await policy.isVisible());
    assert.equal(await page.locator('.computer-details').count(), 0);
    await page.getByRole('navigation').getByRole('link', { name: 'Scenarios', exact: true }).click();
    await page.getByRole('heading', { name: 'Scenario catalog', exact: true }).waitFor();
    assert.equal(await page.locator('.computer-details').count(), 0);
    await directoryLink.click();
    await policy.waitFor();

    await page.getByRole('navigation').getByRole('link', { name: 'Scenarios', exact: true }).click();
    failure = true;
    await directoryLink.click();
    await page.getByRole('alert').filter({ hasText: 'Could not load computers.' }).waitFor();
    failure = false;
    await page.getByRole('button', { name: 'Retry' }).press('Enter');
    await primary.getByRole('heading').waitFor();
    assert.ok(await primary.getByRole('heading').evaluate(node => node === document.activeElement));
    await policy.waitFor();
    assert.equal(await page.locator('.computer-details').count(), 0);

    empty = true;
    await page.reload();
    await page.getByText('No named computers have published runs.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('article').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS Computers directory, admin Security policy and security-event pagination and refresh, legacy and partial data, fresh filtered measurements, keyboard, EN/TR, 320px viewport, race, retry and empty states.');
} finally {
    await browser.close();
}
