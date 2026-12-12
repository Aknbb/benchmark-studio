"""Build a complete client ZIP from a prepared Parcel Lab desktop installation."""

from argparse import ArgumentParser
from hashlib import file_digest, sha256
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from server.bundles import InvalidBundle, inspect_archive


# SHA-256 of the ordered runtime and web dependency checksums below. Regenerate
# from a clean, verified setup whenever prepare-runtime.ps1 changes its pins.
DEPENDENCIES = "958dfe212c0af480ede1b00c557cac1731ea1c8948c097d5d4ef164f0e25e84e"
WEB = "examples/parcel-lab/web/vendor/"


def source(root, name):
    parts = PurePosixPath(name).parts
    if (not parts or name != "/".join(parts) or any(
            ":" in part or "\\" in part or part.startswith(".") or
            part.casefold() in {"private", "results", "user-data", "logs"} for part in parts)):
        raise ValueError(f"Unsafe package path: {name}")
    path = root.joinpath(*parts)
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError(f"Expected a file inside the desktop folder: {name}")
    return path


def dependencies(root):
    names = sorted(p.relative_to(root).as_posix() for p in (root / "runtime").rglob("*") if p.is_file())
    names.extend([WEB + "three.core.js", WEB + "three.module.js"])
    checksum = sha256()
    for name in names:
        with source(root, name).open("rb") as stream:
            digest = file_digest(stream, "sha256").hexdigest()
        checksum.update(f"{digest}  {name}\n".encode())
    if checksum.hexdigest() != DEPENDENCIES:
        raise ValueError("Unexpected runtime contents. Prepare a clean desktop folder with the matching release.")
    return names


def build(installer, root, output, extra):
    root = root.resolve(strict=True)
    if output.exists() or output.resolve().is_relative_to(root):
        raise ValueError("Choose a new output ZIP outside the desktop folder.")
    # The trusted release ZIP supplies the file list. Never walk the working
    # installation for uploads, preferences, new apps or Windows credentials.
    with ZipFile(installer) as archive:
        names = {item.filename for item in archive.infolist() if not item.is_dir()}
        defaults = {name: archive.read(name) for name in names if name == "profiles/scenario-sets.json"}
        names.difference_update(defaults)
    if not {"BenchmarkStudio.App.exe", "Start Benchmark Studio.cmd", "scripts/prepare-runtime.ps1"} <= names:
        raise ValueError("Use the original Benchmark Studio desktop ZIP as the file list.")
    if any(name.casefold().startswith(("profiles/", "runtime/")) or
           name.casefold() in {"panel.url", "fps.json", "upload.json"} for name in names):
        raise ValueError("Use the original desktop download, without machine settings or runtimes.")
    names.update(dependencies(root))
    for name in extra:
        if not name.startswith(("examples/", "schemas/catalog/", "licenses/")):
            raise ValueError("Extra files must be under examples/, schemas/catalog/ or licenses/.")
        names.add(name)
    with TemporaryDirectory(dir=output.parent) as folder:
        candidate = Path(folder) / "client.zip"
        with ZipFile(candidate, "w", compression=ZIP_DEFLATED, compresslevel=1) as archive:
            for name, data in defaults.items():
                archive.writestr(name, data)
            for name in sorted(names):
                archive.write(source(root, name), name)
        _, version, scenarios = inspect_archive(candidate)
        candidate.rename(output)
    print(f"Validated {output} for {version} with {len(scenarios)} scenarios.")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("installer", type=Path, help="Original trusted desktop ZIP (file list only)")
    parser.add_argument("root", type=Path, help="Desktop folder after first setup")
    parser.add_argument("output", type=Path, help="New ZIP outside that folder")
    parser.add_argument("--add", action="append", default=[], help="Extra file relative to the desktop folder, using /")
    args = parser.parse_args()
    try:
        build(args.installer, args.root, args.output, args.add)
    except (BadZipFile, InvalidBundle, ValueError, OSError) as exc:
        parser.error(str(exc))
