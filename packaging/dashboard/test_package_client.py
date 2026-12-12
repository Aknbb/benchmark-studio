"""Run from the repository root with unittest discover -s packaging/dashboard."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import package_client


class DesktopPackaging(unittest.TestCase):
    def test_only_release_files_verified_dependencies_and_explicit_additions(self):
        with TemporaryDirectory() as folder:
            root = Path(folder) / "Desktop"
            root.mkdir()
            installer = Path(folder) / "initial.zip"
            output = Path(folder) / "shared.zip"
            files = ("BenchmarkStudio.App.exe", "Start Benchmark Studio.cmd",
                     "scripts/prepare-runtime.ps1", "profiles/scenario-sets.json")
            with ZipFile(installer, "w") as archive:
                for name in files:
                    archive.writestr(name, "default")
            for name in (*files, "panel.url", "private/state", "results/suite.zip", "examples/extra/index.html"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"edited")
            with patch.object(package_client, "dependencies", return_value=[]), \
                    patch.object(package_client, "inspect_archive", return_value=("name", "version", [])):
                with self.assertRaises(ValueError):
                    package_client.build(installer, root, output, ["examples/../private/state"])
                package_client.build(installer, root, output, ["examples/extra/index.html"])
                with self.assertRaises(ValueError):
                    package_client.build(installer, root, output, [])
            with ZipFile(output) as archive:
                self.assertEqual(set(archive.namelist()), {*files, "examples/extra/index.html"})
                self.assertEqual(archive.read(files[0]), b"edited")
                self.assertEqual(archive.read("profiles/scenario-sets.json"), b"default")

    def test_extra_runtime_file_invalidates_the_dependency_set(self):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            vendor = root / package_client.WEB
            vendor.mkdir(parents=True)
            for name in ("three.core.js", "three.module.js"):
                (vendor / name).touch()
            (root / "runtime").mkdir()
            (root / "runtime/session.log").touch()
            with self.assertRaisesRegex(ValueError, "Unexpected runtime"):
                package_client.dependencies(root)
