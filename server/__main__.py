"""Run or provision the Benchmark Studio results service."""

import argparse
from getpass import GetPassWarning, getpass
import ipaddress
import logging
import os
from pathlib import Path
import secrets
import sqlite3
import ssl
import sys
from urllib.parse import urlsplit
import warnings

from .http import Server, is_loopback, normalize_base_path
from .result import InvalidResult, ROOT
from .store import Store, StoreError
from .targets import read_area_labels

DEFAULT_DB = ROOT / "data" / "dashboard.sqlite3"
ENROLLMENT_NETWORKS_ENV = "BENCHMARK_STUDIO_ENROLLMENT_NETWORKS"
BENCHMARK_AREAS_FILE_ENV = "BENCHMARK_STUDIO_AREAS_FILE"
NON_ENROLLMENT_IPV4 = tuple(ipaddress.ip_network(value) for value in (
    "0.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/3",
))
ENROLLMENT_IPV6 = tuple(ipaddress.ip_network(value) for value in ("2000::/3", "fc00::/7"))


def parse_enrollment_networks(value):
    if not value.strip():
        return ()
    networks = []
    for entry in value.split(","):
        address = entry.strip()
        _, slash, prefix = address.partition("/")
        try:
            if "%" in address or (slash and not (prefix.isascii() and prefix.isdecimal())):
                raise ValueError
            network = ipaddress.ip_network(address)
        except ValueError as error:
            raise ValueError("Enrollment networks must be comma-separated IP addresses or CIDRs without host bits.") from error
        if not network.prefixlen:
            raise ValueError("Enrollment networks must specify a subnet or host. A /0 is too broad.")
        if network.version == 4:
            allowed = not any(network.overlaps(blocked) for blocked in NON_ENROLLMENT_IPV4)
        else:
            allowed = any(network.subnet_of(unicast) for unicast in ENROLLMENT_IPV6)
        if not allowed:
            raise ValueError("Use routed unicast ranges for enrollment. Direct loopback already has local access.")
        networks.append(network)
    return tuple(networks)


def parsed_arguments():
    parser = argparse.ArgumentParser(prog="python -m server", description="Benchmark Studio results service")
    parser.add_argument("--db", type=Path, default=os.environ.get("MAPBENCH_DB", DEFAULT_DB))
    commands = parser.add_subparsers(dest="command", required=True)

    serve = commands.add_parser("serve")
    serve.add_argument("--listen", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=os.environ.get("BENCHMARK_STUDIO_PORT", "8765"))
    serve.add_argument("--public-origin")
    serve.add_argument("--base-path", default=os.environ.get("BENCHMARK_STUDIO_BASE_PATH", ""))
    serve.add_argument("--tls-cert", type=Path)
    serve.add_argument("--tls-key", type=Path)
    serve.add_argument("--bundle", type=Path, default=os.environ.get("MAPBENCH_BUNDLE"),
                       help="Watch this client ZIP path and publish validated updates.")
    serve.add_argument("--bundle-version", default=os.environ.get("MAPBENCH_BUNDLE_VERSION"), help=argparse.SUPPRESS)
    serve.add_argument("--bundle-directory", type=Path, help="Storage directory for client ZIPs published by administrators.")
    serve.add_argument("--benchmark-areas-file", type=Path, default=os.environ.get(BENCHMARK_AREAS_FILE_ENV) or None,
                       help="JSON file with display labels for benchmark areas.")
    serve.add_argument("--public-hardware", action=argparse.BooleanOptionalAction, default=True,
                       help="Default hardware visibility until an administrator saves a setting.")
    serve.add_argument("--trusted-proxy", action="append", default=[], metavar="IP",
                       help="Trust this specific reverse proxy to set X-Real-IP for auditing and enrollment.")
    serve.add_argument("--enrollment-networks", default=os.environ.get(ENROLLMENT_NETWORKS_ENV, ""), metavar="CIDRS",
                       help=f"Enable automatic enrollment for these client IPs or CIDRs (default: {ENROLLMENT_NETWORKS_ENV}).")
    serve.add_argument("--initial-data", type=Path, help="Initialize a new database from a metrics export before listening.")

    user = commands.add_parser("create-user")
    user.add_argument("username")
    user.add_argument("--role", choices=("admin", "uploader"), default="admin")
    user.add_argument("--replace", action="store_true")
    user.add_argument("--password-file", type=Path)

    machine = commands.add_parser("create-machine")
    machine.add_argument("name")
    machine.add_argument("--token-file", type=Path, required=True)
    revoke = commands.add_parser("revoke-machine")
    revoke.add_argument("id")

    ingest = commands.add_parser("import-result")
    ingest.add_argument("file", type=Path)
    ingest.add_argument("--publish", action="store_true")
    ingest.add_argument("--publish-image", action=argparse.BooleanOptionalAction, default=None)

    publish = commands.add_parser("publish-result", help="Publish an existing run from the local database.")
    publish.add_argument("run_id")
    commands.add_parser("publish-visible-captures", help="Publish available screenshots for currently visible runs.")

    restore = commands.add_parser("restore")
    restore.add_argument("backup", type=Path)
    export = commands.add_parser("export-metrics")
    export.add_argument("file", type=Path)
    seed = commands.add_parser("seed-metrics")
    seed.add_argument("file", type=Path)
    args = parser.parse_args()
    if args.command == "serve":
        try:
            args.enrollment_networks = parse_enrollment_networks(args.enrollment_networks)
        except ValueError as error:
            serve.error(str(error))
    return args


def save_secret(path, secret):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(path, "x", encoding="utf-8", opener=_secret_opener) as stream:
        stream.write(secret + "\n")


def _secret_opener(path, flags):
    return os.open(path, flags, 0o600)


def password_from_terminal(*, optional=False):
    if not sys.stdin.isatty():
        raise StoreError("Use an interactive terminal or supply a password file.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", GetPassWarning)
            prompt = "New administrator password [Enter to keep the current password]: " if optional else "Password: "
            password = getpass(prompt)
            if optional and not password:
                return None
            if getpass("Confirm password: ") != password:
                raise StoreError("Passwords do not match.")
    except GetPassWarning as error:
        raise StoreError("Use a terminal that can hide typed passwords or supply a password file.") from error
    except (EOFError, KeyboardInterrupt) as error:
        raise StoreError("Password setup cancelled.") from error
    return password


def create_user(args, store):
    if args.password_file:
        password = args.password_file.read_text(encoding="utf-8-sig").rstrip("\r\n")
    else:
        password = password_from_terminal()
    store.set_user(args.username, args.role, password, args.replace)
    print(f"{args.username} account ready ({args.role}).")


def panel_address(args, *, allow_network_http=False):
    base_path = normalize_base_path(getattr(args, "base_path", ""))
    if not 1 <= args.port <= 65535:
        raise StoreError("Port must be between 1 and 65535.")
    if (args.tls_cert is None) != (args.tls_key is None):
        raise StoreError("Provide both the TLS certificate and its key.")
    scheme = "https" if args.tls_cert else "http"
    origin = args.public_origin or f"{scheme}://{args.listen}:{args.port}"
    parsed = urlsplit(origin)
    if (
        parsed.scheme not in ("https", "http")
        or not parsed.hostname
        or parsed.port == 0
        or parsed.path or parsed.query or parsed.fragment
        or parsed.username or parsed.password
        or origin != f"{parsed.scheme}://{parsed.netloc}"
        or (args.tls_cert and parsed.scheme != "https")
    ):
        raise StoreError("Supply the panel origin in the form http(s)://host[:port]. Use --base-path for its path.")
    network_listener = not is_loopback(args.listen)
    network_http_origin = parsed.scheme == "http" and not is_loopback(parsed.hostname)
    direct_http = allow_network_http and network_listener and args.public_origin and network_http_origin
    if network_listener and not args.tls_cert and not direct_http:
        if allow_network_http and not args.public_origin:
            raise StoreError("Set BENCHMARK_STUDIO_ORIGIN to the browser address, such as http://bench.example.test:18766.")
        raise StoreError("Non-loopback listeners require TLS.")
    if network_http_origin and not direct_http:
        raise StoreError("Set the listener to the server's network interface to use a network HTTP address."
                         if allow_network_http else "Use HTTPS for a non-loopback panel origin.")
    if direct_http:
        if (parsed.port if parsed.port is not None else 80) != args.port:
            raise StoreError("Set the port in BENCHMARK_STUDIO_ORIGIN to the same port as the HTTP listener.")
        host = parsed.hostname
        if ":" in host:
            host = f"[{host}]"
        origin = f"http://{host}" + (f":{args.port}" if args.port != 80 else "")
    if getattr(args, "enrollment_networks", ()) and parsed.scheme != "https" and not direct_http:
        raise StoreError("Configure an HTTPS or direct network HTTP panel origin before enabling remote machine enrollment.")
    return origin, base_path


def serve(args, store, on_ready=None, *, on_server_ready=None, allow_network_http=False, personalize_client=False):
    origin, base_path = panel_address(args, allow_network_http=allow_network_http)
    if args.bundle and args.bundle.suffix.lower() != ".zip":
        raise StoreError("The benchmark bundle must be a ZIP file.")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    source = args.bundle or ROOT / "downloads/Benchmark-Studio.zip"
    area_labels = read_area_labels(getattr(args, "benchmark_areas_file", None))
    with Server((args.listen, args.port), store, origin, hardware=args.public_hardware, base_path=base_path,
                bundle_source=source, trusted_proxies=getattr(args, "trusted_proxy", ()),
                enrollment_networks=getattr(args, "enrollment_networks", ()),
                bundle_directory=getattr(args, "bundle_directory", None), personalize_client=personalize_client,
                allow_network_http=allow_network_http, area_labels=area_labels) as http:
        if args.tls_cert:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(args.tls_cert, args.tls_key)
            http.socket = context.wrap_socket(http.socket, server_side=True)
        address = origin + base_path + "/"
        print(f"Benchmark Studio panel at {address}", flush=True)
        if on_ready:
            on_ready(address)
        try:
            if on_server_ready:
                on_server_ready(http, address)
            http.serve_forever()
        except KeyboardInterrupt:
            return


def main(args=None, *, allow_network_http=False, prepare_admin=None, personalize_client=False):
    if args is None:
        args = parsed_arguments()
    try:
        if args.command == "restore":
            Store.restore(args.backup, args.db)
            print(f"Backup restored to {args.db.resolve()}.")
            return 0
        initial_data = args.file if args.command == "seed-metrics" else getattr(args, "initial_data", None)
        if initial_data:
            Store.restore_metrics(initial_data, args.db)
            print(f"Metrics imported into {args.db.resolve()}.")
        if args.command == "seed-metrics":
            return 0
        store = Store(args.db)
        if args.command == "serve":
            if prepare_admin:
                panel_address(args, allow_network_http=allow_network_http)
                prepare_admin(args, store)
            serve_options = {"allow_network_http": allow_network_http}
            if personalize_client:
                serve_options["personalize_client"] = True
            serve(args, store, **serve_options)
        elif args.command == "create-user":
            create_user(args, store)
        elif args.command == "create-machine":
            token = "mbm_" + secrets.token_urlsafe(32)
            save_secret(args.token_file, token)
            try:
                key_id = store.create_machine(args.name, token)
            except BaseException:
                args.token_file.unlink(missing_ok=True)
                raise
            print(f"Machine credential {key_id}. Token file {args.token_file.resolve()}.")
        elif args.command == "revoke-machine":
            store.revoke_machine(args.id)
            print(f"Machine credential revoked ({args.id}).")
        elif args.command == "import-result":
            with args.file.open("rb") as stream:
                receipt = store.ingest(stream, "local-cli", publish=args.publish, publish_image=args.publish_image)
            status = "already registered" if receipt["duplicate"] else "registered"
            print(f"{receipt['id']} {status}.")
        elif args.command == "publish-result":
            if not store.publish_local(args.run_id):
                raise StoreError("The run ID does not exist.")
            print(f"{args.run_id} published.")
        elif args.command == "publish-visible-captures":
            print(f"Published {store.publish_visible_captures()} measurement screenshots.")
        elif args.command == "export-metrics":
            store.export_metrics(args.file)
            print(f"Metrics exported to {args.file.resolve()}.")
        return 0
    except (InvalidResult, StoreError, OSError, sqlite3.Error, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
