"""Portable client validation and authenticated release publication."""

from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from http.client import HTTPConnection, RemoteDisconnected
from io import BytesIO
import json
import os
from pathlib import Path
import struct
import tempfile
from threading import Event, Thread
from time import monotonic, sleep, time
import unittest
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile
import zlib

from .bundles import BUNDLE_LIMIT, InvalidBundle, benchmark_inputs, inspect_archive, personalize_archive
from .http import Bundle, Handler, Server
from .result_fixture import legacy_package, pack
from .store import Store
from .targets import read_targets

REFERENCE_PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de"
    "0000000c49444154789c6390ebb1010001b200e7985e1b9d0000000049454e44ae426082"
)


def client_zip(release="0.8.0", scenario_version="1.0.0", name="Measure locally", extra=(), compression=ZIP_STORED,
               target_version="1.0", target_fields=None, scenario_fields=None, empty_catalog=False, reference=REFERENCE_PNG, package_fields=None):
    stream = BytesIO()
    executable = b"MZ" + bytes(58) + b"\x40\x00\x00\x00PE\x00\x00\x64\x86"
    target = {"schemaVersion": 1, "id": "sample", "version": target_version, "name": "Sample local app",
              "kind": "native", "entry": "examples/native/sample.exe", "windowTitle": "Sample", "capabilities": ["timed"],
              **(target_fields or {})}
    scenario = {"schemaVersion": 1, "id": "sample", "version": scenario_version, "name": name,
                "workload": "timed", "dataVersion": "test-v1", "warmupMs": 0, "durationMs": 1000,
                **(scenario_fields or {})}
    with ZipFile(stream, "w", compression) as archive:
        archive.writestr("benchmark-studio.exe", executable)
        archive.writestr("package.json", b"\xef\xbb\xbf" + json.dumps({
            "application": release, "target": "x86_64-pc-windows-gnu", **(package_fields or {}),
        }).encode())
        archive.writestr("scripts/measure.ps1", "# Measure")
        archive.writestr("scripts/ui.ps1", "# Studio")
        if not empty_catalog:
            archive.writestr("schemas/catalog/targets/sample.json", json.dumps(target))
            archive.writestr("schemas/catalog/scenarios/sample.json", json.dumps(scenario))
            archive.writestr("examples/native/sample.exe", executable)
            if reference is not None:
                fallback = f"examples/reference/scenarios/{scenario['id']}/{scenario['version']}.png"
                archive.writestr(scenario.get("expectedImage", fallback), reference)
        for path, data in extra:
            archive.writestr(path, data)
    return stream.getvalue()


def component_zip(kind, identifier, dependencies=(), *, version=None, benchmark_period=False):
    stream = BytesIO()
    with ZipFile(stream, "w") as target:
        version = version or ("0.8.0" if kind == "base" else "1.0")
        target.writestr("component.json", json.dumps({
            "schemaVersion": 1, "kind": kind, "id": identifier, "version": version,
            "dependencies": list(dependencies),
        }))
        if kind == "base":
            with ZipFile(BytesIO(client_zip(release=version, empty_catalog=True))) as source:
                for entry in source.namelist():
                    body = source.read(entry)
                    if entry == "package.json" and benchmark_period:
                        body = json.dumps({**json.loads(body), "benchmarkPeriodVersion": 1})
                    target.writestr(entry, body)
                target.writestr("scripts/client-update.ps1", "# updater fixture")
                target.writestr("scenario-policy.json", json.dumps({"requireAllScenarios": True}))
                for name in ("BenchmarkStudio.App.exe", "WebView2Loader.dll", "Start Benchmark Studio.cmd",
                             "Preview Parcel Lab.cmd", "START-HERE.txt"):
                    target.writestr(name, "desktop fixture")
        else:
            manifest = {
                "schemaVersion": 1, "id": identifier, "version": version, "name": identifier,
                "kind": "native", "entry": f"examples/native/{identifier}.exe",
                "windowTitle": identifier, "capabilities": ["timed"],
            }
            binding = f"examples/native/{identifier}.json"
            target.writestr(f"schemas/catalog/targets/{identifier}.json", json.dumps(manifest))
            target.writestr(manifest["entry"], f"Fixture {identifier} {version}")
            target.writestr(binding, json.dumps({"target": identifier}))
            target.writestr("schemas/catalog/scenarios/portable-test.json", json.dumps({
                "schemaVersion": 1, "id": "portable-test", "version": "1.0", "name": "Portable test",
                "workload": "timed", "dataVersion": "test-v1", "warmupMs": 0, "durationMs": 1000,
                "targetFiles": {identifier: binding},
            }))
            target.writestr("examples/reference/scenarios/portable-test/1.0.png", REFERENCE_PNG)
    return stream.getvalue()


class ClientBundleTest(unittest.TestCase):
    route = "/api/admin/client-bundle"
    prefix = "/test"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="bundle-acceptance-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.directory = self.root / "releases"
        self.store = Store(self.root / "data.sqlite3")
        self.password = "test-sign-in-secret"
        self.store.set_user("admin", "admin", self.password)
        self.store.set_user("uploader", "uploader", self.password)
        self.fallback = self.root / "configured.zip"
        self.fallback.write_bytes(client_zip("0.7.0"))
        self.configured = Bundle(self.fallback, "0.7.0")

    @contextmanager
    def service(self, *, personalize=False, origin=None, bundle_source=None):
        configured = self.configured if bundle_source is None else None
        with Server(("127.0.0.1", 0), self.store, "http://127.0.0.1", configured, base_path=self.prefix,
                    bundle_directory=self.directory, personalize_client=personalize, bundle_source=bundle_source) as server:
            self.port = server.server_port
            server.origin = origin or f"http://127.0.0.1:{self.port}"
            server.authority = server.origin.split("//", 1)[1]
            self.authority = server.authority
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield server
            finally:
                server.shutdown()
                thread.join()

    def request(self, method, path, data=None, headers=None):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=15)
        try:
            connection.request(method, self.prefix + path, body=data, headers={"Host": self.authority, **(headers or {})})
            response = connection.getresponse()
            body = response.read()
            if response.getheader("Content-Type", "").startswith("application/json"):
                body = json.loads(body)
            return response.status, dict(response.getheaders()), body
        finally:
            connection.close()

    def login(self, account="admin"):
        status, headers, identity = self.request("POST", "/api/login", json.dumps({
            "username": account, "password": self.password,
        }), {"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        return {"Cookie": headers["Set-Cookie"].split(";")[0], "X-CSRF-Token": identity["csrf"]}

    def publish(self, package, headers=None):
        return self.request("POST", self.route, package, {"Content-Type": "application/zip", **(headers or {})})

    def wait_for_release(self, version, source_digest=None):
        deadline = monotonic() + 8
        while monotonic() < deadline:
            metadata = self.request("GET", "/api/release")[2]
            bundle = metadata["bundle"]
            if bundle and bundle["version"] == version and (not source_digest or metadata["sourceSha256"] == source_digest):
                return bundle
            sleep(0.02)
        self.fail(f"The disk release {version} was not published.")

    def test_benchmark_inputs_use_the_launched_java_class_and_untimed_data(self):
        archive = self.root / "java.zip"
        archive.write_bytes(client_zip(
            target_fields={"kind": "java", "entry": "examples/classes",
                           "mainClass": "fixture.Benchmark", "capabilities": ["icons"]},
            scenario_fields={"workload": "icons"},
            extra=[("examples/classes/fixture/Benchmark.class", b"java class"),
                   ("schemas/catalog/scenarios/second.json", json.dumps({
                       "schemaVersion": 1, "id": "second", "version": "1.0.0", "name": "Second scenario",
                       "workload": "icons", "dataVersion": "test-v1", "warmupMs": 0, "durationMs": 1000,
                   })),
                   ("examples/shared/positions.tsv", b"shared geometry"),
                   ("examples/shared/workload.cfg", b"shared config")],
        ))
        identities = benchmark_inputs(archive)
        self.assertEqual(set(identities), {"sample", "second"})
        self.assertEqual(identities["sample"], identities["second"])
        self.assertEqual(identities["sample"], {"sample": {
            "version": "test-v1", "sha256": {
                "targetEntry": sha256(b"java class").hexdigest(),
                "positions.tsv": sha256(b"shared geometry").hexdigest(),
                "workload.cfg": sha256(b"shared config").hexdigest(),
            },
        }})

    def test_pinning_verifies_actual_geometry_in_a_dataset_with_nested_checksums(self):
        root = "examples/shared/workload/"
        definition = b'{"geometry":{"lines":"sample/routes.json"}}'
        geometry = b'{"points":[[0,0],[1,1]]}'
        manifest = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name, data in (
            ("sample/stress.json", definition), ("sample/routes.json", geometry),
        )).encode()
        binding = {"catalogDefinition": root + "sample/stress.json", "datasetSha256": sha256(manifest).hexdigest()}
        package = self.root / "dataset.zip"

        def write_package(routes):
            package.write_bytes(client_zip(
                scenario_fields={"targetFiles": {"sample": "examples/native/sample.json"}},
                extra=[("examples/native/sample.json", json.dumps(binding)), (root + "sample/stress.json", definition),
                       (root + "checksums/stress.sha256", manifest), (root + "sample/routes.json", routes)],
            ))

        write_package(geometry)
        self.assertIn("scenarioFile", benchmark_inputs(package)["sample"]["sample"]["sha256"])
        binding["datasetRoot"] = root
        write_package(geometry)
        self.assertIn("scenarioFile", benchmark_inputs(package)["sample"]["sample"]["sha256"])
        write_package(geometry + b" ")
        with self.assertRaisesRegex(InvalidBundle, "Benchmark dataset checksum failed for sample/routes.json"):
            benchmark_inputs(package)

    def test_two_sprint_packages_keep_original_binding_and_recover_a_lost_receipt(self):
        releases = "/api/admin/client-releases"
        sprints = "/api/sprints"
        token = "mbm_" + "s" * 43
        machine = {"Authorization": "Bearer " + token, "Content-Type": "application/zip"}
        self.store.create_machine("Sprint fixture", token)
        today = datetime.now(UTC).date()
        prior = today - timedelta(days=1)
        with self.service() as server:
            admin = self.login()

            def post(route, body):
                return self.request("POST", route, json.dumps(body), {"Content-Type": "application/json", **admin})

            def publish_release(revision, version, *, capable):
                components = []
                for content in (component_zip("base", "studio", version=version, benchmark_period=capable),
                                component_zip("target", "alpha", version=version)):
                    status, _, response = self.request("POST", releases + "/components", content,
                                                       {"Content-Type": "application/zip", **admin})
                    self.assertEqual(status, 201, response)
                    components.append(response["component"]["sha256"])
                recipe = {"id": "alpha", "name": "Alpha", "targetIds": ["alpha"], "scenarioIds": ["portable-test"]}
                status, _, response = post(releases + "/draft", {"revision": revision - 1,
                                            "components": components, "recipes": [recipe]})
                self.assertEqual(status, 200, response)
                status, _, response = post(releases + "/build", {"revision": revision})
                self.assertEqual(status, 202, response)
                deadline = monotonic() + 8
                while monotonic() < deadline:
                    job = self.request("GET", releases, headers=admin)[2]["job"]
                    if job["state"] != "building":
                        break
                    sleep(0.02)
                self.assertEqual(job["state"], "ready", job)
                status, _, response = post(releases + "/publish", {"revision": revision, "jobId": job["id"]})
                self.assertEqual(status, 200, response)
                available = self.request("GET", sprints, headers=admin)[2]["availableRelease"]
                self.assertEqual(available["benchmarkPeriodVersion"], int(capable))
                self.assertTrue(available["packagesAvailable"])
                return job["id"]

            def create_period(name, day, release, grace, expected=201):
                status, _, period = post(sprints, {"name": name, "startDate": str(day), "endDate": str(day),
                                                   "releaseId": release, "graceDays": grace})
                self.assertEqual(status, expected, period)
                return period

            def downloads(period):
                data = self.request("GET", "/api/benchmark-periods")[2]
                item = next(p for p in data["periods"] if p["id"] == period["id"])
                info = next(b for b in item["bundles"] if b["id"] == "alpha")
                status, _, body = self.request("GET", "/" + info["url"])
                self.assertEqual(status, 200)
                with ZipFile(BytesIO(body)) as zipped:
                    marker = json.loads(zipped.read("studio-benchmark-period.json"))
                    hashes = {
                        "targetEntry": sha256(zipped.read("examples/native/alpha.exe")).hexdigest(),
                        "scenarioFile": sha256(zipped.read("examples/native/alpha.json")).hexdigest(),
                    }
                return info, body, marker, hashes

            def result(version, marker, hashes):
                run_id, suite_id = str(uuid4()), str(uuid4())
                with ZipFile(BytesIO(legacy_package())) as old:
                    report = json.loads(old.read("result.json"))
                    capture = old.read("capture.png")
                report.update(runId=run_id, target={"id": "alpha", "kind": "native", "version": version},
                              runtime={"kind": "native", "version": "1.0"},
                              scenario={"id": "portable-test", "version": "1.0"},
                              data={"version": "test-v1", "sha256": hashes},
                              benchmarkSuite={"id": suite_id, "index": 1, "count": 1})
                if marker:
                    report["benchmarkPeriod"] = marker
                member = pack({"result.json": json.dumps(report).encode(), "capture.png": capture})
                archive = BytesIO()
                with ZipFile(archive, "w", ZIP_STORED) as suite:
                    suite.writestr("suite.json", json.dumps({"schemaVersion": 1, "suiteId": suite_id, "count": 1}))
                    suite.writestr(f"{run_id}.benchmark.zip", member)
                return suite_id, run_id, archive.getvalue()

            def upload(body, when=today):
                with patch("server.http.datetime", wraps=datetime) as clock:
                    clock.now.return_value = datetime.combine(when, datetime.min.time(), UTC)
                    return self.request("POST", "/api/machine-upload", body, machine)

            obsolete = publish_release(1, "0.7.1", capable=False)
            self.assertEqual(create_period("Incompatible", prior, obsolete, 1, 409)["code"], "sprint_release_incompatible")
            one = publish_release(2, "0.8.0", capable=True)
            scoped_zip = server.client_releases._output(one, "alpha")
            parked = scoped_zip.with_suffix(".offline")
            scoped_zip.rename(parked)
            try:
                incomplete = self.request("GET", sprints, headers=admin)[2]["availableRelease"]
                self.assertFalse(incomplete["packagesAvailable"])
                self.assertEqual(create_period("Missing ZIP", prior, one, 1, 409)["code"], "sprint_release_unavailable")
            finally:
                parked.rename(scoped_zip)
            first = create_period("Sprint one", prior, one, 1)
            original = downloads(first)
            two = publish_release(3, "0.9.0", capable=True)
            second = create_period("Sprint two", today, two, 0)
            with patch("server.store.datetime", wraps=datetime) as clock:
                for day, selected, versions in ((prior, first["id"], {"0.8.0", "0.9.0"}),
                                                (today, second["id"], {"0.9.0"}),
                                                (today + timedelta(days=1), None, {"0.9.0"})):
                    clock.now.return_value = datetime.combine(day, datetime.min.time(), UTC)
                    self.assertEqual(self.request("GET", "/api/benchmark-periods")[2]["activePeriodId"], selected)
                    targets = self.request("GET", "/api/targets?context=shared")[2]["targets"]
                    self.assertEqual({t["version"] for t in targets if t["id"] == "alpha"}, versions)
            new = downloads(second)
            server.client_releases.period_download_cache.clear()
            for generated in (server.client_releases.directory / "periods" / first["id"]).glob("*.zip"):
                generated.unlink()
            self.assertEqual(downloads(first), original)
            self.assertNotEqual(sha256(original[1]).digest(), sha256(new[1]).digest())
            self.assertEqual(original[0]["targets"][0]["version"], "0.8.0")
            self.assertEqual(new[0]["targets"][0]["version"], "0.9.0")
            self.assertEqual(original[2]["sprintId"], first["id"])
            self.assertEqual(new[2]["sprintId"], second["id"])
            self.assertEqual(post(sprints + "/" + first["id"], {"name": first["name"], "startDate": str(prior),
                                 "endDate": str(prior), "releaseId": two})[2]["code"], "sprint_release_locked")
            self.assertEqual(post("/api/admin/security", {"autoPublishMachineRuns": False})[0], 200)
            case = [
                ("unstamped", "0.8.0", None, original[3], today, "sprint_context_required"),
                ("expired", "0.8.0", original[2], original[3], today + timedelta(days=1), "sprint_upload_expired"),
                ("early", "0.9.0", new[2], new[3], prior, "sprint_not_started"),
                ("wrong release", "0.8.0", {**original[2], "sprintId": second["id"]}, original[3],
                 today, "sprint_package_mismatch"),
                ("wrong app version", "0.8.0", new[2], new[3], today, "sprint_catalog_mismatch"),
                ("old inputs", "0.9.0", new[2], original[3], today, "sprint_inputs_mismatch"),
            ]
            for label, version, marker, hashes, when, code in case:
                with self.subTest(label=label):
                    status, _, body = upload(result(version, marker, hashes)[2], when)
                    self.assertEqual((status, body.get("code")), (403, code), body)

            first_suite, first_run, late = result("0.8.0", original[2], original[3])
            status, _, receipt = upload(late)
            self.assertEqual(status, 201, receipt)
            self.assertEqual((status, receipt["id"], receipt["sprintId"], receipt["publishedCount"]),
                             (201, first_suite, first["id"], 0))
            self.assertEqual(self.request("GET", f"/api/suites/{first_suite}/publication")[2], {"publishedCount": 0})
            self.assertNotIn("firstPublishedRunId", receipt)
            self.assertEqual(self.request("GET", f"/api/suites/{first_suite}/publication?first=1")[2], {"publishedCount": 0})

            second_suite, second_run, current = result("0.9.0", new[2], new[3])
            respond = Handler._json

            def lose_response(handler, status, data, **options):
                if status == 201 and data.get("id") == second_suite:
                    raise ConnectionAbortedError("simulated response loss after database commit")
                return respond(handler, status, data, **options)

            with patch.object(Handler, "_json", lose_response), self.assertRaises(RemoteDisconnected):
                upload(current)
            status, _, receipt = upload(current, today + timedelta(days=1))
            self.assertEqual((status, receipt["id"], receipt["duplicate"], receipt["sprintId"]),
                             (200, second_suite, True, second["id"]))
            self.assertEqual(post("/api/runs/publish", {"runIds": [first_run, second_run]})[0], 200)
            self.assertEqual(self.request("GET", f"/api/suites/{second_suite}/publication")[2], {"publishedCount": 1})
            self.assertEqual(self.request("GET", f"/api/suites/{second_suite}/publication?first=1")[2],
                             {"publishedCount": 1, "firstPublishedRunId": second_run})
            self.assertEqual(upload(current, today + timedelta(days=1))[2]["firstPublishedRunId"], second_run)
            self.assertEqual(self.request("GET", f"/api/suites/{uuid4()}/publication")[2], {"publishedCount": 0})
            public = self.request("GET", "/api/runs")[2]["runs"]
            self.assertCountEqual([(item["id"], item["sprintId"]) for item in public],
                                  [(first_run, first["id"]), (second_run, second["id"])])

            metrics = self.root / "period-metrics.sqlite3"
            restored = self.root / "restored-period-metrics.sqlite3"
            self.store.export_metrics(metrics)
            Store.restore_metrics(metrics, restored)
            self.assertEqual(Store(restored).sprint_packages(), self.store.sprint_packages())
            self.assertEqual(Store(restored).published_suite_count(second_suite), 1)

    def test_client_release_drafts_and_profile_downloads(self):
        route = "/api/admin/client-releases"
        public = "/api/client-bundles"
        fixtures = {(kind, identifier): component_zip(kind, identifier) for kind, identifier in
                    (("base", "studio"), ("target", "alpha"), ("target", "beta"))}

        def change(operation, body, admin):
            return self.request("POST", route + "/" + operation, json.dumps(body),
                                {"Content-Type": "application/json", **admin})

        def prepared(admin):
            deadline = monotonic() + 8
            while monotonic() < deadline:
                job = self.request("GET", route, headers=admin)[2]["job"]
                if job["state"] != "building":
                    return job
                sleep(0.02)
            self.fail("Release preparation did not finish.")

        def upload(kind, identifier, admin):
            status, _, data = self.request("POST", route + "/components", fixtures[kind, identifier],
                                           {"Content-Type": "application/zip", **admin})
            self.assertEqual(status, 201, data)
            return data["component"]["sha256"]

        with self.service() as server:
            self.assertEqual(self.request("GET", route)[0], 401)
            self.assertEqual(self.request("GET", public)[2]["bundles"], [])
            self.assertEqual(self.request("GET", "/api/release")[2]["bundle"]["version"], "0.7.0")
            uploader = self.login("uploader")
            self.assertEqual(change("build", {"revision": 0}, uploader)[0], 403)
            admin = self.login()
            self.assertEqual(change("build", {"revision": 0}, {"Cookie": admin["Cookie"]})[0], 403)
            components = [upload(kind, identifier, admin) for kind, identifier in fixtures]
            self.assertEqual(upload("target", "alpha", admin), components[1])
            recipes = [{"id": "alpha", "name": "Alpha benchmarks", "targetIds": ["alpha"],
                        "scenarioIds": ["portable-test"]}]
            status, _, draft = change("draft", {"revision": 0, "components": components, "recipes": recipes}, admin)
            self.assertEqual(status, 200, draft)
            self.assertEqual(draft["draft"]["revision"], 1)
            self.assertEqual(change("draft", {"revision": 0, "components": [], "recipes": []}, admin)[0], 409)
            self.assertEqual(change("build", {"revision": 1}, admin)[0], 202)
            job = prepared(admin)
            self.assertEqual(job["state"], "ready", job)
            self.assertEqual(self.request("GET", public)[2]["bundles"], [])
            lost = server.client_releases._output(job["id"], "alpha")
            lost.unlink()
            self.assertEqual(change("publish", {"revision": 1, "jobId": job["id"]}, admin)[0], 422)
            self.assertEqual(change("build", {"revision": 1}, admin)[0], 202)
            job = prepared(admin)
            self.assertEqual(job["state"], "ready", job)
            status, _, published = change("publish", {"revision": 1, "jobId": job["id"]}, admin)
            self.assertEqual(status, 200, published)
            self.assertEqual(published["publishedRevision"], 1)
            release = self.request("GET", public)[2]
            self.assertEqual(release["revision"], 1)
            full, alpha = release["bundles"]
            self.assertEqual([target["id"] for target in full["targets"]], ["alpha", "beta"])
            self.assertEqual([target["id"] for target in alpha["targets"]], ["alpha"])
            self.assertEqual(self.request("GET", "/api/release")[2]["bundle"]["sha256"], full["sha256"])
            offer = self.request("GET", "/api/release?bundle=alpha")[2]
            self.assertEqual(offer["bundleId"], "alpha")
            self.assertEqual(offer["bundle"]["sha256"], alpha["sha256"])
            self.assertEqual(self.request("GET", "/download/alpha")[0], 404)
            status, _, contents = self.request("GET", "/" + alpha["url"])
            self.assertEqual(status, 200)
            self.assertEqual(sha256(contents).hexdigest(), alpha["sha256"])
            with ZipFile(BytesIO(contents)) as archive:
                marker = json.loads(archive.read("studio-release.json"))
                self.assertEqual(marker, {"bundleId": "alpha", "sourceSha256": offer["sourceSha256"]})
                self.assertNotIn("examples/native/beta.exe", archive.namelist())
                self.assertEqual(json.loads(archive.read("scenario-policy.json")), {"requireAllScenarios": True})
                for name in ("BenchmarkStudio.App.exe", "WebView2Loader.dll", "Start Benchmark Studio.cmd",
                             "Preview Parcel Lab.cmd", "START-HERE.txt"):
                    self.assertEqual(archive.read(name), b"desktop fixture")
            self.assertEqual(self.publish(client_zip("0.9.0"), admin)[0], 409)
            self.assertIsNone(self.request("GET", "/api/release?bundle=missing")[2]["bundle"])
            invalid = [{**recipes[0], "scenarioIds": ["not-in-catalog"]}]
            self.assertEqual(change("draft", {"revision": 1, "components": components, "recipes": invalid}, admin)[0], 200)
            self.assertEqual(change("build", {"revision": 2}, admin)[0], 202)
            self.assertEqual(prepared(admin)["state"], "failed")
            self.assertEqual(self.request("GET", public)[2], release)
            backup = self.request("GET", "/api/backup", headers=admin)[2]
            snapshot = self.root / "backup.sqlite3"
            snapshot.write_bytes(backup)
            restored = self.root / "restored.sqlite3"
            Store.restore(snapshot, restored)
            self.store = Store(restored)

        with self.service():
            restored = self.request("GET", public)[2]
            self.assertEqual(restored["revision"], 1)
            alpha = restored["bundles"][1]
            status, _, contents = self.request("GET", "/" + alpha["url"])
            self.assertEqual(status, 200)
            with ZipFile(BytesIO(contents)) as archive:
                self.assertEqual(archive.read("panel.url"), ("http://" + self.authority + self.prefix + "/\n").encode())

    def test_update_zip_cannot_replace_active_catalog(self):
        with self.service():
            admin = self.login()
            self.assertEqual(self.publish(client_zip(package_fields={"packageType": "full"}), admin)[0], 201)
            before = self.request("GET", "/api/release")[2]["bundle"]
            for patch in (
                client_zip(package_fields={"packageType": "update"}),
                client_zip(empty_catalog=True, extra=[("BenchmarkStudio.Desktop.exe", b"MZ")]),
                client_zip(empty_catalog=True, package_fields={"distribution": "sample"}),
            ):
                status, _, result = self.publish(patch, admin)
                self.assertEqual((status, result["code"]), (422, "client_bundle_invalid"))
                self.assertEqual(self.request("GET", "/api/release")[2]["bundle"], before)
                self.assertTrue(any(t["current"] for t in self.request("GET", "/api/targets")[2]["targets"]))

    def test_empty_public_catalog_can_be_published_without_erasing_history(self):
        with self.service():
            admin = self.login()
            self.assertEqual(self.publish(client_zip(), admin)[0], 201)
            self.assertEqual(self.publish(client_zip("0.9.0", empty_catalog=True), admin)[0], 201)
            self.assertEqual(self.request("GET", "/api/release")[2]["bundle"]["version"], "0.9.0")
            self.assertFalse(any(target["current"] for target in self.request("GET", "/api/targets")[2]["targets"]))
            scenarios = self.request("GET", "/api/scenarios?manage=1", headers=admin)[2]["scenarios"]
            self.assertTrue(any(scenario["id"] == "sample" and not scenario["currentBundle"] for scenario in scenarios))

    def test_publication_requires_a_valid_reference_screenshot(self):
        with self.service():
            admin = self.login()
            for package in (
                client_zip(reference=None),
                client_zip(reference=REFERENCE_PNG[:33]),
                client_zip(reference=None, scenario_fields={"expectedImage": "examples/custom/sample.png"},
                           extra=[("examples/reference/scenarios/sample/1.0.0.png", REFERENCE_PNG)]),
            ):
                status, _, payload = self.publish(package, admin)
                self.assertEqual(status, 422, payload)
                self.assertIn("reference screenshot", payload["error"])
            self.assertEqual(self.publish(client_zip(), admin)[0], 201)
            scenarios = self.request("GET", "/api/scenarios")[2]["scenarios"]
            sample = next(scenario for scenario in scenarios if scenario["id"] == "sample")
            self.assertTrue(sample["expectedImageUrl"], sample)
            self.assertEqual(self.request("GET", "/" + sample["expectedImageUrl"])[2], REFERENCE_PNG)

    def test_target_reference_uses_catalog_name_and_validates_all_declared_images(self):
        first = "examples/reference/first.png"
        second = "examples/reference/second.png"
        another_target = {
            "schemaVersion": 1, "id": "viewer-two", "version": "1", "name": "Second viewer",
            "kind": "native", "entry": "examples/native/two.exe", "windowTitle": "Second", "capabilities": ["timed"],
        }
        fields = {"expectedImagesByTarget": {"sample": first, "viewer-two": second}, "referenceTargetId": "viewer-two"}

        def release(scenario_fields, first_image=REFERENCE_PNG):
            return client_zip(scenario_version="1.0.1", reference=None, scenario_fields=scenario_fields, extra=[
                ("schemas/catalog/targets/viewer-two.json", json.dumps(another_target)),
                ("examples/native/two.exe", b"entry"), (first, first_image), (second, REFERENCE_PNG),
            ])

        with self.service():
            admin = self.login()
            self.assertEqual(self.publish(release(fields, first_image=b"invalid"), admin)[0], 422)
            self.assertEqual(self.publish(release({**fields, "referenceTargetId": "missing"}), admin)[0], 422)
            self.assertEqual(self.publish(release(fields), admin)[0], 201)
            sample = next(item for item in self.request("GET", "/api/scenarios")[2]["scenarios"]
                          if (item["id"], item["version"]) == ("sample", "1.0.1"))
            self.assertEqual(sample["referenceTargetId"], "viewer-two")
            self.assertEqual(sample["referenceTargetName"], "Second viewer")
            self.assertEqual(self.request("GET", "/" + sample["expectedImageUrl"])[2], REFERENCE_PNG)

    def test_scenario_viewport_is_versioned_and_legacy_results_still_ingest(self):
        viewport = {"width": 1920, "height": 1080}
        legacy = client_zip("0.8.4")
        successor = client_zip("0.8.5", "1.0.1", scenario_fields={"viewport": viewport})
        with self.service():
            admin = self.login()
            self.assertEqual(self.publish(legacy, admin)[0], 201)
            for invalid in (None, {"width": 1920}, {"width": 1920, "height": 1080, "scale": 1},
                            {"width": 1920.0, "height": 1080}, {"width": True, "height": 1080},
                            {"width": -1, "height": 1080}, {"width": 0, "height": 1080}, {"width": 1920, "height": 8193}):
                with self.subTest(viewport=invalid):
                    release = client_zip("0.8.5", "1.0.1", scenario_fields={"viewport": invalid})
                    self.assertEqual(self.publish(release, admin)[0], 422)
            reused = client_zip("0.8.5", scenario_fields={"viewport": viewport})
            self.assertEqual(self.publish(reused, admin)[0], 409)
            self.assertEqual(self.publish(successor, admin)[0], 201)

            with ZipFile(BytesIO(legacy_package())) as archive:
                run = json.loads(archive.read("result.json"))
                run["scenario"] = {"id": "sample", "version": "1.0.0"}
                upload = pack({"result.json": json.dumps(run).encode(), "capture.png": archive.read("capture.png")})
            status, _, receipt = self.request("POST", "/api/upload", upload, {"Content-Type": "application/zip", **admin})
            self.assertEqual(status, 201, receipt)
            catalog = {row["version"]: row for row in self.request("GET", "/api/scenarios")[2]["scenarios"]
                       if row["id"] == "sample"}
            self.assertNotIn("viewport", catalog["1.0.0"])
            self.assertFalse(catalog["1.0.0"]["currentBundle"])
            self.assertEqual(catalog["1.0.1"]["viewport"], viewport)
            self.assertTrue(catalog["1.0.1"]["currentBundle"])
            for version in ("1.0.0", "1.0.1"):
                image_url = catalog[version]["expectedImageUrl"]
                self.assertEqual(self.request("GET", "/" + image_url)[2], REFERENCE_PNG)

    def test_running_service_discovers_new_complete_disk_releases(self):
        source = self.root / "watched.zip"
        initial = client_zip()
        with (patch("server.bundle_drop.POLL_SECONDS", 0.04), patch("server.bundle_drop.STABLE_SECONDS", 0.02),
              self.service(bundle_source=source, personalize=True, origin="http://panel.example.com")):
            self.assertIsNone(self.request("GET", "/api/release")[2]["bundle"])
            source.write_bytes(initial[:-8])
            sleep(0.17)
            self.assertIsNone(self.request("GET", "/api/release")[2]["bundle"])
            source.write_bytes(initial)
            first_digest = sha256(initial).hexdigest()
            first = self.wait_for_release("0.8.0", first_digest)
            status, headers, archive = self.request("GET", "/" + first["url"])
            self.assertEqual(status, 200)
            self.assertEqual(int(headers["Content-Length"]), first["bytes"])
            self.assertEqual(sha256(archive).hexdigest(), first["sha256"])
            with ZipFile(BytesIO(archive)) as download:
                self.assertEqual(download.read("panel.url"), b"http://panel.example.com/test/\n")
                self.assertEqual(json.loads(download.read("studio-release.json")), {"sourceSha256": first_digest})
            scenarios = self.request("GET", "/api/scenarios")[2]["scenarios"]
            self.assertTrue(any(scenario["id"] == "sample" and scenario["currentBundle"] for scenario in scenarios))
            self.assertEqual(source.read_bytes(), initial)
            admin = self.login()
            new_release = client_zip("0.9.0", "2.0.0", "Through the browser", target_version="2.0")
            self.assertEqual(self.publish(new_release, admin)[0], 201)
            os.utime(source, None)
            sleep(0.17)
            self.wait_for_release("0.9.0")

            source.write_bytes(b"truncated copy")
            sleep(0.17)
            self.wait_for_release("0.9.0")
            self.assertEqual(self.request("GET", "/" + first["url"])[0], 404)
        with (patch("server.bundle_drop.POLL_SECONDS", 0.04), patch("server.bundle_drop.STABLE_SECONDS", 0.02),
              self.service(bundle_source=source, personalize=True, origin="http://panel.example.com")):
            self.wait_for_release("0.9.0")
            with patch("zipfile.ZIP64_LIMIT", 300):
                archive = client_zip("0.9.0", "3.0.0", "Drop-in ZIP64", target_version="3.0")
            self.assertIn(b"PK\x06\x06", archive)
            incoming = self.root / "new.zip"
            incoming.write_bytes(archive)
            incoming.replace(source)
            revision = sha256(archive).hexdigest()
            bundle = self.wait_for_release("0.9.0", revision)
            status, headers, download = self.request("GET", "/" + bundle["url"])
            self.assertEqual(status, 200)
            self.assertEqual(sha256(download).hexdigest(), bundle["sha256"])
            self.assertEqual(int(headers["Content-Length"]), len(download))
            with ZipFile(BytesIO(download)) as zipfile:
                self.assertIsNone(zipfile.testzip())
                self.assertEqual(zipfile.read("panel.url"), b"http://panel.example.com/test/\n")
                self.assertEqual(json.loads(zipfile.read("studio-release.json")), {"sourceSha256": revision})
            catalog = self.request("GET", "/api/targets")[2]["targets"]
            self.assertTrue(any(item["version"] == "3.0" for item in catalog), catalog)
            scenarios = self.request("GET", "/api/scenarios")[2]["scenarios"]
            self.assertTrue(any(scenario["version"] == "3.0.0" and scenario["currentBundle"] for scenario in scenarios))

    def test_existing_admin_release_survives_first_scan_of_an_older_disk_file(self):
        source = self.root / "old-download.zip"
        source.write_bytes(client_zip("0.7.0"))
        old = time() - 60
        os.utime(source, (old, old))
        with self.service():
            headers = self.login()
            newer = client_zip("0.9.0", "2.0.0")
            self.assertEqual(self.publish(newer, headers)[0], 201)
        with (patch("server.bundle_drop.POLL_SECONDS", 0.04), patch("server.bundle_drop.STABLE_SECONDS", 0.02),
              self.service(bundle_source=source) as service):
            self.wait_for_release("0.9.0")
            key = sha256(os.fsencode(service.bundle_source)).hexdigest()
            deadline = monotonic() + 5
            while not self.store.bundle_drop_state(key) and monotonic() < deadline:
                sleep(0.02)
            self.assertEqual(self.store.bundle_drop_state(key)["sha256"], sha256(source.read_bytes()).hexdigest())
            self.wait_for_release("0.9.0")
            source.write_bytes(client_zip("1.1.0", "2.1.0"))
            self.wait_for_release("1.1.0")

    def test_a_later_admin_release_wins_while_the_disk_zip_is_being_prepared(self):
        from .bundle_drop import BundleDrop

        source = self.root / "watched.zip"
        preparing = Event()
        proceed = Event()
        copy = BundleDrop.copy_candidate

        def wait_before_copy(watcher, *args):
            preparing.set()
            if not proceed.wait(10):
                raise AssertionError("Timed out waiting for the test to publish the newer release.")
            return copy(watcher, *args)

        with (patch("server.bundle_drop.POLL_SECONDS", 0.04), patch("server.bundle_drop.STABLE_SECONDS", 0.02),
              patch.object(BundleDrop, "copy_candidate", wait_before_copy),
              self.service(bundle_source=source) as service):
            admin = self.login()
            try:
                source.write_bytes(client_zip("0.8.0", "1.0.0"))
                self.assertTrue(preparing.wait(8))
                self.assertIsNone(self.request("GET", "/api/release")[2]["bundle"])
                self.assertEqual(self.publish(client_zip("0.9.0", "2.0.0"), admin)[0], 201)
            finally:
                proceed.set()
            key = sha256(os.fsencode(service.bundle_source)).hexdigest()
            deadline = monotonic() + 5
            while not self.store.bundle_drop_state(key) and monotonic() < deadline:
                sleep(0.02)
            self.assertEqual(self.store.bundle_drop_state(key)["sha256"], sha256(source.read_bytes()).hexdigest())
            self.wait_for_release("0.9.0")

    def test_admin_role_csrf_size_and_content_validation(self):
        with self.service() as server:
            admin = self.login()
            uploader = self.login("uploader")
            archive = client_zip()
            self.assertEqual(self.request("GET", self.route)[0], 401)
            self.assertEqual(self.request("GET", self.route, headers=uploader)[0], 403)
            self.assertEqual(self.publish(archive)[0], 401)
            self.assertEqual(self.publish(archive, uploader)[0], 403)
            self.assertEqual(self.publish(archive, {"Cookie": admin["Cookie"]})[2]["code"], "csrf")
            self.assertEqual(self.publish(b"bad-zip", admin)[2]["code"], "client_bundle_invalid")
            self.assertEqual(self.publish(b"", {**admin, "Content-Length": str(BUNDLE_LIMIT + 1)})[0], 413)
            self.assertEqual(self.publish(archive, {**admin, "Origin": "https://wrong.example"})[2]["code"], "origin")
            self.assertTrue(server.bundle_upload.acquire(blocking=False))
            try:
                self.assertEqual(self.publish(archive, admin)[2]["code"], "bundle_upload_busy")
            finally:
                server.bundle_upload.release()
            self.assertEqual(list(self.directory.glob("*.zip")), [])
            self.assertEqual(self.request("GET", "/download")[2], self.fallback.read_bytes())

    def test_atomic_promotion_restart_conflict_and_archive_repair(self):
        archive = client_zip()
        digest = sha256(archive).hexdigest()
        with self.service():
            admin = self.login()
            status, _, initial = self.request("GET", self.route, headers=admin)
            self.assertEqual(status, 200)
            self.assertEqual(initial["bundle"]["version"], "0.7.0")
            status, _, receipt = self.publish(archive, admin)
            self.assertEqual(status, 201, receipt)
            self.assertEqual(receipt["bundle"]["sha256"], digest)
            self.assertEqual(receipt["scenarioCount"], 1)
            pinned = "/" + receipt["bundle"]["url"]
            self.assertEqual(self.request("GET", pinned)[2], archive)
            self.assertEqual(self.request("GET", "/download?sha256=" + self.configured.sha256)[0], 404)
            self.assertEqual(self.publish(archive, admin)[0], 200)
            for suffix in ("0.8.1", "0.8.2"):
                status, _, error = self.publish(client_zip(suffix, name="Changed scenario"), admin)
                self.assertEqual(status, 409, error)
                self.assertEqual(error["code"], "scenario_version_conflict")
            self.assertEqual([path.name for path in self.directory.iterdir()], [digest + ".zip"])
        with self.service():
            self.assertEqual(self.request("GET", pinned)[2], archive)
            self.assertEqual(self.request("GET", "/api/runs")[2]["bundle"]["version"], "0.8.0")
            (self.directory / (digest + ".zip")).write_bytes(b"invalid")
            self.assertEqual(self.request("GET", "/download")[0], 404)
            self.assertIsNone(self.request("GET", "/api/runs")[2]["bundle"])
            self.assertEqual(self.publish(archive, admin)[0], 200)
            self.assertEqual(self.request("GET", pinned)[2], archive)

    def test_release_authentication_rechecked_after_validation(self):
        with self.service():
            admin = self.login()
            session = admin["Cookie"].split("=", 1)[1]

            def revoke(path):
                result = inspect_archive(path)
                self.store.close_session(session)
                return result

            with patch("server.http.inspect_archive", side_effect=revoke):
                status, _, error = self.publish(client_zip(), admin)
            self.assertEqual(status, 401, error)
            self.assertEqual(error["code"], "authorization_changed")
            self.assertEqual(list(self.directory.iterdir()), [])
            self.assertIsNone(self.store.active_bundle())

    def test_active_download_finishes_on_old_bytes_after_replacement(self):
        with self.service():
            admin = self.login()
            first = client_zip()
            second = client_zip("0.9.0", "1.1.0", "Updated scenario")
            status, _, receipt = self.publish(first, admin)
            self.assertEqual(status, 201, receipt)
            old_url = "/" + receipt["bundle"]["url"]
            started = Event()
            finish = Event()
            exchanges = []

            def pause(source, destination, length):
                started.set()
                if not finish.wait(15):
                    raise TimeoutError("Expected to resume the test download.")
                destination.write(source.read())

            with patch("server.http.shutil.copyfileobj", side_effect=pause):
                consumer = Thread(target=lambda: exchanges.append(self.request("GET", old_url)), daemon=True)
                consumer.start()
                try:
                    self.assertTrue(started.wait(10))
                    status, _, received = self.publish(second, admin)
                    self.assertEqual(status, 201, received)
                    self.assertEqual(self.request("GET", old_url)[0], 404)
                finally:
                    finish.set()
                    consumer.join(15)
            self.assertEqual(len(exchanges), 1)
            self.assertEqual(exchanges[0][2], first)
            self.assertEqual(self.request("GET", "/download")[2], second)

    def test_downloads_follow_panel_address_without_rewriting_published_sources(self):
        initial_bytes = self.fallback.read_bytes()
        original = client_zip(extra=(("panel.url", b"http://old.example:1234/\n"),
                                     ("upload.json", b'{"url":"http://old.example:1234/api/machine-upload"}')))
        first = "http://studio.example:1234"
        second = "http://renamed.example:19200"

        def download(info, origin):
            status, headers, body = self.request("GET", "/" + info["url"])
            self.assertEqual(status, 200)
            self.assertEqual(int(headers["Content-Length"]), len(body))
            self.assertEqual(info["bytes"], len(body))
            self.assertEqual(info["sha256"], sha256(body).hexdigest())
            with ZipFile(BytesIO(body)) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(archive.read("panel.url"), f"{origin}{self.prefix}/\n".encode())
                return archive.namelist(), body

        with self.service(personalize=True, origin=first):
            admin = self.login()
            _, _, payload = self.request("GET", self.route, headers=admin)
            names, _ = download(payload["bundle"], first)
            self.assertIn("panel.url", names)
            self.assertEqual(self.fallback.read_bytes(), initial_bytes)
            status, _, payload = self.publish(original, admin)
            self.assertEqual(status, 201, payload)
            first_info = payload["bundle"]
            source_digest = sha256(original).hexdigest()
            self.assertEqual(self.store.active_bundle()["sha256"], source_digest)
            self.assertEqual((self.directory / (source_digest + ".zip")).read_bytes(), original)
            _, body = download(first_info, first)
            with ZipFile(BytesIO(body)) as archive:
                self.assertEqual(json.loads(archive.read("upload.json"))["url"],
                                 first + self.prefix + "/api/machine-upload")
            status, _, duplicate = self.publish(original, admin)
            self.assertEqual(status, 200, duplicate)
            self.assertEqual(duplicate["bundle"], first_info)
        with self.service(personalize=True, origin=first):
            with patch("server.http.personalize_archive", side_effect=AssertionError("expected to reuse the cached ZIP")):
                self.assertEqual(self.request("GET", "/api/runs")[2]["bundle"], first_info)
        with self.service(personalize=True, origin=second):
            latest = self.request("GET", "/api/runs")[2]["bundle"]
            self.assertNotEqual(latest["sha256"], first_info["sha256"])
            download(latest, second)
            self.assertEqual(self.request("GET", "/" + first_info["url"])[0], 404)
            self.assertEqual(self.store.active_bundle()["sha256"], source_digest)

    def test_zip_personalization_handles_streaming_zip_and_custom_upload_service(self):
        class Stream(BytesIO):
            def seek(self, *args):
                raise OSError("Cannot seek")

        output = Stream()
        stock = b"# Original stock helper\n"
        custom = b'{"url":"https://uploads.example/api/machine-upload"}'
        with ZipFile(output, "w", ZIP_DEFLATED) as archive:
            archive.writestr("panel.url", b"http://localhost:1234/\n")
            archive.writestr("scripts/panel-url.ps1", stock.replace(b"\n", b"\r\n"))
            archive.writestr("upload.json", custom)
            archive.writestr("runtime/café.dll", b"engine" * 10000)
        source = self.root / "source.zip"
        source.write_bytes(output.getvalue())
        target = self.root / "tailored.zip"
        with patch("server.bundles.LEGACY_PANEL_HELPER", sha256(stock).hexdigest()):
            self.assertTrue(personalize_archive(source, target, "http://studio.example:1234/", b"# Updated stock helper\n"))
        with ZipFile(target) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual(archive.read("panel.url"), b"http://studio.example:1234/\n")
            self.assertEqual(archive.read("scripts/panel-url.ps1"), b"# Updated stock helper\n")
            self.assertEqual(archive.read("upload.json"), custom)
            self.assertEqual(archive.read("runtime/café.dll"), b"engine" * 10000)

    def test_archive_rejects_unsafe_paths_oversized_depth_and_bad_crc(self):
        archive = self.root / "sample.zip"
        for path in ("../sample.dll", "examples/NUL.txt", "examples/folder /sample",
                     "EXAMPLES/native/other.exe", "x/" * 65 + "deep.exe"):
            with self.subTest(path=path):
                archive.write_bytes(client_zip(extra=((path, b"sample"),)))
                with self.assertRaises(InvalidBundle):
                    inspect_archive(archive)
        backslash = client_zip(extra=(("projects/sample", b"subject"),))
        archive.write_bytes(backslash.replace(b"projects/sample", b"projects\\sample"))
        with self.assertRaises(InvalidBundle):
            inspect_archive(archive)
        valid = client_zip(extra=(("payload.bin", b"uniquepayload"),))
        archive.write_bytes(valid.replace(b"uniquepayload", b"tamperedbytes"))
        with self.assertRaisesRegex(InvalidBundle, "integrity"):
            inspect_archive(archive)

    def test_archive_accepts_java_renderer_only_for_protocol_java_targets(self):
        archive = self.root / "java-renderer.zip"
        files = (("examples/java/classes/Sample.class", b"class"), ("runtime/bin/javaw.exe", b"java"),
                 ("runtime/lib/modules", b"modules"))
        java = {"kind": "java", "entry": "examples/java/classes", "mainClass": "Sample", "javaRenderer": "java2d"}
        for target in (java, {**java, "readiness": "protocol"}, {**java, "javaRenderer": "sdl_opengl"},
                       {**java, "javaRenderer": "jogl_opengl"}):
            with self.subTest(target=target):
                archive.write_bytes(client_zip("0.7.5", extra=files, target_fields=target))
                inspect_archive(archive)
                metadata, = read_targets(archive)
                self.assertEqual(metadata["kind"], "java")
                self.assertNotIn("javaRenderer", metadata)
        for target in ({"javaRenderer": "java2d"}, {**java, "readiness": "window"}, {**java, "javaRenderer": "other"}):
            with self.subTest(target=target):
                archive.write_bytes(client_zip("0.7.5", extra=files, target_fields=target))
                with self.assertRaisesRegex(InvalidBundle, "invalid target manifest"):
                    inspect_archive(archive)

    def test_crc_check_rejects_more_decoded_bytes_than_declared(self):
        name = b"payload.bin"
        prefix = b"visible prefix"
        payload = prefix + b"overflow" * 200_000
        corrupted = bytearray(client_zip(extra=((name.decode(), payload),), compression=ZIP_DEFLATED))
        with ZipFile(BytesIO(corrupted)) as zipfile:
            local = zipfile.getinfo(name.decode()).header_offset
        central = corrupted.rindex(name) - 46
        self.assertEqual(corrupted[central:central + 4], b"PK\x01\x02")
        for crc_offset, size_offset in ((local + 14, local + 22), (central + 16, central + 24)):
            struct.pack_into("<I", corrupted, crc_offset, zlib.crc32(prefix))
            struct.pack_into("<I", corrupted, size_offset, len(prefix))
        with ZipFile(BytesIO(corrupted)) as zipfile:
            self.assertEqual(zipfile.read(name.decode()), prefix)
        archive = self.root / "decoded.zip"
        archive.write_bytes(corrupted)
        with self.assertRaisesRegex(InvalidBundle, "integrity"):
            inspect_archive(archive)
