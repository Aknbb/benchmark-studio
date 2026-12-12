"""Recover a live panel snapshot and its separately stored client release."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from hashlib import sha256
from http.client import HTTPConnection
import json
from pathlib import Path
from shutil import copytree
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from unittest.mock import patch

from .bundle_drop import BundleDrop
from .http import Server
from .result import read_package
from .result_fixture import legacy_package
from .store import Store
from .test_bundles import client_zip


class BackupRecoveryTest(unittest.TestCase):
    base = "/recovery"
    password = "backup-recovery-fixture"

    @contextmanager
    def panel(self, store, archive_directory, *, bundle_source=None):
        with Server(("127.0.0.1", 0), store, "http://127.0.0.1", base_path=self.base,
                    bundle_directory=archive_directory, bundle_source=bundle_source) as server:
            server.authority = f"127.0.0.1:{server.server_port}"
            server.origin = f"http://{server.authority}"
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                yield server.server_port
            finally:
                server.shutdown()
                worker.join()

    def request(self, port, method, path, status, *, body=None, headers=None):
        request_headers = {"Origin": f"http://127.0.0.1:{port}", **(headers or {})}
        if isinstance(body, dict):
            request_headers["Content-Type"] = "application/json"
            body = json.dumps(body)
        elif body is not None:
            request_headers["Content-Type"] = "application/zip"
        with closing(HTTPConnection("127.0.0.1", port, timeout=20)) as connection:
            connection.request(method, self.base + path, body=body, headers=request_headers)
            response = connection.getresponse()
            payload = response.read()
            if response.getheader("Content-Type", "").startswith("application/json"):
                payload = json.loads(payload)
            self.assertEqual(response.status, status, f"{method} {path}: {str(payload)[:200]}")
            return dict(response.getheaders()), payload

    def login(self, port):
        headers, session = self.request(port, "POST", "/api/login", 200,
                                        body={"username": "admin", "password": self.password})
        return {"Cookie": headers["Set-Cookie"].split(";", 1)[0], "X-CSRF-Token": session["csrf"]}

    def test_recover_backup_during_upload_with_rotated_client_release(self):
        directory = Path(self.enterContext(TemporaryDirectory(prefix="backup-recovery-")))
        store = Store(directory / "original.sqlite3")
        store.set_user("admin", "admin", self.password)
        archive_directory = directory / "original-releases"
        visible_zip, hidden_zip, pending_zip = (legacy_package(index) for index in (1, 2, 3))
        visible_id, hidden_id, pending_id = (
            read_package(package)[0]["runId"] for package in (visible_zip, hidden_zip, pending_zip)
        )
        old_client = client_zip("9.2.1")
        active_client = client_zip("9.2.2", scenario_version="1.0.1", target_version="1.1")
        active_digest = sha256(active_client).hexdigest()

        with self.panel(store, archive_directory) as port:
            admin = self.login(port)
            self.request(port, "POST", "/api/admin/upload-cooldown", 200, body={"defaultSeconds": 0}, headers=admin)
            for package, run_id in ((visible_zip, visible_id), (hidden_zip, hidden_id)):
                _, receipt = self.request(port, "POST", "/api/upload", 201, body=package, headers=admin)
                self.assertEqual(receipt["id"], run_id)
            self.request(port, "POST", f"/api/runs/{visible_id}", 200, body={"imagePublished": True}, headers=admin)
            self.request(port, "POST", f"/api/runs/{hidden_id}", 200, body={"visible": False}, headers=admin)
            _, capture = self.request(port, "GET", f"/api/runs/{visible_id}/capture.png", 200)

            _, old = self.request(port, "POST", "/api/admin/client-bundle", 201, body=old_client, headers=admin)
            old_url = "/" + old["bundle"]["url"]
            self.assertEqual(self.request(port, "GET", old_url, 200)[1], old_client)
            _, current = self.request(port, "POST", "/api/admin/client-bundle", 201, body=active_client, headers=admin)
            self.assertEqual(current["bundle"]["sha256"], active_digest)
            self.request(port, "GET", old_url, 404)

            upload_waiting = Event()
            finish_upload = Event()
            insert = store.insert

            def hold_upload(package, parsed, actor, credential, **options):
                if parsed[0]["runId"] == pending_id:
                    upload_waiting.set()
                    if not finish_upload.wait(20):
                        raise TimeoutError("Waiting for the test backup to complete.")
                return insert(package, parsed, actor, credential, **options)

            with ThreadPoolExecutor(max_workers=1) as executor, patch.object(store, "insert", side_effect=hold_upload):
                pending = executor.submit(self.request, port, "POST", "/api/upload", 201, body=pending_zip, headers=admin)
                try:
                    self.assertTrue(upload_waiting.wait(10), "Upload did not reach the validated insertion boundary.")
                    headers, snapshot = self.request(port, "GET", "/api/backup", 200, headers=admin)
                    self.assertIn("attachment", headers["Content-Disposition"])
                    self.assertFalse(pending.done(), "Upload must remain in flight through the backup response.")
                finally:
                    finish_upload.set()
                self.assertEqual(pending.result(timeout=20)[1]["id"], pending_id)
            self.request(port, "GET", f"/api/runs/{pending_id}", 200)
            self.assertEqual(self.request(port, "GET", "/api/session", 200, headers=admin)[1]["user"], "admin")

        backup = directory / "downloaded.sqlite3"
        backup.write_bytes(snapshot)
        restored_path = directory / "restored.sqlite3"
        restored_archives = directory / "restored-releases"
        copytree(archive_directory, restored_archives)
        completed = subprocess.run(
            [sys.executable, "-B", "-m", "server", "--db", str(restored_path), "restore", str(backup)],
            cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True, timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        with closing(sqlite3.connect(restored_path)) as recovered:
            self.assertEqual(recovered.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
            self.assertEqual(recovered.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(recovered.execute("SELECT id,visible,image_published FROM runs ORDER BY id").fetchall(),
                             [(visible_id, 1, 1), (hidden_id, 0, 0)])
            self.assertEqual(recovered.execute("SELECT count(*) FROM sessions").fetchone(), (0,))

        release_ready = Event()
        restore_published = BundleDrop.restore_published

        def signal_release_ready(drop):
            restore_published(drop)
            release_ready.set()

        # A new HTTP server loads the managed release using the normal startup watcher.
        with patch.object(BundleDrop, "restore_published", signal_release_ready), self.panel(
            Store(restored_path), restored_archives, bundle_source=directory / "no-bootstrap.zip",
        ) as restored_port:
            self.assertTrue(release_ready.wait(15), "The restored release did not load.")
            self.assertIsNone(self.request(restored_port, "GET", "/api/session", 200, headers=admin)[1]["user"])
            restored_admin = self.login(restored_port)
            _, listing = self.request(restored_port, "GET", "/api/runs", 200)
            self.assertEqual([run["id"] for run in listing["runs"]], [visible_id])
            self.request(restored_port, "GET", f"/api/runs/{hidden_id}", 404)
            self.request(restored_port, "GET", f"/api/runs/{hidden_id}?manage=1", 200, headers=restored_admin)
            self.request(restored_port, "GET", f"/api/runs/{hidden_id}/capture.png", 404)
            self.request(restored_port, "GET", f"/api/runs/{pending_id}", 404)
            self.assertEqual(self.request(restored_port, "GET", f"/api/runs/{visible_id}/capture.png", 200)[1], capture)

            _, release = self.request(restored_port, "GET", "/api/release", 200)
            self.assertEqual(release["sourceSha256"], active_digest)
            bundle = release["bundle"]
            self.assertEqual(bundle["version"], "9.2.2")
            _, recovered_client = self.request(restored_port, "GET", "/" + bundle["url"], 200)
            self.assertEqual(recovered_client, active_client)
            self.assertEqual(bundle["sha256"], sha256(recovered_client).hexdigest())
            self.request(restored_port, "GET", old_url, 404)
