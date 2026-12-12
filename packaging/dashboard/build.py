"""Assemble the offline Windows dashboard from the release sources and verified wheels."""

import argparse
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PYTHON_SHA256 = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
NAME = "benchmark-studio-0.8.9-dashboard-windows-x64.zip"


def runtime_files(runtime, embedded, wheels):
    if sha256(embedded.read_bytes()).hexdigest() != PYTHON_SHA256:
        raise ValueError("Expected the official Python 3.14.11 Windows x64 embeddable ZIP")
    with ZipFile(embedded) as archive:
        archive.extractall(runtime)
    (runtime / "python314._pth").write_bytes(b"python314.zip\n.\nLib\n..\n")
    lib = runtime / "Lib"
    for line in (HERE / "requirements-win64.lock").read_text().splitlines():
        spec, digest = line.split(" --hash=sha256:")
        matches = list(wheels.glob(spec.replace("==", "-") + "-*.whl"))
        if len(matches) != 1 or sha256(matches[0].read_bytes()).hexdigest() != digest:
            raise ValueError(f"Missing or unexpected wheel for {spec}")
        with ZipFile(matches[0]) as archive:
            for item in archive.namelist():
                parts = Path(item).parts
                if "tests" in parts or item.endswith((".pyi", "/RECORD")):
                    continue
                # The server accepts PNG captures. Leave the optional AV1 codec out.
                if item.startswith(("PIL/_avif.", "PIL/AvifImagePlugin.")):
                    continue
                if item.startswith("reportlab/fonts/") and not item.endswith(
                    ("Vera.ttf", "VeraBd.ttf", "bitstream-vera-license.txt")
                ):
                    continue
                archive.extract(item, lib)
    # Keep source paths out of bytecode and ship the wheels' licenses and runtime resources.
    subprocess.run([runtime / "python.exe", "-I", "-B", "-m", "compileall", "-q", "-b",
                    "--invalidation-mode", "unchecked-hash", "-s", "Lib", "-p", "Lib", "Lib"],
                   cwd=runtime, check=True)
    for path in lib.rglob("*.py"):
        if not path.with_suffix(".pyc").is_file():
            raise ValueError(f"Missing compiled module for {path.name}")
        path.unlink()


def copy(root, src, dest):
    target = root / dest
    target.parent.mkdir(parents=True, exist_ok=True)
    if src.suffix in {".txt", ".cmd"}:
        target.write_bytes(src.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))
    else:
        copyfile(src, target)


def build(folder, embedded, wheels):
    sys.path.insert(0, str(ROOT))
    from samples import write_samples

    app = folder / "app"
    for name in ("Start Dashboard.cmd", "Try Dashboard Demo.cmd", "START-HERE.txt"):
        copy(folder, HERE / name, name)
    copy(folder, ROOT / "LICENSE", "LICENSE")
    copy(app, HERE / "launch_dashboard.py", "launch_dashboard.py")
    copy(app, HERE / "package_client.py", "package_client.py")
    copy(app, HERE / "requirements-win64.lock", "requirements-win64.lock")
    for path in (ROOT / "server").glob("*.py"):
        if not path.name.startswith("test_") and path.name != "result_fixture.py":
            copy(app, path, path.relative_to(ROOT))
    for pattern in ("server/benchmark-areas.json", "schemas/*.schema.json", "dashboard/*.html",
                    "dashboard/*.css", "dashboard/*.js", "dashboard/*.ico", "dashboard/restricted/*.js",
                    "examples/parcel-lab/reference/*.png"):
        for path in ROOT.glob(pattern):
            copy(app, path, path.relative_to(ROOT))
    for path in ROOT.glob("examples/parcel-lab/manifests/scenarios/*.json"):
        copy(app, path, "schemas/catalog/scenarios/" + path.name)
    write_samples(app / "samples")
    runtime_files(app / "runtime", embedded, wheels)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("embedded", type=Path)
    parser.add_argument("wheels", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    dest = args.output / NAME
    with TemporaryDirectory(dir=args.output.resolve()) as scratch:
        root = Path(scratch)
        build(root, args.embedded, args.wheels)
        with ZipFile(dest, "x") as archive:
            for path in sorted(root.rglob("*")):
                if path.is_file():
                    entry = ZipInfo(path.relative_to(root).as_posix(), (2026, 12, 12, 0, 0, 0))
                    archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=7)
    digest = sha256(dest.read_bytes()).hexdigest()
    dest.with_suffix(".zip.sha256").write_bytes(f"{digest}  {NAME}\n".encode())
    print(dest, digest)


if __name__ == "__main__":
    main()
