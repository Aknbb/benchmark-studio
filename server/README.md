# Benchmark Studio result service

The panel and JSON API share one HTTP origin. The service runs on Python 3.11+ with SQLite. Install the dependencies from `server/requirements.txt` before starting the service.

## Start a local panel

Run these commands from the repository root.

```powershell
python -m pip install -r server/requirements.txt
python -m server create-user admin
python -m server serve
```

Choose a password when prompted, then open `http://127.0.0.1:8765/` and sign in as `admin` with that password. The database holds salted PBKDF2 verifiers. Existing accounts retain their credentials after an upgrade.

To offer a portable Windows ZIP on the **Downloads** page, pass `--bundle PATH --bundle-version VERSION` to `serve`. The server checks the bundle's SHA-256 when it starts and streams the file directly.

Place `--db PATH` before each subcommand to select a database. The default location is `data/dashboard.sqlite3`. The service also accepts the existing `MAPBENCH_DB`, `MAPBENCH_BUNDLE`, and `MAPBENCH_BUNDLE_VERSION` environment variables. The `create-user --replace` option updates an existing account and ends its sessions.

If an older database still has a setup account awaiting its first password change, run `python -m server create-user admin --replace` against that database to set its password locally.

## Name benchmark areas

Save the display names in a JSON file keyed by the area IDs from `GET api/contexts`.

```json
{
  "shared": {
    "name": "Common benchmarks",
    "shortName": "Common",
    "translations": {
      "tr": { "name": "Ortak testler", "shortName": "Ortak" }
    }
  },
  "app:sample": { "shortName": "Sample" }
}
```

Set `--benchmark-areas-file PATH` or `BENCHMARK_STUDIO_AREAS_FILE` to the file path. For the Windows portable panel, set `benchmarkAreasFile` in `panel.json`. Restart the panel after editing the file.

`name` is the full label. `shortName` is optional and appears in the selector when provided. A translation can supply either field. An English label is used when a Turkish translation is absent. Areas without an override use their catalog name or the supplied shared-area defaults. For an override that only supplies a short name, the full name continues to come from the catalog. Labels apply to visible areas by ID. Renaming an area preserves measurement history and existing links.

## Publish a remote panel and bundle

For a panel at `https://bench.example/test/`, run the service on loopback behind your TLS reverse proxy. Use your deployment's own host, and place the Windows client ZIP on the same server.

```sh
python -m server serve --listen 127.0.0.1 --port 8765 --public-origin https://bench.example --base-path /test --bundle /srv/benchmark/releases/benchmark-studio-windows-x64.zip --bundle-version 0.8.9
```

Preserve the original Host header and the complete request path when proxying. For example, inside the TLS virtual host in Nginx:

```nginx
location ~ ^/test(?:/|$) {
    client_max_body_size 73m;
    proxy_set_header Host $http_host;
    proxy_pass http://127.0.0.1:8765;
}
```

The server redirects `/test` to `/test/` and scopes its session cookie to this path. Use `https://bench.example/test/` in the client's panel URL and `https://bench.example/test/api/machine-upload` in a configured machine upload URL. For a direct network listener, provide `--tls-cert` and `--tls-key` alongside `--listen` and `--public-origin`.

## Runs, accounts, and publication

- An administrator publishes, hides, or deletes runs, controls screenshot publication and exports data. A user created with `create-user operator --role uploader` can submit result ZIPs.
- `GET api/session` lists the panel modules available to the current session. Submission and administration modules are served only to their authorized roles.
- `POST api/password` changes the signed-in account's password. Send `currentPassword` and `newPassword` with the session's CSRF token. New passwords accept 12–128 Unicode characters. A successful change revokes all of that user's existing sessions.
- New browser uploads are published immediately. New desktop client uploads are published immediately by default. An administrator can turn off automatic publication for client uploads in **Security**. While it is off, newly accepted client measurements are stored privately until published by an administrator. The policy applies to standalone results and new members of a suite. Screenshots have a separate publication control. Repeating an upload preserves the visibility of existing runs. Hiding a run removes public access to its details and screenshot.
- A local operator can import a result with `python -m server import-result path/to/result.mapbench.zip --publish`. Use `--no-publish-image` to keep a recorded screenshot private. Reimport preserves publication settings.
- `python -m server --db path/to/dashboard.sqlite3 publish-result RUN_ID` publishes an existing run after an upload. The command requires local database access and leaves its screenshot publication setting intact.
- The server validates ZIP member names, sizes, SHA-256 checksums, the result schema, and screenshots. Result ZIP v1 stores members uncompressed. The PNG limit is 8,192 pixels along either edge and 16,777,216 pixels in total. Public PNGs retain pixel and transparency data after metadata removal.
- **Security** controls visitor access to hardware details. The setting applies immediately to published run lists, run details and computer specifications. It starts enabled and a saved administrator choice persists across restarts. Pass `--no-public-hardware` to choose a private starting value for an installation with no saved hardware choice.
- `GET api/runs` defaults to the latest 500 runs. `limit` can be from 1 to 2000. Pass `nextCursor` as `after` to fetch the next page. Bundle and screenshot URLs are relative to the canonical panel address.
- `GET api/contexts` lists the shared benchmark, currently bundled applications and applications with published application-only measurements. Each area has an `id` and `name` and can provide `shortName` and `translations`. Pass `context=shared` or, for example, `context=app%3Asample-viewer` to `api/runs`, `api/scenarios`, `api/targets` and `api/computers`. Keep the context when following a page cursor. Runs and scenarios expose `applicationId` for application-only entries and null for the shared benchmark.
- `deviceComparisonKey` groups runs from one suite and computer with matching scenario version, shared input hashes, timing, rendering adapter, drawing size and display conditions. It is null when the run lacks pairing evidence. The dashboard uses this key to align applications and only compares FPS values that represent the same kind of frame event. Previously uploaded suites can participate when their original archives contain the required evidence.
- `POST api/runs/delete` accepts a JSON `runIds` array and deletes the selected runs in one transaction. It requires an administrator session and its CSRF token. The `deleted` array contains the IDs removed by the request. Each deletion is recorded in the audit log.
- `POST api/runs/publish` accepts a JSON `runIds` array and publishes the selected runs in one transaction. It requires an administrator session and its CSRF token. `published` counts the runs that became visible and each change is recorded in the audit log. Screenshot visibility is a separate setting.
- `GET api/computers` groups published runs by computer name, ignoring case and surrounding whitespace. Each entry gives the number of published runs and the latest run's ID and timestamp. Active administrators can always see specifications. Everyone else can see them when public hardware visibility is enabled.
- The specifications come from a single published run. The service prefers the latest run that recorded RAM module data and falls back to the latest run with any specification. The snapshot shows its own run ID, timestamp and coverage. Private hardware identifiers are excluded.

`GET api/admin/security` returns `publicHardware` and `autoPublishMachineRuns`. `POST api/admin/security` accepts either or both Boolean fields, records the submitted settings in the audit log, and returns both effective values. Both requests require an active administrator session. Saving also requires its CSRF token.

## Security activity and measurement reports

Filter security events with `action=login|manual_upload|machine_upload|client_bundle` and/or `outcome=success|failure`. Apply the same filters when following a pagination cursor.

An administrator with an active session and CSRF token can publish a portable Windows ZIP by sending `Content-Type: application/zip` and a known Content-Length to `POST api/admin/client-bundle`. Read the active package using `GET api/admin/client-bundle`. The public run feed provides a download URL for the current SHA-256. Use `--bundle-directory PATH` to select the archive store.

### Publish selected Windows client packages

Open **Client releases** as an administrator. Upload a Windows client base, the application components, and any shared components they need. Select one version of each component for the draft, then choose the applications and optionally a subset of scenarios for each named package. **Add standard recipes** creates a package for each selected application. It also creates a shared comparison package when multiple selected applications can run a common scenario. Every release includes a **Full package** with all selected applications and available scenarios.

Save the draft and prepare the ZIPs. Review the generated contents and sizes, then publish. The package list and catalog take effect together. A failed or interrupted build leaves the published release available. Update each application by uploading its new component once and selecting that version in the draft.

Use browser uploads for components up to 1 GiB. For larger components, place the ZIP in the archive store's `inbox/` subdirectory and import it by filename. Finish copying the file before importing it. The server requires room for the uploaded components, the prepared ZIPs and the existing releases. Back up the entire archive store along with the database so the component library, draft and published downloads can be recovered.

- `GET api/client-bundles` lists the current selectable ZIPs, their contents and digest-bound download URLs.
- `GET api/release?bundle=<id>` supplies the update offer for one named package. `GET api/release` supplies the Full package using the legacy download URL.
- Admin API routes live under `api/admin/client-releases`. Use `POST components` for a ZIP, `POST import` for an inbox filename, and `POST draft`, `POST build`, and `POST publish` for the revisioned workflow. Write requests require the admin session and CSRF token.

The legacy ZIP and watched file can serve the first download before a managed release is published. Once a managed release is active, use **Client releases** for subsequent publications.

Every scenario in a published client ZIP requires a valid reference PNG. The manifest's `expectedImage` path takes precedence over `examples/reference/scenarios/<id>/<version>.png`. The panel reports the missing or broken path during package validation. An existing scenario definition can gain its first screenshot with the same version when its executable inputs and manifest still match.

`GET api/scenarios` returns catalog references keyed by scenario ID and version. `currentBundle` identifies the active references. Each entry lists the benchmark periods of its published runs, including a standalone group for runs with no assigned period. Administrators can request `?manage=1` for all saved runs and the published subset.

`GET api/admin/security/events` lists up to 50 of the latest login and upload attempts. Supply the returned `nextBefore` as `before` for the next page. The panel retains the most recent 10,000 entries. It records UTC timestamps, action, outcome, HTTP status, reason code, available identity, and client IP. Historic successful sign-ins and submissions migrated from earlier databases retain their timestamp and have no IP. Failed attempts start with this release. Security activity is available only to administrators after the initial password change and is included in a full server backup.

For a reverse proxy, repeat `--trusted-proxy IP` for each trusted peer, configure that proxy to overwrite `X-Real-IP`, and restrict backend access to it. The default is to log and rate-limit by the direct TCP peer address.

Administrators can download reports at `api/admin/reports/pdf`, `csv`, `xlsx` and `md` or `md-zip` under the same reports prefix. These exports include hidden and published measurements. PDF pages include available screenshots with their run IDs. The Markdown ZIP contains relative image links and the original validated PNGs. XLSX includes a separate worksheet of individual samples. Use the SQLite metrics export to seed a new installation.

## Benchmark periods and upload windows

An administrator controls the site-wide upload switch and creates benchmark periods using inclusive UTC dates. Dates among periods cannot overlap. Before creating a period, publish a managed client release with period support and select it. Its base must declare `"benchmarkPeriodVersion": 1` in `package.json`, and all its published ZIPs must be available. The period records the published packages, target and scenario versions, and measurement input digests. Its release is fixed, while the period name, dates and grace days can be edited. Older periods without a fixed release keep their receiving-date assignment. With no period configured, legacy runs remain standalone.

The administration endpoint `GET api/sprints` includes the available release and the active and next periods. `POST api/sprints` and `POST api/sprints/ID` accept `name`, `startDate`, `endDate` and optional `releaseId` and `graceDays`. The defaults are zero extra days and a maximum of 90. Requests that change state require the admin session's CSRF token.

`GET api/benchmark-periods` lists the fixed releases. The URLs under `download/period/ID/PACKAGE` remain usable after new publications. Each ZIP carries a `studio-benchmark-period.json` marker, which the Windows runner records in its results. The server verifies the original release, package, selected launch executable or entry file, and measurement inputs. The server validates each file in the binding's dataset checksum manifest. It accepts uploads up to the original period's deadline, including grace, and returns that period's receipt on duplicate delivery. An unstamped client must use the period's download to participate in a period with a fixed release.

Client ZIP download responses advertise byte ranges and a strong SHA-256-based `ETag` for the exact served archive. A downloader can resume a single byte range with `Range` and the original `If-Range` tag. A different tag returns the complete current archive on routes whose release has changed. Historical period URLs keep serving their own archive.

Managed packages built with an artifact-aware client base also carry `studio-benchmark-artifacts.json`. The inventory binds application executables, web code, Java classes and libraries listed for that target to the release snapshot. The server checks the artifact identity reported by the client against the pinned release.

Keep the archive store alongside a full server backup. Period ZIP generation is on demand and requires room for a copy of the selected release package.

## Upload from a benchmark client

The Windows client reuses its DPAPI-protected credential for the current Windows user and upload URL. On first send it can enroll automatically through a direct loopback connection to a loopback panel address. For remote first-send enrollment, use HTTPS or configure the portable panel's direct network HTTP listener, and allow only your access-controlled lab or VPN client ranges. Set `BENCHMARK_STUDIO_ENROLLMENT_NETWORKS` to comma-separated CIDRs or IP addresses. The `serve --enrollment-networks` option overrides the environment, and an explicit empty value disables remote enrollment.

Behind an HTTPS reverse proxy, set `--trusted-proxy` to the specific connecting proxy and have it overwrite `X-Real-IP` with its observed client address. Keep the backend accessible only to the proxy. Missing, multiple or invalid client address headers from a trusted proxy deny enrollment. Anyone with access to an allowed network can enroll a new upload-only credential. Removing a subnet stops new automatic registrations from that subnet. To stop an existing sender, revoke its machine credential.

Direct network HTTP checks the connecting workstation's IP against the enrollment ranges. Pairing and enrollment on this listener require a direct connection to the configured origin without proxy address headers.

The client sends the display `name`, a random v4 UUID `installationId` and a newly generated 256-bit upload `token` to `POST api/machine-enrollment`. The server stores the token hash, permits separate installations with the same display name and returns a machine ID. A new registration returns 201. Retrying with the same installation ID and active token returns 200. Using a different token for an existing installation or using a revoked credential returns 409. Older clients can still send just `name` and `token` with their existing name conflict behavior. Each source IP may register up to eight new credentials per hour. A 429 response includes `Retry-After`.

When decommissioning a PC, revoke its credential and withdraw its access to the enrollment network. A participant with network access can enroll a new installation.

For administrator-managed enrollment, use **Security → Pair a desktop client** and provision its one-time code with the client's `scripts/send-result.ps1 -Root . -PairCodeFromStdin` command, or issue and register a unique credential through your deployment tooling.

```powershell
python -m server create-machine windows-bench-01 --token-file data/windows-bench-01.token
python -m server revoke-machine MACHINE_ID
```

Use a unique token for each installation. Deliver the issued file through your trusted deployment process and run `scripts/send-result.ps1 -Root . -RegisterTokenFile PATH` once under the benchmark Windows account on that device. Secure deployment tooling can pipe the token to `-RegisterTokenFromStdin` instead. The client protects it with DPAPI and binds it to the destination URL. Retire the enrollment file after registration. Client ZIPs contain no upload credentials. A credential holder can submit also from another program running under that identity. For revocation, use the ID returned by create-machine.

Send `POST api/machine-upload` under the panel base path with the raw result ZIP, `Content-Type: application/zip`, and `Authorization: Bearer TOKEN`. A new run returns 201. Repeating the same content returns 200. Different content for an existing run ID returns 409. Missing or revoked credentials return 401. Each machine credential grants upload access only. The server stores the token hash.

A suite receipt includes `count` and, when all its measurements remain stored, `publishedCount`. Standalone machine upload receipts also include `publishedCount`. This reports how many measurements are visible when the receipt is issued, including after a duplicate upload. The desktop can refresh a suite's live public count with `GET api/suites/SUITE_ID/publication`. The route returns only `publishedCount`. It returns zero for an unknown suite or a fully private suite.

Both upload routes return HTTP 403 with `code: "uploads_closed"` when the global switch is off or `code: "outside_upload_window"` when no configured benchmark period accepts the request date. Keep rejected result packages locally and retry when uploads reopen. Upload receipts include the original `sprintId` and the associated `sprintName`.

The default four-hour wait applies independently to each account or machine credential, original benchmark period and application scope. Each application-specific benchmark has its own wait. Shared benchmarks use their own scope, including shared scenarios measured on a single application. Standalone results use a separate period scope. A suite counts once, and repeating a delivered archive returns the original receipt. The administration page lists the sender's active waits and lets administrators reset them together.

## Export metrics and restore a fresh installation

**Export metrics backup** in administration downloads `benchmark-studio-metrics.sqlite3`. It preserves original result archives, screenshots, run visibility, benchmark periods, release bindings and assignments, the upload policy, saved Security settings and administrator-edited scenario reference content. Keep the export private because it includes hidden runs and unpublished attachments. Account and machine credentials, sessions and audit logs belong to the separate full server backup. If a backup has no saved Security settings, the destination's starting values apply.

You can also export through the CLI while the service is running:

```sh
python -m server --db data/dashboard.sqlite3 export-metrics backups/benchmark-studio-metrics.sqlite3
```

Install the service files on the replacement server and restore to a new database path before starting the server. Create a new administrator and configure the bundle separately.

```sh
python -m server --db data/new-dashboard.sqlite3 seed-metrics backups/benchmark-studio-metrics.sqlite3
python -m server --db data/new-dashboard.sqlite3 create-user admin
python -m server --db data/new-dashboard.sqlite3 serve --base-path /test --bundle /srv/benchmark/benchmark-studio-windows-x64.zip --bundle-version 0.8.9
```

To combine initial import and startup, pass `serve --initial-data backups/benchmark-studio-metrics.sqlite3` to a fresh database. The service validates the export and every original result package before listening. Initial import requires an unused database path. Leave the initial-data flag out on subsequent starts. Account provisioning can also run through `create-user` after this one-step startup.

**Download server backup** in administration includes accounts, machine authorization, run data and audit logs. Restore a full backup into a new path with `python -m server --db data/restored.sqlite3 restore backups/benchmark-studio-backup.sqlite3`. Reauthenticate after restoration.

Back up the managed client ZIP directory alongside the database. On the replacement server, restore that directory and set `serve --bundle-directory` to its location, or publish the original client ZIP again. If you rely on the default directory, use the restored database filename followed by `.bundles`.

## Offline installation

Prepare dependencies on a connected machine with the same Python version and platform. Run `python -m pip download -r server/requirements.txt -d wheels`. Install on the server with `python -m pip install --no-index --find-links wheels -r server/requirements.txt`. Keep `server/`, `dashboard/`, and `schemas/` next to each other.

The public run feed includes the current period name and inclusive UTC dates under `activePeriod`, or null when no period covers today. This field remains available while uploads are paused. Summaries and reports use the selected FPS method, including a recorded zero. Earlier archives use their HUD OCR reading when available. When FPS is unknown, `effectiveFps` is null and `effectiveFpsReason` contains the approved failure reason or the generic `measurement_unavailable`. Metrics backup and restore retain the original ZIP bytes.

If the Custom counter misses its final report after a full measurement window, confirmed frame events can establish a minimum FPS over the entire configured duration. For these runs `effectiveFpsScope` is `observed_frame_lower_bound`, `effectiveFpsCount` is the observed count, `effectiveFpsWindowMs` is the full duration and `effectiveFpsReason` retains `custom_frame_report_missing`. This calculation also applies to stored archives with a matching frame timeline. The target's original counter fields stay empty and the run retains its partial status.

With hardware visibility, the run feed and details expose `renderGpu` for a verified Chrome ANGLE Direct3D11, Java2D, SDL OpenGL or JOGL renderer. The server checks that its hardware identity and GPU process match Windows 3D evidence collected in the target process tree during the measurement. `renderGpuStatus` is `verified`, `unavailable`, or null when no probe was recorded. The GPU chart uses the confirmed renderer even when the run also has activity on other GPUs. A run with an unavailable renderer stays out of the GPU chart. Earlier archives without a renderer probe use their existing single-adapter attribution when available. `gpu`, `gpuStatus`, and the detail's `activeGpuNames` describe Windows process activity. Adapter identifiers and process IDs stay in the original private archive.

## Live Windows releases

The server watches the configured bundle path or `downloads/Benchmark-Studio.zip` while running. Place large releases under a temporary name in the same directory and rename them into place once the copy finishes. On-disk imports accept ZIP64 archives up to 64 GiB and 128 GiB total uncompressed data. The administrator's browser upload limit is 1 GiB. The package manifest supplies the displayed version.

The public `GET /api/release` response returns `bundle` with the downloadable byte count, SHA-256 and digest-bound URL, plus `sourceSha256` identifying its original archive. `GET /api/targets` returns application versions and their compatible scenarios. Counts respect the viewer's run visibility.

In **Manage benchmarks → Catalog availability**, administrators can archive and restore individual application and scenario versions. Published measurements retain their history. The archive setting applies to an exact version, including when a later ZIP includes that version again. Restoring a version in the current package makes it available in the active catalog. Restoring an older version clears its archive setting so a future package can activate it. Use ZIP publication to change the Windows client package itself. A full server backup retains the archive settings.
