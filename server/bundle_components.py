"""Validate portable client components and compose complete Windows ZIPs."""

from collections import defaultdict
from contextlib import ExitStack, contextmanager
from hashlib import file_digest, sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile
import os
import re
import struct
import zlib

from . import bundles
from .bundles import InvalidBundle
from .store import StoreError


IDENTIFIER = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}")
RECIPE_ID = re.compile(r"(?=.{1,64}\Z)[a-z0-9]+(?:-[a-z0-9]+)*")
TARGET_CATALOG = "schemas/catalog/targets/"
SCENARIO_CATALOG = "schemas/catalog/scenarios/"
SETS = "profiles/scenario-sets.json"
GROUPS = "profiles/application-scenario-groups.json"
PROFILES = (SETS, GROUPS)
PER_TARGET = ("targetFiles", "quickTimingByTarget", "expectedImagesByTarget")
PRIVATE_FOLDERS = {"private", "results", "logs", ".aws", ".git", ".ssh", "__pycache__", "user-data"}
BASE_FILES = {
    "benchmark-studio.exe", "BenchmarkStudio.App.exe", "WebView2Loader.dll",
    "Start Benchmark Studio.cmd", "Preview Parcel Lab.cmd", "START-HERE.txt",
    "package.json", "panel.url", "fps.json", "scenario-policy.json", "LICENSE", "README.md",
}
BASE_FOLDERS = {"dashboard", "docs", "local-dashboard", "runtime", "schemas", "scripts", "tools"}
ARTIFACT_EXTENSIONS = {
    ".bat", ".cjs", ".class", ".cmd", ".css", ".dll", ".dylib", ".exe", ".htm", ".html", ".jar",
    ".js", ".mjs", ".node", ".ps1", ".py", ".sh", ".so", ".wasm",
}


def _identifier(value):
    return isinstance(value, str) and IDENTIFIER.fullmatch(value) and bundles._valid_component(value)


def _metadata(archive, files):
    result = bundles._object(archive, files, "component.json")
    required = {"schemaVersion", "kind", "id", "version"}
    if (not required <= result.keys() or result.keys() - required - {"dependencies"}
            or type(result["schemaVersion"]) is not int or result["schemaVersion"] != 1
            or result["kind"] not in ("base", "target", "shared")
            or not _identifier(result["id"])):
        raise InvalidBundle("Invalid client component descriptor.")
    version = result["version"]
    if result["kind"] == "base":
        valid_version = isinstance(version, str) and len(version) <= 64 and bundles.VERSION.fullmatch(version)
    else:
        valid_version = _identifier(version)
    if not valid_version:
        raise InvalidBundle("Invalid client component version.")
    dependencies = result.setdefault("dependencies", [])
    if not isinstance(dependencies, list) or len(dependencies) > bundles.CATALOG_LIMIT:
        raise InvalidBundle("Invalid client component dependencies.")
    seen = {result["id"]}
    for dependency in dependencies:
        if (not isinstance(dependency, dict) or set(dependency) != {"id", "version"}
                or not _identifier(dependency["id"]) or not _identifier(dependency["version"])
                or dependency["id"] in seen):
            raise InvalidBundle("Invalid or repeated client component dependency.")
        seen.add(dependency["id"])
    return result


def _is_manifest(path, prefix):
    return path.startswith(prefix) and "/" not in path[len(prefix):] and path.endswith(".json")


def _allowed(path, kind):
    parts = path.split("/")
    if any(part.casefold() in PRIVATE_FOLDERS for part in parts):
        return False
    if len(parts) >= 3 and parts[:2] == ["runtime", "chrome"] and any(
        part.casefold() in ("user data", "default", "local state", "crashpad", "system profile")
        or re.fullmatch(r"profile \d+", part, re.IGNORECASE) for part in parts[2:]
    ):
        return False
    if path == "component.json" or path in PROFILES:
        return True
    if kind == "base":
        return ((path in BASE_FILES or parts[0] in BASE_FOLDERS | {"licenses"})
                and not path.startswith("schemas/catalog/"))
    if _is_manifest(path, TARGET_CATALOG):
        return kind == "target"
    return (parts[0] in {"examples", "licenses"} or path.startswith("lib/native/")
            or _is_manifest(path, SCENARIO_CATALOG))


def _manifest_summary(manifests, fields):
    return [{key: manifest[key] for key in fields if key in manifest} for manifest in manifests]


def _target_summary(targets, scenarios):
    return [
        {**target, "scenarios": _manifest_summary(
            (item for item in scenarios if _compatible(item, target["id"], target)), ("id", "version"),
        )}
        for target in _manifest_summary(targets, ("id", "version", "name", "kind", "capabilities"))
    ]


@contextmanager
def _component(path, check=None):
    path = Path(path)
    try:
        if path.stat().st_size > bundles.DISK_BUNDLE_LIMIT:
            raise InvalidBundle("The client component exceeds the supported size.")
        count = bundles._check_directory(path)
        with ZipFile(path) as archive:
            files = bundles._files(archive, count, bundles.DISK_UNPACKED_LIMIT)
            info = _metadata(archive, files)
            kind = info["kind"]
            for name in files:
                if not _allowed(name, kind):
                    raise InvalidBundle(f"Component {info['id']} cannot supply {name}.")
            targets = list(bundles._manifest_entries(archive, files, "target"))
            scenarios = list(bundles._manifest_entries(archive, files, "scenario"))
            if kind == "base":
                manifest = bundles._object(archive, files, "package.json")
                if (manifest.get("application") != info["version"] or not isinstance(manifest.get("target"), str)
                        or manifest["target"] not in bundles.WINDOWS_TARGETS):
                    raise InvalidBundle("The Windows x64 client base version must match package.json.")
                bundles._check_runner(archive, files)
                bundles._required_files(files, bundles.REQUIRED_FILES)
            elif kind == "target":
                if len(targets) != 1 or any(targets[0][key] != info[key] for key in ("id", "version")):
                    raise InvalidBundle("A target component needs one manifest matching its ID and version.")
                target = targets[0]
                entry = target["entry"]
                if target["kind"] == "java":
                    entry += "/" + target["mainClass"].replace(".", "/") + ".class"
                bundles._required_files(files, (entry,))
                for scenario in scenarios:
                    if (scenario.get("applicationId", info["id"]) != info["id"]
                            or set(scenario.get("targetFiles", {})) - {info["id"]}
                            or set(scenario.get("quickTimingByTarget", {})) - {info["id"]}
                            or set(scenario.get("expectedImagesByTarget", {})) - {info["id"]}
                            or scenario["workload"] not in target["capabilities"]):
                        raise InvalidBundle(f"Component {info['id']} has a scenario fragment for another target.")
            for scenario in scenarios:
                if scenario.get("captureMs", 0) >= scenario["durationMs"]:
                    raise InvalidBundle(f"Scenario {scenario['id']} has capture time outside its measurement window.")
                if any(timing["captureMs"] >= timing["durationMs"]
                       for timing in scenario.get("quickTimingByTarget", {}).values()):
                    raise InvalidBundle(f"Scenario {scenario['id']} has capture time outside its quick measurement window.")
            bundles._check_contents(path, archive, check)
            ordered = sorted(archive.infolist(), key=lambda member: member.header_offset)
            ends = [member.header_offset for member in ordered[1:]] + [archive.start_dir]
            yield {
                "info": info, "archive": archive, "files": files, "targets": targets, "scenarios": scenarios,
                "ends": {member.filename: end for member, end in zip(ordered, ends, strict=True)},
            }
    except InvalidBundle:
        raise
    except (BadZipFile, EOFError, RuntimeError, StoreError, ValueError, struct.error, zlib.error) as error:
        raise InvalidBundle("The client component ZIP or one of its manifests is invalid.") from error


def inspect_component(path, *, check=None):
    """Return the validated component descriptor and catalog summaries."""
    with _component(path, check) as item:
        targets = item["targets"]
        scenarios = item["scenarios"]
        summaries = []
        for scenario, summary in zip(
            scenarios, _manifest_summary(scenarios, ("id", "version", "name", "applicationId", "workload")), strict=True,
        ):
            summary["targetIds"] = sorted(scenario.get("targetFiles", {
                target["id"]: None for target in targets if _compatible(scenario, target["id"], target)
            }))
            summaries.append(summary)
        return {
            **item["info"],
            "targets": _target_summary(targets, scenarios),
            "scenarios": summaries,
        }


def _dependency_closure(components, roots):
    selected = set()
    active = set()

    def visit(identifier):
        if identifier in active:
            raise InvalidBundle(f"Component dependency cycle at {identifier}.")
        if identifier in selected:
            return
        active.add(identifier)
        for dependency in components[identifier]["info"]["dependencies"]:
            required = components.get(dependency["id"])
            if (required is None or required["info"]["kind"] != "shared"
                    or required["info"]["version"] != dependency["version"]):
                raise InvalidBundle(f"Component {identifier} needs shared component "
                                    f"{dependency['id']} version {dependency['version']}.")
            visit(dependency["id"])
        active.remove(identifier)
        selected.add(identifier)

    for identifier in sorted(roots):
        visit(identifier)
    return selected


def _merge_catalog(components):
    scenarios = {}
    contributors = defaultdict(set)
    for identifier, component in components.items():
        for fragment in component["scenarios"]:
            scenario_id = fragment["id"]
            core = {key: value for key, value in fragment.items() if key not in PER_TARGET}
            scenario = scenarios.setdefault(scenario_id, core.copy())
            if {key: value for key, value in scenario.items() if key not in PER_TARGET} != core:
                raise InvalidBundle(f"Scenario {scenario_id} has conflicting definitions in uploaded components.")
            for field in PER_TARGET:
                if field not in fragment:
                    continue
                mapping = scenario.setdefault(field, {})
                for target, value in fragment[field].items():
                    if mapping.setdefault(target, value) != value:
                        raise InvalidBundle(f"Scenario {scenario_id} has conflicting {field} for {target}.")
            contributors[scenario_id].add(identifier)
    if len(scenarios) > bundles.CATALOG_LIMIT:
        raise InvalidBundle(f"A package supports at most {bundles.CATALOG_LIMIT} scenario manifests.")
    return scenarios, contributors


def _compatible(scenario, target_id, target):
    return (scenario.get("applicationId", target_id) == target_id
            and scenario["workload"] in target["capabilities"]
            and ("targetFiles" not in scenario or target_id in scenario["targetFiles"]))


def _project_catalog(scenarios, targets, target_ids, scenario_ids=None):
    projected = {}
    for identifier, scenario in scenarios.items():
        if scenario_ids is not None and identifier not in scenario_ids:
            continue
        if not any(_compatible(scenario, target_id, targets[target_id]) for target_id in target_ids):
            continue
        result = {key: value for key, value in scenario.items() if key not in PER_TARGET}
        for field in PER_TARGET:
            mapping = {key: value for key, value in scenario.get(field, {}).items() if key in target_ids}
            if mapping:
                result[field] = mapping
        if result.get("referenceTargetId") not in result.get("expectedImagesByTarget", {}):
            result.pop("referenceTargetId", None)
        projected[identifier] = result
    if scenario_ids is not None and scenario_ids - projected.keys():
        missing = ", ".join(sorted(scenario_ids - projected.keys()))
        raise InvalidBundle(f"Selected scenarios have no compatible target: {missing}.")
    if not projected:
        raise InvalidBundle("The bundle needs at least one compatible scenario.")
    return projected


def _recipe(recipe, targets, identifiers):
    if (not isinstance(recipe, dict) or set(recipe) - {"id", "name", "targetIds", "scenarioIds"}
            or not isinstance(recipe.get("id"), str) or not RECIPE_ID.fullmatch(recipe["id"])
            or not bundles._valid_component(recipe["id"]) or recipe["id"] in identifiers
            or not isinstance(recipe.get("name"), str) or not recipe["name"].strip()
            or len(recipe["name"]) > 120 or any(ord(character) < 32 for character in recipe["name"])):
        raise InvalidBundle("Invalid or repeated portable bundle recipe.")
    target_ids = recipe.get("targetIds")
    scenario_ids = recipe.get("scenarioIds")
    if (not isinstance(target_ids, list) or not target_ids or not all(map(_identifier, target_ids))
            or len(set(target_ids)) != len(target_ids) or set(target_ids) - targets.keys()
            or scenario_ids is not None and (not isinstance(scenario_ids, list) or not scenario_ids
                                            or not all(map(_identifier, scenario_ids))
                                            or len(set(scenario_ids)) != len(scenario_ids))):
        raise InvalidBundle(f"Bundle recipe {recipe['id']} has an invalid target or scenario selection.")
    identifiers.add(recipe["id"])
    return set(target_ids), set(scenario_ids) if scenario_ids is not None else None


def _groups(item, target_ids, scenarios):
    if not isinstance(item, dict):
        raise InvalidBundle("The application scenario groups profile must be an object.")
    groups = {}
    for target, entries in item.items():
        if target not in target_ids:
            continue
        if not isinstance(entries, list):
            raise InvalidBundle(f"Invalid scenario groups for {target}.")
        seen = set()
        for group in entries:
            if (not isinstance(group, dict) or not _identifier(group.get("id")) or group["id"] in seen
                    or not isinstance(group.get("name"), str) or not group["name"].strip()
                    or not isinstance(group.get("scenarios"), list) or not group["scenarios"]
                    or not all(map(_identifier, group["scenarios"]))
                    or len(set(group["scenarios"])) != len(group["scenarios"])):
                raise InvalidBundle(f"Invalid scenario group for {target}.")
            seen.add(group["id"])
            selected = [key for key in group["scenarios"] if key in scenarios]
            if any(scenarios[key].get("applicationId") != target for key in selected):
                raise InvalidBundle(f"Scenario group {group['id']} includes a scenario owned by another target.")
            if selected:
                groups.setdefault(target, []).append({**group, "scenarios": selected})
    return groups


def _profiles(components, target_ids, scenarios):
    profiles = {}
    groups = {}
    for component in components:
        for path in PROFILES:
            if path not in component["files"]:
                continue
            profile = bundles._object(component["archive"], component["files"], path)
            if path == GROUPS:
                entries = _groups(profile, target_ids, scenarios)
                for target, choices in entries.items():
                    if target in groups and groups[target] != choices:
                        raise InvalidBundle(f"Conflicting scenario groups for {target}.")
                    groups[target] = choices
            elif profiles.setdefault(path, profile) != profile:
                raise InvalidBundle(f"Conflicting portable profile {path}.")
    if groups:
        profiles[GROUPS] = groups
    if SETS in profiles:
        sets = profiles[SETS]
        if set(sets) != {"normal", "stress"}:
            raise InvalidBundle("The shared scenario profile must specify Normal and Stress.")
        selection = {}
        for name, entries in sets.items():
            if (not isinstance(entries, list) or not all(map(_identifier, entries))
                    or len(set(entries)) != len(entries)
                    or any(scenarios[key].get("applicationId") for key in entries if key in scenarios)):
                raise InvalidBundle(f"Invalid shared {name} scenario set.")
            selection[name] = [key for key in entries if key in scenarios]
        if all(selection.values()):
            profiles[SETS] = selection
        else:
            profiles.pop(SETS)
    return profiles


def _sha256(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def _member_digest(component, name, check=None):
    with component["archive"].open(component["files"][name]) as stream:
        if check:
            digest = sha256()
            while block := stream.read(1024**2):
                check()
                digest.update(block)
            return digest.hexdigest()
        return file_digest(stream, "sha256").hexdigest()


def _payload(components, scenarios, all_scenarios):
    from .scenarios import reference_image_path

    def reference_paths(catalog):
        return {path for item in catalog.values()
                for path in (reference_image_path(item), *item.get("expectedImagesByTarget", {}).values())}

    payload = {}
    # Preview artwork may also be a renderer input, so keep it with its component.
    selected = reference_paths(scenarios)
    selected.update(asset["path"] for item in scenarios.values() for asset in item.get("previewAssets", []))
    excluded = reference_paths(all_scenarios) - selected
    for component in components:
        for name in component["files"]:
            if (name == "component.json" or name in PROFILES or _is_manifest(name, SCENARIO_CATALOG)
                    or name in excluded):
                continue
            previous = payload.setdefault(name, component)
            if previous is not component and _member_digest(previous, name) != _member_digest(component, name):
                raise InvalidBundle(f"Client components provide conflicting contents for {name}.")
    return payload


def _as_json(data):
    return bundles._canonical(data) + b"\n"


def _artifact_inventory(components, payload, digests, check):
    by_id = {component["info"]["id"]: component for component in components}
    candidates = {
        name for name in payload if name.startswith(("examples/", "lib/native/"))
        and (Path(name).suffix.lower() in ARTIFACT_EXTENSIONS or name.endswith("/classpath.txt"))
    }
    targets = {}
    for identifier, component in by_id.items():
        for target in component["targets"]:
            owned_paths = set().union(*(by_id[key]["files"].keys()
                                        for key in _dependency_closure(by_id, {identifier})))
            entry = bundles._target_entry(target)
            if entry not in payload:
                raise InvalidBundle(f"The package is missing the entry file for {target['id']}.")
            inventory = {}
            for name in sorted((owned_paths & candidates) | {entry}):
                if check:
                    check()
                source = payload[name]
                key = source["archive"], name
                if key not in digests:
                    digests[key] = _member_digest(source, name, check)
                inventory[name] = digests[key]
            targets[target["id"]] = inventory
    content = _as_json({"schemaVersion": 1, "targets": targets})
    if len(content) > bundles.ARTIFACT_MANIFEST_LIMIT:
        raise InvalidBundle("The package application artifact manifest exceeds the supported size.")
    return content


def _write_zip(path, payload, generated, check):
    with ZipFile(path, "x") as output:
        for name in sorted(payload.keys() | generated.keys()):
            if check:
                check()
            if name in generated:
                bundles._write_setting(output, name, generated[name])
                continue
            component = payload[name]
            bundles._copy_member(component["archive"], output, component["files"][name], component["ends"][name], check)


def _build_one(path, components, base, scenarios, all_scenarios, targets, *, panel_url, artifact_digests, check):
    payload = _payload(components, scenarios, all_scenarios)
    profiles = _profiles(components, targets, scenarios)
    generated = {**{SCENARIO_CATALOG + key + ".json": _as_json(item) for key, item in scenarios.items()},
                 **{key: _as_json(item) for key, item in profiles.items()}}
    if panel_url is not None:
        generated["panel.url"] = panel_url
    if targets != {target["id"] for item in components for target in item["targets"]}:
        raise InvalidBundle("The component dependency set would include an unselected target.")
    package = bundles._object(base["archive"], base["files"], "package.json")
    package["packageType"] = "full"
    package["distribution"] = ", ".join(sorted(targets))
    for key in tuple(package):
        if key.endswith("BenchmarkSha256") and key.removesuffix("BenchmarkSha256") not in targets:
            package.pop(key)
    generated["package.json"] = _as_json(package)
    if bundles._benchmark_capability(package, "benchmarkArtifactsVersion"):
        generated[bundles.ARTIFACT_MANIFEST] = _artifact_inventory(components, payload, artifact_digests, check)
    _write_zip(path, payload, generated, check)
    return bundles.inspect_archive(path, disk=True, check=check)


def _panel_setting(panel_url):
    try:
        parsed = urlsplit(panel_url)
        if (parsed.scheme in ("https", "http") and parsed.hostname and parsed.username is None
                and (parsed.port is None or parsed.port > 0) and not parsed.query and not parsed.fragment
                and not any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in panel_url)
                and not any(char in panel_url for char in "\\?#")):
            return (panel_url.rstrip("/") + "/\n").encode("utf-8")
    except (AttributeError, TypeError, ValueError):
        pass
    raise InvalidBundle("The portable client panel URL must be an HTTP or HTTPS deployment address.")


def build_bundles(component_paths, recipes, output_directory, *, panel_url=None, check=None):
    """Write Full and named recipes from staged components, keeping original member bytes."""
    output_directory = Path(output_directory)
    if panel_url is not None:
        panel_url = _panel_setting(panel_url)
    with ExitStack() as stack:
        components = {}
        folded = set()
        for path in component_paths:
            item = stack.enter_context(_component(path, check))
            key = item["info"]["id"]
            if key.casefold() in folded:
                raise InvalidBundle(f"Choose only one version of component {key}.")
            folded.add(key.casefold())
            components[key] = item
        bases = [key for key, item in components.items() if item["info"]["kind"] == "base"]
        targets = {target["id"]: target for item in components.values() for target in item["targets"]}
        if len(bases) != 1 or not targets:
            raise InvalidBundle("Supply one client base and at least one target component.")
        if len(targets) > bundles.CATALOG_LIMIT:
            raise InvalidBundle(f"A package supports at most {bundles.CATALOG_LIMIT} target manifests.")
        base_id = bases[0]
        base = components[base_id]
        _dependency_closure(components, components)
        scenarios, contributors = _merge_catalog(components)
        for item in scenarios.values():
            if any(item.get(field, {}).keys() - targets.keys() for field in PER_TARGET):
                raise InvalidBundle(f"Scenario {item['id']} refers to a target component that was not supplied.")
            if "referenceTargetId" in item and item["referenceTargetId"] not in item.get("expectedImagesByTarget", {}):
                raise InvalidBundle(f"Scenario {item['id']} has no screenshot for its selected reference target.")
        entries = [("full", "Full", set(targets), _project_catalog(scenarios, targets, set(targets), set(scenarios)))]
        identifiers = {"full"}
        for recipe in recipes:
            target_ids, scenario_ids = _recipe(recipe, targets, identifiers)
            selected = _project_catalog(scenarios, targets, target_ids, scenario_ids)
            entries.append((recipe["id"], recipe["name"], target_ids, selected))
        output_directory.mkdir(parents=True, exist_ok=True)
        staging = Path(stack.enter_context(TemporaryDirectory(prefix=".compose-", dir=output_directory)))
        result = {}
        artifact_digests = {}
        for identifier, name, target_ids, selected in entries:
            roots = {base_id} | target_ids
            for scenario_id in selected:
                roots.update(key for key in contributors[scenario_id] if components[key]["info"]["kind"] == "shared")
            included = set(components) if identifier == "full" else _dependency_closure(components, roots)
            filename = f"benchmark-studio-{base['info']['version']}-windows-x64-{identifier}.zip"
            staged = staging / filename
            target = output_directory / filename
            if target.exists():
                raise FileExistsError(target)
            catalog = _build_one(staged, [components[key] for key in sorted(included)], base, selected, scenarios,
                                 target_ids, panel_url=panel_url, artifact_digests=artifact_digests, check=check)
            result[identifier] = {
                "id": identifier, "name": name, "path": target, "version": catalog[1],
                "sha256": _sha256(staged), "bytes": staged.stat().st_size,
                "targetIds": sorted(target_ids), "scenarioIds": sorted(selected),
                "archiveName": catalog[0],
                "scenarios": [reference for reference, _, _ in catalog[2]],
                "targets": _target_summary((targets[key] for key in sorted(target_ids)),
                                           [selected[key] for key in sorted(selected)]),
            }
            if identifier == "full":
                result[identifier]["catalog"] = catalog
        linked = []
        try:
            for item in result.values():
                os.link(staging / item["path"].name, item["path"])
                linked.append(item["path"])
        except OSError:
            for path in linked:
                path.unlink()
            raise
        return result
