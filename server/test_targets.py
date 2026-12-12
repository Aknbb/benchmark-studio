from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from .result import read_package
from .result_fixture import configured_or_legacy_package
from .store import Store
from .targets import read_targets
from .test_bundles import client_zip


class TargetHistoryTest(unittest.TestCase):
    def test_release_changes_preserve_visible_history_and_metrics_seed(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            store = Store(root / "panel.db")
            archive = root / "source.zip"
            archive.write_bytes(client_zip())
            targets = read_targets(archive)
            self.assertEqual(set(targets[0]), {"id", "version", "name", "kind", "capabilities", "scenarios"})
            self.assertEqual(targets[0]["kind"], "native")
            self.assertEqual(len(targets[0]["scenarios"]), 1)
            body = configured_or_legacy_package()
            parsed = read_package(body)
            app = parsed[0]["target"]
            reference = {**targets[0], "id": app["id"], "version": app["version"], "kind": app["kind"]}
            first = {"sha256": "1"*64, "version": "1", "name": "source.zip", "bytes": archive.stat().st_size}
            second = {**first, "sha256": "2"*64, "version": "2"}
            store.activate_bundle(None, None, first, [], targets=[reference], drop=("local", "stamp1", None))
            store.insert(body, parsed, "local-cli")
            self.assertEqual(store.target_catalog()[0]["runCount"], 0)
            store.activate_bundle(None, None, second, [], targets=targets, drop=("local", "stamp2", first["sha256"]))
            self.assertEqual(len(store.target_catalog()), 1)
            self.assertEqual(len(store.target_catalog(True)), 2)
            store.set_user("admin", "admin", "test-target-metadata")
            token, _ = store.create_session("admin", "test-target-metadata")
            store.publish(parsed[0]["runId"], {"visible": True}, "admin", token)
            historic = next(row for row in store.target_catalog() if not row["current"])
            self.assertEqual((historic["id"], historic["version"], historic["runCount"]), (app["id"], app["version"], 1))
            store.export_metrics(root / "metrics.db")
            Store.restore_metrics(root / "metrics.db", root / "seeded.db")
            seeded = Store(root / "seeded.db").target_catalog()
            self.assertEqual(seeded, [historic])
