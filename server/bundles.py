"""Stage, inspect and configure a portable Windows client release."""

from copy import copy
from functools import cache
from hashlib import sha256
from pathlib import Path
import json
import re
import shutil
import stat
import struct
from zipfile import BadZipFile, ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED
import zlib

from jsonschema import Draft202012Validator

from .result import InvalidResult, ROOT, strict_json
from .store import StoreError


BUNDLE_LIMIT = 1024**3
UNPACKED_LIMIT = 4 * 1024**3
DISK_BUNDLE_LIMIT = 64 * 1024**3
DISK_UNPACKED_LIMIT = 128 * 1024**3
DIRECTORY_LIMIT = 32 * 1024**2
MEMBER_LIMIT = 64_000
CATALOG_LIMIT = 100
MANIFEST_LIMIT = 128 * 1024
EXECUTION_FILE_LIMIT = 2 * 1024**2
CATALOG_IMAGES_LIMIT = 64 * 1024**2
PREVIEW_ASSET_LIMIT = 2 * 1024**2
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?"
                     r"(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?")
WINDOWS_TARGETS = {
    "x86_64-pc-windows-gnu": "gnu",
    "x86_64-pc-windows-msvc": "msvc",
}
WINDOWS_DEVICE = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$", re.IGNORECASE)
REQUIRED_FILES = ("scripts/ui.ps1", "scripts/measure.ps1")
LEGACY_PANEL_HELPER = "4a0a5dceee4e62e2d8f1a62d5ca07c76d0b7e8aae22e580b986427ec19d33fd0"
DATASET_MANIFEST_LIMIT = 64 * 1024
DATASET_PATH_PART = re.compile(r"(?!\.)[A-Za-z0-9._-]{1,64}(?<!\.)")
ARTIFACT_MANIFEST = "studio-benchmark-artifacts.json"
ARTIFACT_MANIFEST_LIMIT = 4 * 1024**2
ARTIFACT_DIGEST = re.compile(r"[0-9a-f]{64}")
TARGET_RUNTIMES = {
    "web": ("scripts/chrome.ps1", "runtime/chrome/chrome.exe", "runtime/chrome/chrome.dll"),
    "java": ("runtime/bin/javaw.exe", "runtime/lib/modules"),
}


class InvalidBundle(ValueError):
    pass


def managed_archive(directory, digest):
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise InvalidBundle("The stored client bundle checksum is invalid.")
    return directory / (digest + ".zip")


def _zip64_directory(stream, end, classic):
    locator = struct.Struct("<4sIQI")
    record = struct.Struct("<4sQ2H2I4Q")
    location = end - locator.size
    if location < record.size:
        return None
    stream.seek(location)
    signature, disk, offset, disks = locator.unpack(stream.read(locator.size))
    if signature != b"PK\x06\x07":
        return None
    if disk or disks != 1 or offset != location - record.size:
        raise InvalidBundle("The ZIP64 directory is invalid or spans multiple volumes.")
    stream.seek(offset)
    signature, size, _, _, disk, index_disk, here, count, length, index = record.unpack(stream.read(record.size))
    if signature != b"PK\x06\x06" or size != record.size - 12 or disk or index_disk or here != count:
        raise InvalidBundle("The ZIP64 end record is invalid.")
    for regular, extended, saturated in zip(classic, (here, count, length, index),
                                             (0xffff, 0xffff, 0xffffffff, 0xffffffff)):
        if regular not in (extended, saturated):
            raise InvalidBundle("The ZIP central directory records disagree.")
    return count, length, index, offset


def _check_directory(path):
    # Check the declared directory bounds before ZipFile allocates its index.
    record = struct.Struct("<4s4H2IH")
    with path.open("rb") as stream:
        if stream.read(4) != b"PK\x03\x04":
            raise InvalidBundle("Choose a portable Benchmark Studio ZIP.")
        size = stream.seek(0, 2)
        start = stream.seek(max(0, size - record.size - 65535))
        tail = stream.read()
        end = len(tail)
        while (offset := tail.rfind(b"PK\x05\x06", 0, end)) != -1:
            if len(tail) - offset >= record.size:
                _, disk, index_disk, here, members, length, index, comment = record.unpack_from(tail, offset)
                if offset + record.size + comment == len(tail):
                    end_record = start + offset
                    if disk or index_disk or here != members:
                        break
                    extended = _zip64_directory(stream, end_record, (here, members, length, index))
                    if extended:
                        members, length, index, end_record = extended
                    if (0 < members <= MEMBER_LIMIT and 0 < length <= DIRECTORY_LIMIT
                            and index + length == end_record):
                        return members
                    break
            end = offset
    raise InvalidBundle("The ZIP central directory is missing, too large or spans multiple volumes.")


def _valid_component(name):
    return (0 < len(name.encode("utf-16-le")) <= 510 and not name.endswith((" ", "."))
            and not any(char in '<>:"\\|?*' or ord(char) < 32 or ord(char) == 127 for char in name)
            and not WINDOWS_DEVICE.fullmatch(name.split(".")[0].rstrip()))


def _files(archive, expected_members, unpacked_limit=UNPACKED_LIMIT):
    entries = archive.infolist()
    if len(entries) != expected_members or sum(item.file_size for item in entries) > unpacked_limit:
        raise InvalidBundle("The ZIP exceeds the limit on decoded data or contains an invalid directory.")
    paths = {}
    files = {}
    seen = set()
    for item in entries:
        # orig_filename includes NULs that ZipInfo.filename would silently remove.
        name = item.orig_filename
        if len(name) > 4096 or name.count("/") > 63:
            raise InvalidBundle("The ZIP contains a Windows path with too many characters or folders.")
        directory = name.endswith("/")
        parts = (name[:-1] if directory else name).split("/")
        mode = stat.S_IFMT(item.external_attr >> 16)
        if (not all(map(_valid_component, parts)) or item.flag_bits & 1
                or mode not in (0, stat.S_IFDIR if directory else stat.S_IFREG)
                or item.external_attr & 0x400
                or item.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                or directory and item.file_size
                or item.compress_type == ZIP_STORED and item.file_size != item.compress_size):
            raise InvalidBundle("The ZIP contains an unsupported member or unsafe Windows path.")
        for length in range(1, len(parts) + 1):
            path = "/".join(parts[:length])
            key = path.casefold()
            identity = (path, length != len(parts) or directory)
            if paths.setdefault(key, identity) != identity:
                raise InvalidBundle("The ZIP contains conflicting Windows file names.")
        key = "/".join(parts).casefold()
        if key in seen:
            raise InvalidBundle("The ZIP contains duplicate file names.")
        seen.add(key)
        if not directory:
            files[name] = item
    return files


def _read(archive, files, name, limit):
    item = files.get(name)
    if not item or not 0 < item.file_size <= limit:
        raise InvalidBundle(f"The ZIP is missing {name} or it exceeds the supported size.")
    return archive.read(item)


def _check_contents(path, archive, check=None):
    # ZipExtFile yields at most the declared uncompressed length. Check the full stream as well
    # so a payload that decodes past that length cannot slip through on a matching prefix CRC.
    header = struct.Struct("<4s5H3I2H")
    with path.open("rb") as stream:
        for item in archive.infolist():
            if check:
                check()
            # ZipFile checks that the local name agrees and the member does not overlap the next one.
            with archive.open(item):
                pass
            stream.seek(item.header_offset)
            _, _, _, method, _, _, _, _, _, name_size, extra_size = header.unpack(stream.read(header.size))
            if method != item.compress_type:
                raise InvalidBundle("The client ZIP failed its integrity check.")
            stream.seek(name_size + extra_size, 1)
            remaining = item.compress_size
            decoded_size = 0
            checksum = 0
            decoder = zlib.decompressobj(-15) if method == ZIP_DEFLATED else None
            while remaining:
                if check:
                    check()
                pending = stream.read(min(remaining, 1024**2))
                if not pending:
                    raise InvalidBundle("The client ZIP failed its integrity check.")
                remaining -= len(pending)
                while pending:
                    if decoder:
                        decoded = decoder.decompress(pending, 1024**2)
                        pending = decoder.unconsumed_tail
                        if decoder.unused_data or (decoder.eof and remaining):
                            raise InvalidBundle("The client ZIP failed its integrity check.")
                    else:
                        decoded, pending = pending, b""
                    decoded_size += len(decoded)
                    if decoded_size > item.file_size:
                        raise InvalidBundle("The client ZIP failed its integrity check.")
                    checksum = zlib.crc32(decoded, checksum)
            if (decoder and not decoder.eof) or decoded_size != item.file_size or checksum != item.CRC:
                raise InvalidBundle("The client ZIP failed its integrity check.")


def _object(archive, files, name, limit=MANIFEST_LIMIT):
    value = strict_json(_read(archive, files, name, limit).removeprefix(b"\xef\xbb\xbf"))
    if not isinstance(value, dict):
        raise InvalidBundle("Client manifests and target scenario files must contain JSON objects.")
    return value


@cache
def _schema(name):
    path = ROOT / "schemas" / f"{name}-v1.schema.json"
    return Draft202012Validator(json.loads(path.read_text(encoding="utf-8")))


def valid_scenario_viewport(viewport):
    return (isinstance(viewport, dict) and set(viewport) == {"width", "height"}
            and all(type(size) is int and 1 <= size <= 8192 for size in viewport.values()))


def _manifest_entries(archive, files, kind):
    prefix = "schemas/catalog/" + kind + "s/"
    names = [name for name in files if name.startswith(prefix) and "/" not in name[len(prefix):] and name.endswith(".json")]
    if len(names) > CATALOG_LIMIT:
        raise InvalidBundle(f"The package must declare at most {CATALOG_LIMIT} {kind} manifests.")
    schema = _schema(kind)
    seen = set()
    for name in sorted(names):
        manifest = _object(archive, files, name)
        if not schema.is_valid(manifest) or type(manifest["schemaVersion"]) is not int or not manifest["name"].strip():
            raise InvalidBundle(f"The ZIP contains an invalid {kind} manifest.")
        if kind == "scenario" and "viewport" in manifest and not valid_scenario_viewport(manifest["viewport"]):
            raise InvalidBundle("A scenario viewport must contain integer width and height values from 1 through 8192.")
        identifier = manifest["id"]
        if identifier in seen:
            raise InvalidBundle(f"The ZIP contains duplicate {kind} IDs.")
        seen.add(identifier)
        yield manifest


def _target_capabilities(archive, files):
    targets = {}
    for target in _manifest_entries(archive, files, "target"):
        kind = target["kind"]
        entry = _target_entry(target)
        if entry not in files or (kind == "web" and not entry.endswith(".html")):
            raise InvalidBundle("A package target is missing its entry file.")
        _required_files(files, TARGET_RUNTIMES.get(kind, ()))
        targets[target["id"]] = target["capabilities"]
    return targets


def _required_files(files, expected):
    if any(not files.get(path) or not files[path].file_size for path in expected):
        raise InvalidBundle("The portable package is missing a required runtime or launcher file.")


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")).encode("utf-8")


def _scenarios(archive, files):
    from .scenarios import (
        IMAGE_LIMIT, REFERENCE_FIELDS, _image, reference_image_choice, reference_image_path, validate_catalog_reference,
    )

    targets = _target_capabilities(archive, files)
    scenarios = []
    images = {}
    previews = set()
    total_image_bytes = 0
    total_preview_bytes = 0
    for scenario in _manifest_entries(archive, files, "scenario"):
        if scenario.get("captureMs", 0) >= scenario["durationMs"]:
            raise InvalidBundle("A scenario capture time must be inside its measurement window.")
        bindings = scenario.get("targetFiles")
        if "applicationId" in scenario and set(bindings or ()) != {scenario["applicationId"]}:
            raise InvalidBundle("An application scenario must bind only its owning target.")
        if bindings and (len(bindings) > 64 or any(target not in targets for target in bindings)):
            raise InvalidBundle("A scenario refers to a target missing from the package.")
        compatible = {target for target, capabilities in targets.items()
                      if scenario["workload"] in capabilities and (not bindings or target in bindings)}
        if not compatible:
            raise InvalidBundle("A scenario has no compatible target in the package.")
        target_images = scenario.get("expectedImagesByTarget", {})
        if target_images.keys() - compatible:
            raise InvalidBundle("A scenario reference screenshot must belong to a compatible target in the package.")
        binding_hashes = {}
        for target, entry in (bindings or {}).items():
            payload = _object(archive, files, entry, EXECUTION_FILE_LIMIT)
            binding_hashes[target] = sha256(_canonical(payload)).hexdigest()
        for preview in scenario.get("previewAssets", ()):
            entry = preview["path"]
            if entry in previews:
                continue
            source = _read(archive, files, entry, PREVIEW_ASSET_LIMIT)
            total_preview_bytes += len(source)
            if total_preview_bytes > CATALOG_IMAGES_LIMIT:
                raise InvalidBundle("Scenario preview artwork exceeds the 64 MiB package limit.")
            if len(source) < 24 or not all(1 <= size <= 2048 for size in struct.unpack_from(">II", source, 16)):
                raise InvalidBundle(f"Invalid PNG dimensions in scenario preview {entry}.")
            _image(source)
            previews.add(entry)
        reference = {field: scenario[field] for field in REFERENCE_FIELDS if field in scenario}
        try:
            path, reference_target = reference_image_choice(scenario, files.__contains__)
        except StoreError as error:
            raise InvalidBundle(f"Scenario {scenario['id']} {scenario['version']}: {error}") from error
        if reference_target is not None:
            reference["referenceTargetId"] = reference_target
        reference, _ = validate_catalog_reference(reference, None)
        default_path = reference_image_path(scenario)
        paths = {path, *target_images.values()}
        if "expectedImage" in scenario or default_path in files:
            paths.add(default_path)
        for image_path in sorted(paths):
            if image_path in images:
                continue
            if image_path not in files:
                raise InvalidBundle(f"Scenario {scenario['id']} {scenario['version']} needs a reference screenshot at {image_path}.")
            try:
                image = _image(_read(archive, files, image_path, IMAGE_LIMIT))
            except (InvalidBundle, InvalidResult, StoreError) as error:
                raise InvalidBundle(f"Invalid reference screenshot for {scenario['id']} {scenario['version']} at {image_path}: {error}") from error
            images[image_path] = image
        total_image_bytes += sum(len(images[image_path]) for image_path in paths)
        if total_image_bytes > CATALOG_IMAGES_LIMIT:
            raise InvalidBundle("The scenario reference images exceed the 64 MiB package limit.")
        definition = {
            "manifest": {key: value for key, value in scenario.items() if key != "previewAssets"},
            "targetFiles": binding_hashes,
            # The immutable stored image is compared separately. Preserve older definition hashes
            # when a conventionally named screenshot was present but not indexed.
            "expectedImage": sha256(images[default_path]).hexdigest() if "expectedImage" in scenario else None,
        }
        if target_images:
            definition["expectedImagesByTarget"] = {
                target: sha256(images[image_path]).hexdigest() for target, image_path in target_images.items()
            }
        scenarios.append((reference, images[path], sha256(_canonical(definition)).hexdigest()))
    if targets and not scenarios:
        raise InvalidBundle("A package with targets must declare at least one scenario.")
    return scenarios


def _check_runner(archive, files):
    item = files.get("benchmark-studio.exe")
    if not item or item.file_size < 70:
        raise InvalidBundle("The ZIP is missing the Windows Benchmark Studio executable.")
    with archive.open(item) as stream:
        header = stream.read(64)
        start = struct.unpack_from("<I", header, 60)[0]
        if header[:2] != b"MZ" or not 64 <= start <= min(item.file_size - 6, 1024**2):
            raise InvalidBundle("Choose a Windows x64 Benchmark Studio executable.")
        stream.seek(start)
        if stream.read(6) != b"PE\0\0\x64\x86":
            raise InvalidBundle("Choose a Windows x64 Benchmark Studio executable.")


def inspect_archive(path, *, disk=False, check=None):
    """Return name, version, and the complete validated scenario catalog."""
    try:
        path = Path(path)
        if path.stat().st_size > (DISK_BUNDLE_LIMIT if disk else BUNDLE_LIMIT):
            raise InvalidBundle("The client ZIP exceeds the supported size.")
        count = _check_directory(path)
        with ZipFile(path) as archive:
            files = _files(archive, count, DISK_UNPACKED_LIMIT if disk else UNPACKED_LIMIT)
            manifest = _object(archive, files, "package.json")
            version = manifest.get("application")
            target = manifest.get("target")
            if (not isinstance(version, str) or len(version) > 64 or not VERSION.fullmatch(version)
                    or not isinstance(target, str) or target not in WINDOWS_TARGETS):
                raise InvalidBundle("The client package manifest must specify a Windows x64 release and version.")
            # Older desktop overlays copied package.json from their base distribution.
            # Check the declared payload as well as the type, irrespective of the ZIP name.
            if (manifest.get("packageType", "full") != "full"
                    or ("BenchmarkStudio.Desktop.exe" in files and "scripts/list-gpus.ps1" not in files)
                    or (manifest.get("distribution") and not any(
                        name.startswith("schemas/catalog/targets/") and name.endswith(".json") for name in files))):
                raise InvalidBundle("Select a full Windows client ZIP. An update or incomplete distribution cannot be published.")
            _check_runner(archive, files)
            _required_files(files, REQUIRED_FILES)
            scenarios = _scenarios(archive, files)
            _check_contents(path, archive, check)
            return f"benchmark-studio-{version}-windows-x64-{WINDOWS_TARGETS[target]}.zip", version, scenarios
    except InvalidBundle:
        raise
    except StoreError as error:
        raise InvalidBundle(str(error)) from error
    except (BadZipFile, EOFError, RuntimeError, ValueError, struct.error, zlib.error) as error:
        raise InvalidBundle("The client ZIP or one of its manifests is invalid or damaged.") from error


def _benchmark_capability(package, name):
    value = package.get(name)
    return int(type(value) is int and value == 1)


def benchmark_package_versions(path):
    path = Path(path)
    with ZipFile(path) as archive:
        files = _files(archive, _check_directory(path), DISK_UNPACKED_LIMIT)
        package = _object(archive, files, "package.json")
        return (_benchmark_capability(package, "benchmarkPeriodVersion"),
                _benchmark_capability(package, "benchmarkArtifactsVersion"))


def benchmark_period_version(path):
    return benchmark_package_versions(path)[0]


def _target_entry(target):
    entry = target["entry"]
    if target["kind"] == "java":
        entry += "/" + target["mainClass"].replace(".", "/") + ".class"
    return entry


def _dataset_path(value):
    return all(DATASET_PATH_PART.fullmatch(part) for part in value.split("/"))


def _dataset_directory(value):
    return (isinstance(value, str) and (value == "examples" or value.startswith("examples/"))
            and _dataset_path(value))


def _dataset_members(data, manifest):
    members = {}
    try:
        for line in data.decode("ascii").splitlines():
            checksum, name = line.split("  ", 1)
            if not ARTIFACT_DIGEST.fullmatch(checksum) or not _dataset_path(name) or name in members:
                raise ValueError()
            members[name] = checksum
    except ValueError as error:
        raise InvalidBundle(f"Invalid benchmark dataset manifest {manifest}.") from error
    return members


def _artifact_identities(archive, files, targets, digest):
    package = _object(archive, files, "package.json")
    supports_artifacts = _benchmark_capability(package, "benchmarkArtifactsVersion")
    if not supports_artifacts and ARTIFACT_MANIFEST not in files:
        return {}
    if not supports_artifacts:
        raise InvalidBundle("The portable package does not declare application artifact verification support.")
    manifest = _object(archive, files, ARTIFACT_MANIFEST, ARTIFACT_MANIFEST_LIMIT)
    inventories = manifest.get("targets")
    if (manifest.keys() != {"schemaVersion", "targets"} or type(manifest["schemaVersion"]) is not int
            or manifest["schemaVersion"] != 1 or not isinstance(inventories, dict)
            or inventories.keys() != {target["id"] for target in targets}):
        raise InvalidBundle("The package contains an invalid application artifact manifest.")

    identities = {}
    for target in targets:
        identifier = target["id"]
        members = inventories[identifier]
        if not isinstance(members, dict) or _target_entry(target) not in members:
            raise InvalidBundle(f"The application artifact manifest is missing the entry file for {identifier}.")
        rows = sha256()
        for path, expected in sorted(members.items()):
            if (not path.startswith(("examples/", "lib/native/")) or path not in files
                    or not isinstance(expected, str) or not ARTIFACT_DIGEST.fullmatch(expected)):
                raise InvalidBundle(f"The application artifact manifest for {identifier} contains an invalid file.")
            if digest(path) != expected:
                raise InvalidBundle(f"The application artifact checksum failed for {path}.")
            rows.update(f"{expected}  {path}\n".encode("utf-8"))
        identities[identifier] = rows.hexdigest()
    return identities


def benchmark_inputs(path, check=None):
    """Read measurement identities from the exact portable ZIP being pinned."""
    path = Path(path)
    with ZipFile(path) as archive:
        files = _files(archive, _check_directory(path), DISK_UNPACKED_LIMIT)
        targets = list(_manifest_entries(archive, files, "target"))
        scenarios = _manifest_entries(archive, files, "scenario")
        cache = {}
        dataset_index = None
        dataset_members = {}
        validated_datasets = set()
        validated_bindings = set()

        def digest(member):
            if member not in cache:
                info = files.get(member)
                if info is None:
                    raise InvalidBundle(f"Missing benchmark input {member}.")
                checksum = sha256()
                with archive.open(info) as stream:
                    while chunk := stream.read(1024**2):
                        if check is not None:
                            check()
                        checksum.update(chunk)
                cache[member] = checksum.hexdigest()
            return cache[member]

        def verify_dataset(binding_path):
            nonlocal dataset_index
            if binding_path in validated_bindings:
                return
            binding = _object(archive, files, binding_path, EXECUTION_FILE_LIMIT)
            definition = binding.get("catalogDefinition")
            if not isinstance(definition, str):
                definition = binding.get("pilotDefinition")
            declared_root = binding.get("datasetRoot")
            if "datasetRoot" not in binding and (not isinstance(definition, str) or not definition.startswith("examples/")):
                validated_bindings.add(binding_path)
                return
            if not _dataset_directory(definition) or definition == "examples":
                raise InvalidBundle(f"Invalid benchmark dataset definition path in {binding_path}.")
            expected = binding.get("datasetSha256")
            if not isinstance(expected, str) or not ARTIFACT_DIGEST.fullmatch(expected):
                raise InvalidBundle(f"Invalid benchmark dataset checksum in {binding_path}.")
            if dataset_index is None:
                dataset_index = {}
                for member, info in files.items():
                    if (member.startswith("examples/") and 0 < info.file_size <= DATASET_MANIFEST_LIMIT
                            and (member.endswith(".sha256")
                                 or re.fullmatch(r"SHA256SUMS[^/]*\.txt", member.rsplit("/", 1)[-1]))):
                        dataset_index.setdefault(digest(member), []).append(member)
            manifests = dataset_index.get(expected, ())
            if not manifests:
                raise InvalidBundle(f"Missing checksum manifest for benchmark data in {binding_path}.")
            if expected not in dataset_members:
                manifest = manifests[0]
                dataset_members[expected] = _dataset_members(_read(archive, files, manifest, DATASET_MANIFEST_LIMIT), manifest)
            members = dataset_members[expected]
            if "datasetRoot" in binding:
                directory = declared_root.removesuffix("/") if isinstance(declared_root, str) else None
                if not _dataset_directory(directory):
                    raise InvalidBundle(f"Invalid benchmark dataset root in {binding_path}.")
            else:
                roots = {definition[: -len(name) - 1] for name in members if definition.endswith("/" + name)}
                roots = {root for root in roots if _dataset_directory(root)
                         and any(manifest.startswith(root + "/") for manifest in manifests)}
                if len(roots) != 1:
                    raise InvalidBundle(f"Could not determine a unique benchmark dataset root in {binding_path}.")
                directory = roots.pop()
            prefix = directory + "/"
            if not definition.startswith(prefix) or definition[len(prefix):] not in members:
                raise InvalidBundle(f"The benchmark data checksum manifest does not include {definition}.")
            if not any(manifest.startswith(prefix) for manifest in manifests):
                raise InvalidBundle(f"Missing checksum manifest inside the benchmark dataset in {binding_path}.")
            if (directory, expected) not in validated_datasets:
                for name, checksum in members.items():
                    if digest(prefix + name) != checksum:
                        raise InvalidBundle(f"Benchmark dataset checksum failed for {name}.")
                validated_datasets.add((directory, expected))
            validated_bindings.add(binding_path)

        artifacts = _artifact_identities(archive, files, targets, digest)
        identities = {}
        for scenario in scenarios:
            entries = {}
            bindings = scenario.get("targetFiles", {})
            for target in targets:
                key = target["id"]
                if (scenario["workload"] not in target["capabilities"]
                        or bindings and key not in bindings
                        or scenario.get("applicationId", key) != key):
                    continue
                hashes = {"targetEntry": digest(_target_entry(target))}
                if key in artifacts:
                    hashes["targetArtifacts"] = artifacts[key]
                if key in bindings:
                    verify_dataset(bindings[key])
                    hashes["scenarioFile"] = digest(bindings[key])
                if scenario["workload"] != "timed":
                    for member in ("positions.tsv", "workload.cfg"):
                        hashes[member] = digest("examples/shared/" + member)
                entries[key] = {"version": scenario["dataVersion"], "sha256": hashes}
            identities[scenario["id"]] = entries
        return identities


def _download_settings(archive, files, url, helper, source_digest, bundle_id, benchmark_period):
    def read(name):
        return _read(archive, files, name, MANIFEST_LIMIT) if name in files and files[name].file_size else b""

    old_url = read("panel.url")
    new_url = (url + "\n").encode("utf-8")
    changes = {}
    if old_url != new_url:
        changes["panel.url"] = new_url
        # A separately configured upload service remains in use. Update any explicit
        # endpoint that was derived from the previous panel address.
        override = read("upload.json")
        if override:
            try:
                entries = [line.strip() for line in old_url.decode("utf-8-sig").splitlines()
                           if line.strip() and not line.lstrip().startswith("#")]
                config = strict_json(override.removeprefix(b"\xef\xbb\xbf"))
            except (StoreError, ValueError):
                entries, config = [], None
            endpoint = "api/machine-upload"
            if len(entries) == 1 and isinstance(config, dict) and config.get("url") == entries[0].rstrip("/") + "/" + endpoint:
                config["url"] = url + endpoint
                changes["upload.json"] = _canonical(config) + b"\n"
    if helper and url.startswith("http://"):
        existing = read("scripts/panel-url.ps1")
        if sha256(existing.replace(b"\r\n", b"\n")).hexdigest() == LEGACY_PANEL_HELPER:
            changes["scripts/panel-url.ps1"] = helper
    if source_digest is not None:
        release = {"sourceSha256": source_digest}
        if bundle_id is not None:
            release["bundleId"] = bundle_id
        marker = _canonical(release) + b"\n"
        if read("studio-release.json") != marker:
            changes["studio-release.json"] = marker
    if benchmark_period is not None:
        changes["studio-benchmark-period.json"] = _canonical(benchmark_period) + b"\n"
    return changes


def _copy_member(source, target, info, ending, check):
    # The source directory was checked before copying. ZipFile checks that this
    # local header names the same member and that the member does not overlap.
    with source.open(info):
        data_end = source.fp.tell() + info.compress_size
    if data_end > ending:
        raise InvalidBundle("The configured client ZIP has overlapping entries.")
    if info.flag_bits & 8:
        source.fp.seek(data_end)
        descriptor = source.fp.read(min(24, ending - data_end))
        prefix = 4 if descriptor.startswith(b"PK\x07\x08") else 0
        expected = (info.CRC, info.compress_size, info.file_size)
        # Prefer the longest matching descriptor. A 64-bit zero-size member
        # can share the starting bytes of a standard 32-bit descriptor.
        for layout in ("<IQQ", "<III"):
            if layout == "<III" and any(value > 0xffffffff for value in expected):
                continue
            packed = struct.pack(layout, *expected)
            if descriptor[prefix:].startswith(packed):
                data_end += prefix + len(packed)
                break
        else:
            raise InvalidBundle("The configured client ZIP has an invalid data descriptor.")
    source.fp.seek(info.header_offset)
    remaining = data_end - info.header_offset
    item = copy(info)
    item.header_offset = target.fp.tell()
    while remaining:
        if check:
            check()
        block = source.fp.read(min(remaining, 1024**2))
        if not block:
            raise InvalidBundle("The configured client ZIP ended during personalization.")
        target.fp.write(block)
        remaining -= len(block)
    # The CPython ZIP writer emits the central directory from these entries.
    # Reusing local records avoids decoding and recompressing Chrome and Java.
    target.filelist.append(item)
    target.NameToInfo[item.filename] = item
    target.start_dir = target.fp.tell()


def _write_setting(archive, name, content, mode=0o644):
    item = ZipInfo(name)
    item.external_attr = (stat.S_IFREG | mode) << 16
    archive.writestr(item, content)


def personalize_archive(source, target, url, helper=None, *, validated=False, check=None, source_digest=None,
                        bundle_id=None, benchmark_period=None):
    """Write a ZIP with the selected panel address. Return false when already configured."""
    if source.stat().st_size > DISK_BUNDLE_LIMIT:
        raise InvalidBundle("The configured client ZIP exceeds the supported size.")
    try:
        count = _check_directory(source)
        with ZipFile(source) as archive:
            files = _files(archive, count, DISK_UNPACKED_LIMIT)
            if not validated:
                _check_contents(source, archive, check)
            by_name = {name.casefold(): info for name, info in files.items()}
            changes = _download_settings(archive, by_name, url, helper, source_digest, bundle_id, benchmark_period)
            if not changes:
                return False
            entries = sorted(archive.infolist(), key=lambda entry: entry.header_offset)
            endings = [entry.header_offset for entry in entries[1:]] + [archive.start_dir]
            if entries[0].header_offset != 0 or any(info.header_offset >= end for info, end in zip(entries, endings)):
                raise InvalidBundle("The configured client ZIP has invalid member offsets.")
            with ZipFile(target, "x") as download:
                download.comment = archive.comment
                for info, end in zip(entries, endings):
                    name = info.filename.casefold()
                    if name in changes:
                        _write_setting(download, info.filename, changes.pop(name))
                    else:
                        _copy_member(archive, download, info, end, check)
                for name, content in changes.items():
                    _write_setting(download, name, content)
            output_members = _check_directory(target)
            with ZipFile(target) as download:
                _files(download, output_members, DISK_UNPACKED_LIMIT)
            return True
    except (BadZipFile, EOFError, RuntimeError, struct.error, zlib.error) as error:
        raise InvalidBundle("The configured client ZIP could not be personalized.") from error
