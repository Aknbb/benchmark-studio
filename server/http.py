"""Same-origin dashboard and authenticated Benchmark Studio API."""

from base64 import urlsafe_b64encode
from collections import defaultdict, deque
from datetime import UTC, datetime
import errno
from hashlib import file_digest, sha256
import hmac
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import logging
import mimetypes
import os
from pathlib import Path
import re
import shutil
import sqlite3
from ssl import SSLSocket
import tempfile
from threading import BoundedSemaphore, Lock, RLock
import time
from urllib.parse import parse_qs, quote, unquote, urlsplit

from .bundles import BUNDLE_LIMIT, InvalidBundle, inspect_archive, managed_archive, personalize_archive
from .client_releases import ClientReleases, ReleaseConflict, ReleaseSpace, SLUG
from .public import project, project_computer
from .result import APPLICATION_ID, InvalidResult, ROOT, SUITE_LIMIT, SuiteArchiveRequired, json_bytes, strict_json
from .store import (
    AccessChanged, Conflict, SuiteConflict, InvalidCurrentPassword, InvalidNewPassword, MachineEnrollmentConflict,
    MachineEnrollmentLimited, PASSWORD_LIMIT, SESSION_SECONDS, SprintReleaseError, StoreError, UploadCooldown, UploadUnavailable,
    USERNAME_PATTERN, valid_catalog_key,
)

COOKIE = "mapbench_session"
DOWNLOAD_CACHE_LIMIT = 3
DOWNLOAD_RETRY_SECONDS = 30
SIGNED_OUT = {"user": None, "role": None, "csrf": None, "modules": [], "passwordChangeRequired": False}
RESTRICTED_ASSETS = {
    "/assets/submission.js": ("submission.js", {"uploader", "admin"}),
    "/assets/administration.js": ("administration.js", {"admin"}),
    "/assets/security.js": ("security.js", {"admin"}),
}
RUN_ID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
RUN_PATH = re.compile(rf"/api/runs/({RUN_ID})(/capture\.png)?")
SPRINT_PATH = re.compile(rf"/api/sprints/({RUN_ID})")
SUITE_PUBLICATION = re.compile(rf"/api/suites/({RUN_ID})/publication")
PERIOD_DOWNLOAD = re.compile(rf"/download/period/({RUN_ID})/([a-z0-9-]{{1,64}})")
BYTE_RANGE = re.compile(r"bytes=([0-9]*)-([0-9]*)", re.IGNORECASE | re.ASCII)
CLIENT_RELEASES_PATH = "/api/admin/client-releases"
SECURITY_ACTIONS = {
    "/api/login": "login",
    "/api/upload": "manual_upload",
    "/api/machine-upload": "machine_upload",
    "/api/admin/client-bundle": "client_bundle",
    CLIENT_RELEASES_PATH + "/publish": "client_bundle",
}
LOG = logging.getLogger(__name__)
STATIC_TYPES = {
    ".css", ".html", ".js", ".mjs", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2",
}
mimetypes.add_type("text/javascript", ".mjs")


class Problem(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


class Bundle:
    def __init__(self, path, version, *, published=None, name=None, checksum=None, check=None):
        self.path = Path(path).resolve()
        with self.path.open("rb") as stream:
            self.stamp = os.fstat(stream.fileno())
            if published and self.stamp.st_size != published["bytes"]:
                raise StoreError("The published client ZIP has a different length.")
            if checksum is not None:
                self.sha256 = checksum
            elif check is None:
                self.sha256 = file_digest(stream, "sha256").hexdigest()
            else:
                digest = sha256()
                while chunk := stream.read(1024**2):
                    check()
                    digest.update(chunk)
                self.sha256 = digest.hexdigest()
        if not self.available():
            raise StoreError("The benchmark bundle changed during the SHA-256 calculation.")
        if published and self.sha256 != published["sha256"]:
            raise StoreError("The published client ZIP failed its SHA-256 check.")
        self.source_sha256 = self.sha256
        self.info = {
            "url": "download?sha256=" + self.sha256,
            "name": name or (published["name"] if published else self.path.name),
            "version": version,
            "sha256": self.sha256,
            "bytes": self.stamp.st_size,
        }

    def available(self, current=None):
        try:
            current = current if current is not None else self.path.stat()
            return (current.st_size, current.st_mtime_ns, current.st_ino) == (
                self.stamp.st_size, self.stamp.st_mtime_ns, self.stamp.st_ino,
            )
        except OSError:
            return False


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, address, store, origin, bundle=None, hardware=True, *, base_path="", trusted_proxies=(),
                 bundle_directory=None, personalize_client=False, bundle_source=None, enrollment_networks=(),
                 allow_network_http=False, area_labels=None):
        self.store = store
        self.area_labels = area_labels or {}
        self.origin = origin
        parsed_origin = urlsplit(origin)
        self.authority = parsed_origin.netloc.lower()
        self.secure = parsed_origin.scheme == "https"
        self.network_http = allow_network_http and parsed_origin.scheme == "http" and not is_loopback(parsed_origin.hostname)
        self.base_path = normalize_base_path(base_path)
        self.cookie_path = self.base_path + "/"
        self.cookie_name = COOKIE if not self.base_path else "benchmark_studio_" + sha256(self.base_path.encode("ascii")).hexdigest()[:16]
        self.bundle = bundle
        self.configured_catalog = ()
        self.configured_targets = ()
        self.configured_bundle_validated = False
        if bundle:
            try:
                from .targets import read_targets

                _, _, self.configured_catalog = inspect_archive(bundle.path, disk=True)
                self.configured_targets = read_targets(bundle.path)
                self.configured_bundle_validated = True
            except (InvalidBundle, OSError):
                # Existing operators may have a legacy download without a readable release manifest.
                self.configured_catalog = ()
        self.bundle_directory = (Path(bundle_directory).resolve() if bundle_directory is not None
                                 else store.path.parent / (store.path.name + ".bundles"))
        self.bundle_lock = RLock()
        self.bundle_upload = BoundedSemaphore(1)
        self.managed_bundle = None
        self.bundle_source = Path(bundle_source).absolute() if bundle_source else None
        self.published_download = None
        self.personalize_client = personalize_client
        helper = ROOT / "scripts/panel-url.ps1"
        self.client_helper = helper.read_bytes() if personalize_client and helper.is_file() else None
        self.client_download = None
        self.client_download_retry_at = 0
        self.hardware = hardware
        self.trusted_proxies = frozenset(str(ipaddress.ip_address(ip)) for ip in trusted_proxies)
        self.enrollment_networks = tuple(enrollment_networks)
        self.dashboard = (ROOT / "dashboard").resolve()
        self.login_attempts = defaultdict(deque)
        self.login_lock = Lock()
        self.workers = BoundedSemaphore(24)
        self.uploads = BoundedSemaphore(2)
        super().__init__(address, Handler)
        self.client_releases = ClientReleases(self, Bundle)

    def server_close(self):
        if hasattr(self, "client_releases"):
            self.client_releases.close()
        super().server_close()

    def serve_forever(self, poll_interval=0.5):
        if self.bundle_source is None:
            return super().serve_forever(poll_interval)
        from .bundle_drop import BundleDrop

        with BundleDrop(self):
            super().serve_forever(poll_interval)

    def current_configured_catalog(self):
        return self.configured_catalog if self.bundle and self.bundle.available() else ()

    def current_configured_targets(self):
        return self.configured_targets if self.bundle and self.bundle.available() else ()

    def current_bundle(self):
        with self.bundle_lock:
            managed = self.client_releases.active()
            if managed:
                return self.client_releases.find_download(managed, managed["bundles"][0])
            if self.bundle_source is not None:
                download = self.published_download
                return download if download and download.available() else None
            published = self.store.active_bundle()
            source = self.bundle if published is None else self._managed_source(published)
            if source is None or not source.available():
                return None
            if not self.personalize_client:
                return source
            url = self.origin + self.cookie_path
            identity = (source.sha256, url)
            cached = self.client_download
            if cached and cached[0] == identity:
                if cached[1] is not None and cached[1].available():
                    return cached[1]
                if cached[1] is None and time.monotonic() < self.client_download_retry_at:
                    return None
            result = None
            try:
                self.bundle_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
                with tempfile.TemporaryDirectory(dir=self.bundle_directory, prefix=".personalize-") as temporary:
                    result, target = self.prepare_client_download(source, Path(temporary))
                    if target:
                        self.install_client_download(result, target)
            except (InvalidBundle, OSError, StoreError):
                LOG.exception("Could not prepare the Windows client download for the configured panel address.")
                result = None
                self.client_download_retry_at = time.monotonic() + DOWNLOAD_RETRY_SECONDS
            self.client_download = (identity, result)
            return result

    def _managed_source(self, published):
        cached = self.managed_bundle
        if cached and cached.sha256 == published["sha256"] and cached.available():
            return cached
        path = managed_archive(self.bundle_directory, published["sha256"])
        try:
            self.managed_bundle = Bundle(path, published["version"], published=published)
        except (OSError, StoreError):
            self.managed_bundle = None
        return self.managed_bundle

    def prepare_client_download(self, source, temporary, *, check=None, validated=None):
        if not self.personalize_client:
            return source, None
        url = self.origin + self.cookie_path
        key = sha256(b"panel-config-v2\0" + source.sha256.encode() + url.encode() + b"\0" + (self.client_helper or b""))
        prefix = urlsafe_b64encode(key.digest()).rstrip(b"=").decode("ascii") + "-"
        directory = self.bundle_directory / "downloads" / source.sha256[:16]
        if directory.is_dir():
            for cached in directory.glob(prefix + "*.zip"):
                try:
                    download = Bundle(cached, source.info["version"], name=source.info["name"], check=check)
                except (OSError, StoreError):
                    continue
                encoded_digest = urlsafe_b64encode(bytes.fromhex(download.sha256)).rstrip(b"=").decode("ascii")
                if cached.name == prefix + encoded_digest + ".zip":
                    download.source_sha256 = source.sha256
                    return download, None
        archive = temporary / "panel-download.zip"
        if validated is None:
            validated = source is not self.bundle or self.configured_bundle_validated
        if not personalize_archive(source.path, archive, url, self.client_helper, validated=validated,
                                   check=check, source_digest=source.sha256):
            return source, None
        if not source.available():
            raise StoreError("The source client ZIP changed during personalization.")
        download = Bundle(archive, source.info["version"], name=source.info["name"], check=check)
        download.source_sha256 = source.sha256
        encoded_digest = urlsafe_b64encode(bytes.fromhex(download.sha256)).rstrip(b"=").decode("ascii")
        return download, directory / (prefix + encoded_digest + ".zip")

    def install_client_download(self, download, target):
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.replace(download.path, target)
        download.path = target
        try:
            previous = sorted(
                (path for path in target.parent.glob("*.zip") if path != target),
                key=lambda path: path.stat().st_mtime_ns, reverse=True,
            )
            for path in previous[DOWNLOAD_CACHE_LIMIT - 1:]:
                path.unlink(missing_ok=True)
        except OSError:
            # Downloads that have already opened the older file can finish.
            LOG.debug("An older configured ZIP could not be removed.", exc_info=True)

    def publish_bundle(self, source, download, download_target, scenarios, targets, username=None, token=None, *,
                       drop=None, release=None):
        directory = self.bundle_directory
        target = managed_archive(directory, source.sha256)
        with self.bundle_lock:
            selected = self.managed_bundle
            if not selected or selected.sha256 != source.sha256 or not selected.available():
                selected = source

            def install_archive():
                if download_target:
                    self.install_client_download(download, download_target)
                if selected.path != target:
                    os.replace(selected.path, target)
                    selected.path = target
                    if os.name != "nt":
                        descriptor = os.open(directory, os.O_RDONLY)
                        try:
                            os.fsync(descriptor)
                        finally:
                            os.close(descriptor)

            changed = self.store.activate_bundle(
                username, token, source.info, scenarios, install_archive=install_archive, targets=targets,
                fallback_scenarios=self.current_configured_catalog(), drop=drop, release=release,
            )
            active = self.store.active_bundle()
            if active and active["sha256"] == source.sha256 and selected.path == target:
                if download is source and selected is not source:
                    download = selected
                if not download_target or download.path == download_target:
                    self.managed_bundle = selected
                    self.published_download = download
                    if self.personalize_client:
                        self.client_download = ((source.sha256, self.origin + self.cookie_path), download)
            return changed, download

    def process_request(self, request, address):
        if not self.workers.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except BaseException:
            self.workers.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.workers.release()

    def check_login_limit(self, address):
        now = time.monotonic()
        with self.login_lock:
            for key, attempts in list(self.login_attempts.items()):
                while attempts and attempts[0] < now - 60:
                    attempts.popleft()
                if not attempts:
                    del self.login_attempts[key]
            if len(self.login_attempts) >= 1024 and address not in self.login_attempts:
                raise Problem(429, "rate_limited", "The sign-in request limit has been reached.")
            attempts = self.login_attempts[address]
            if len(attempts) >= 8:
                raise Problem(429, "rate_limited", "Too many sign-in attempts. Try again in a minute.")
            attempts.append(now)

    def reset_login_limit(self, address):
        with self.login_lock:
            self.login_attempts.pop(address, None)


def _reject(status, code, message):
    raise Problem(status, code, message)


def _identity(session):
    if not session:
        return SIGNED_OUT
    modules = []
    if not session["passwordChangeRequired"]:
        modules = [route.lstrip("/") for route, (_, roles) in RESTRICTED_ASSETS.items() if session["role"] in roles]
    return {**session, "modules": modules}


def _proxy_client_ip(headers):
    values = headers.get_all("X-Real-IP", [])
    if len(values) != 1 or "%" in values[0]:
        return None
    try:
        return ipaddress.ip_address(values[0].strip())
    except ValueError:
        return None


def _run_projection(row, manage, hardware, *, detail=False):
    return {
        **project(row, manage, hardware, detail=detail),
        "sprintId": row["sprint_id"], "sprintName": row["sprint_name"],
    }


def _context(query):
    values = query.get("context")
    if values is None:
        return None
    if len(values) == 1 and (
        values[0] == "shared" or values[0].startswith("app:") and APPLICATION_ID.fullmatch(values[0][4:])
    ):
        return values[0]
    _reject(400, "invalid_context", "Choose a valid benchmark context.")


def _byte_range(header, size):
    """Return an interval, an empty interval for 416, or None to ignore the header."""
    match = BYTE_RANGE.fullmatch(header.strip())
    if not match or not any(match.groups()):
        return None

    def position(digits):
        significant = digits.lstrip("0") or "0"
        # Values longer than this prefix are already past the end of the file.
        return int(significant[:len(str(size)) + 1])

    first, last = match.groups()
    if not first:
        suffix = position(last)
        return range(max(0, size - suffix), size)
    start = position(first)
    end = position(last) if last else size - 1
    if last and end < start:
        return None
    return range(start, min(end + 1, size))


class Handler(BaseHTTPRequestHandler):
    server_version = "Benchmark-Studio"
    sys_version = ""
    timeout = 30
    _body_consumed = False
    _security_action = None
    _security_actor = None

    def log_request(self, code="-", size="-"):
        LOG.info("%s %s %s", self.client_address[0], self.command, str(code))

    def log_message(self, fmt, *args):
        LOG.warning("Could not process the HTTP request (%s).", self.client_address[0])

    def _request_security_action(self, path):
        if path.startswith(self.server.cookie_path):
            route = path[len(self.server.base_path):]
            if route == "/api/admin/client-bundle" and self.command in ("GET", "HEAD"):
                return None
            return SECURITY_ACTIONS.get(route)
        return None

    def _record_security_event(self, status, code):
        action, self._security_action = self._security_action, None
        if action:
            try:
                self.server.store.record_security_event(
                    action, self._security_actor, self.security_client_ip(), code, status,
                )
            except (sqlite3.Error, OSError):
                LOG.exception("Could not persist a security event.")

    def send_error(self, code, message=None, explain=None):
        if code == HTTPStatus.NOT_IMPLEMENTED and hasattr(self, "headers"):
            try:
                path = urlsplit(self.path).path
            except ValueError:
                path = ""
            self._security_action = self._request_security_action(path)
            self._security_actor = None
            self._record_security_event(code, "unsupported_method")
        super().send_error(code, message, explain)

    def security_client_ip(self):
        peer = self.client_address[0]
        if peer in self.server.trusted_proxies and getattr(self, "headers", None) is not None:
            forwarded = _proxy_client_ip(self.headers)
            if forwarded is not None:
                return str(forwarded)
        return peer

    def _direct_loopback(self):
        peer = self.client_address[0]
        return (is_loopback(peer) and peer not in self.server.trusted_proxies
                and is_loopback(urlsplit(self.server.origin).hostname))

    def _direct_machine_http(self):
        if self.client_address[0] in self.server.trusted_proxies or any(
            header in self.headers for header in ("X-Real-IP", "X-Forwarded-For", "Forwarded")
        ):
            return False
        return self.server.network_http or self._direct_loopback()

    def _machine_enrollment_address(self):
        peer = self.client_address[0]
        direct = self._direct_machine_http()
        if direct and self._direct_loopback():
            return peer
        proxied = peer in self.server.trusted_proxies
        if not direct and not (self.server.secure and (proxied or isinstance(self.connection, SSLSocket))):
            _reject(403, "pairing_requires_https", "Use HTTPS or the configured direct HTTP dashboard address to enroll.")
        address = _proxy_client_ip(self.headers) if proxied else ipaddress.ip_address(peer)
        if address is not None and str(address) not in self.server.trusted_proxies:
            if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
                address = address.ipv4_mapped
            if str(address) not in self.server.trusted_proxies and any(
                address in network for network in self.server.enrollment_networks
            ):
                return str(address)
        _reject(403, "machine_enrollment_unavailable", "Automatic workstation enrollment is unavailable on this network.")

    def _headers(self, status, content_type, size, *, cookie=None, attachment=None, retry_after=None,
                 etag=None, content_range=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store, no-transform" if etag else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        if etag:
            self.send_header("ETag", etag)
            self.send_header("Accept-Ranges", "bytes")
        if content_range:
            self.send_header("Content-Range", content_range)
        if attachment:
            fallback = re.sub(r"[^A-Za-z0-9_.-]", "_", attachment) or "benchmark-studio-download"
            name = quote(attachment, safe="")
            self.send_header("Content-Disposition", f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{name}")
        self.end_headers()

    def _send(self, status, body, content_type, **headers):
        self._headers(status, content_type, len(body), **headers)
        if self.command != "HEAD":
            self.wfile.write(body)
        if status >= 400 and self.command in ("POST", "DELETE") and not self._body_consumed:
            self._discard_rejected_body()

    def _discard_rejected_body(self):
        # Windows can reset a rejected upload when closing a socket with queued request bytes.
        # The response is already sent. Discard at most a bounded amount before closing.
        length = self.headers.get("Content-Length", "")
        if not re.fullmatch(r"[0-9]{1,12}", length):
            return
        remaining = min(int(length), 1024 * 1024)
        deadline = time.monotonic() + 0.25
        try:
            while remaining:
                window = deadline - time.monotonic()
                if window <= 0:
                    break
                self.connection.settimeout(window)
                data = self.rfile.read1(min(remaining, 64 * 1024))
                if not data:
                    break
                remaining -= len(data)
        except OSError:
            pass

    def _json(self, status, payload, *, security_code=None, **headers):
        if self._security_action:
            self._record_security_event(status, security_code or payload["code"])
        self._send(status, json_bytes(payload), "application/json; charset=utf-8", **headers)

    def _file(self, path, content_type, attachment=None, bundle=None):
        try:
            stream = path.open("rb")
        except FileNotFoundError:
            if bundle:
                _reject(404, "bundle_unavailable", "No benchmark bundle is configured.")
            raise
        with stream:
            stamp = os.fstat(stream.fileno())
            if bundle and not bundle.available(stamp):
                _reject(404, "bundle_unavailable", "The requested benchmark bundle is unavailable.")
            size = stamp.st_size
            etag = f'"{bundle.sha256}"' if bundle else None
            interval = None
            if bundle and self.command == "GET":
                requested = self.headers.get_all("Range", [])
                validator = self.headers.get_all("If-Range", [])
                if len(requested) == 1 and (not validator or (len(validator) == 1 and validator[0].strip() == etag)):
                    interval = _byte_range(requested[0], size)
            if interval is None:
                self._headers(200, content_type, size, attachment=attachment, etag=etag)
                if self.command != "HEAD":
                    shutil.copyfileobj(stream, self.wfile, length=512 * 1024)
            elif not interval:
                self._headers(416, content_type, 0, etag=etag, content_range=f"bytes */{size}")
            else:
                self._headers(206, content_type, len(interval), attachment=attachment, etag=etag,
                              content_range=f"bytes {interval.start}-{interval.stop - 1}/{size}")
                stream.seek(interval.start)
                remaining = len(interval)
                while remaining and (data := stream.read(min(remaining, 512 * 1024))):
                    self.wfile.write(data)
                    remaining -= len(data)

    def _body_length(self, max_bytes, media_type):
        if self.headers.get_content_type() not in media_type:
            _reject(415, "content_type", f"This request requires the content type {media_type[0]}.")
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or len(lengths[0]) > 12 or not lengths[0].isascii() or not lengths[0].isdecimal():
            _reject(411, "length_required", "A valid Content-Length header is required.")
        length = int(lengths[0])
        if length < 1 or length > max_bytes:
            _reject(413, "too_large", "The request body exceeds the allowed size.")
        return length

    def _read(self, max_bytes, media_type):
        length = self._body_length(max_bytes, media_type)
        body = self.rfile.read(length)
        self._body_consumed = len(body) == length
        if len(body) != length:
            _reject(400, "incomplete_request", "The request body is incomplete.")
        return body

    def _object(self, max_bytes=8192):
        body = self._read(max_bytes, ("application/json",))
        try:
            payload = strict_json(body)
        except (ValueError, RecursionError):
            _reject(400, "invalid_json", "A valid JSON object is required.")
        if not isinstance(payload, dict):
            _reject(400, "invalid_json", "A valid JSON object is required.")
        return payload

    def _cookie_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            name = self.server.cookie_name
            return cookie[name].value if name in cookie else None
        except CookieError:
            return None

    def _cookie(self, value, expiry):
        cookie = f"{self.server.cookie_name}={value}; Path={self.server.cookie_path}; Max-Age={expiry}; HttpOnly; SameSite=Strict"
        return cookie + ("; Secure" if self.server.secure else "")

    def _session(self, role=None, *, csrf=False, allow_initial=False):
        token = self._cookie_token()
        session = self.server.store.session(token)
        if not session:
            _reject(401, "login_required", "Sign in to continue.")
        if self._security_action == "manual_upload":
            self._security_actor = session["user"]
        if role and session["role"] != role:
            _reject(403, "forbidden", "Administrator access is required.")
        if session["passwordChangeRequired"] and not allow_initial:
            _reject(403, "password_change_required", "Change the initial password to continue.")
        if csrf:
            header = self.headers.get("X-CSRF-Token", "")
            if not header.isascii() or not hmac.compare_digest(header, session["csrf"]):
                _reject(403, "csrf", "The session security token is invalid. Reload and try again.")
        return token, session

    def _manage(self, query):
        if query.get("manage") == ["1"]:
            self._session("admin")
            return True
        return False

    def _can_view_hardware(self, manage=False):
        if manage or self.server.store.public_hardware(self.server.hardware):
            return True
        session = self.server.store.session(self._cookie_token())
        return bool(session and session["role"] == "admin" and not session["passwordChangeRequired"])

    def _login(self):
        payload = self._object()
        username = payload.get("username")
        password = payload.get("password")
        if isinstance(username, str) and USERNAME_PATTERN.fullmatch(username):
            self._security_actor = username
        if not isinstance(username, str) or not isinstance(password, str):
            _reject(400, "invalid_credentials", "Enter a username and password.")
        try:
            password_length = len(password.encode("utf-8"))
        except UnicodeEncodeError:
            password_length = 0
        if not 1 <= len(username) <= 64 or not 1 <= password_length <= PASSWORD_LIMIT or not username.isascii():
            _reject(401, "invalid_credentials", "The username or password is incorrect.")
        client_ip = self.security_client_ip()
        self.server.check_login_limit(client_ip)
        created = self.server.store.create_session(username, password)
        if not created:
            _reject(401, "invalid_credentials", "The username or password is incorrect.")
        self.server.reset_login_limit(client_ip)
        token, session = created
        old_token = self._cookie_token()
        if old_token and self.server.store.session(old_token):
            self.server.store.close_session(old_token)
        self._json(200, _identity(session), cookie=self._cookie(token, SESSION_SECONDS), security_code="signed_in")

    def _machine_pairing(self, *, issue=False):
        if not self.server.secure and not self._direct_machine_http():
            _reject(403, "pairing_requires_https", "Use HTTPS or the configured direct HTTP dashboard address to pair.")
        store = self.server.store
        if issue:
            token, _ = self._session("admin", csrf=True)
            payload = self._object()
            if set(payload) != {"name"}:
                _reject(400, "invalid_pairing", "Enter the workstation name.")
            self._json(201, store.create_machine_pairing(payload["name"], token))
        else:
            payload = self._object()
            if set(payload) != {"code"}:
                _reject(400, "invalid_pairing", "Enter the workstation pairing code.")
            result = store.redeem_machine_pairing(payload["code"])
            if not result:
                _reject(401, "pairing_code_invalid", "The pairing code is invalid, expired, or already used.")
            self._json(201, result)

    def _machine_enrollment(self):
        address = self._machine_enrollment_address()
        payload = self._object()
        if set(payload) not in ({"name", "token"}, {"name", "token", "installationId"}):
            _reject(400, "invalid_machine_enrollment", "Provide the workstation name and credential.")
        if "installationId" in payload and not isinstance(payload["installationId"], str):
            _reject(422, "invalid_machine_enrollment", "Provide a valid workstation installation ID.")
        try:
            machine_id, created = self.server.store.enroll_machine(
                payload["name"], payload["token"], address, payload.get("installationId")
            )
        except MachineEnrollmentConflict as error:
            _reject(409, "enrollment_conflict", str(error))
        except MachineEnrollmentLimited as error:
            self._json(429, {"error": str(error), "code": "enrollment_rate_limited"},
                       retry_after=error.retry_after)
            return
        self._json(201 if created else 200, {"id": machine_id})

    def _upload(self, machine=False):
        received = datetime.now(UTC).date()
        if machine:
            auth = self.headers.get("Authorization", "")
            token = auth[7:] if auth.startswith("Bearer ") else None
            machine_id = self.server.store.machine(token)
            if not machine_id:
                _reject(401, "machine_authorization_required", "An active machine credential is required.")
            self._security_actor = machine_id
            actor = f"machine:{machine_id}"
        else:
            token, session = self._session(csrf=True)
            actor = f"session:{session['user']}"
        if not self.server.uploads.acquire(blocking=False):
            _reject(503, "upload_busy", "The upload queue is full. Try again shortly.")
        try:
            remaining = self._body_length(SUITE_LIMIT, ("application/zip", "application/octet-stream", "application/x-zip-compressed"))
            deadline = time.monotonic() + 240
            with tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024) as archive:
                while remaining:
                    window = deadline - time.monotonic()
                    if window <= 0:
                        _reject(408, "upload_timeout", "The benchmark upload timed out.")
                    self.connection.settimeout(min(window, self.timeout))
                    try:
                        chunk = self.rfile.read1(min(remaining, 512 * 1024))
                    except TimeoutError:
                        _reject(408, "upload_timeout", "The benchmark upload timed out.")
                    if not chunk:
                        _reject(400, "incomplete_request", "The request body is incomplete.")
                    archive.write(chunk)
                    remaining -= len(chunk)
                self._body_consumed = True
                self.connection.settimeout(self.timeout)
                receipt = self.server.store.ingest(
                    archive, actor, token, publish=True, publish_image=False, received_date=received,
                )
        finally:
            self.server.uploads.release()
        if receipt["duplicate"]:
            self._json(200, receipt, security_code="duplicate_upload")
        else:
            self._json(201, receipt, security_code="upload_accepted")

    def _receive_client_zip(self, archive, length):
        digest = sha256()
        remaining = length
        deadline = time.monotonic() + 1800
        with archive.open("xb") as stream:
            while remaining:
                window = deadline - time.monotonic()
                if window <= 0:
                    _reject(408, "bundle_upload_timeout", "The client ZIP upload timed out.")
                self.connection.settimeout(min(window, self.timeout))
                chunk = self.rfile.read1(min(remaining, 1024**2))
                if not chunk:
                    _reject(400, "incomplete_request", "The request body is incomplete.")
                digest.update(chunk)
                stream.write(chunk)
                remaining -= len(chunk)
            self._body_consumed = True
            stream.flush()
            os.fsync(stream.fileno())
        return digest.hexdigest()

    def _publish_client_bundle(self):
        from .scenarios import ScenarioVersionConflict
        from .targets import read_targets

        token, session = self._session("admin", csrf=True)
        if self.server.client_releases.active():
            raise ReleaseConflict("Use Client releases to publish a new client release.")
        length = self._body_length(BUNDLE_LIMIT, ("application/zip", "application/octet-stream", "application/x-zip-compressed"))
        if not self.server.bundle_upload.acquire(blocking=False):
            _reject(503, "bundle_upload_busy", "A client bundle is already being published.")
        try:
            directory = self.server.bundle_directory
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            if shutil.disk_usage(directory).free < length:
                _reject(507, "bundle_storage_full", "The server does not have enough space to receive this ZIP.")
            with tempfile.TemporaryDirectory(dir=directory, prefix=".incoming-") as temporary:
                archive = Path(temporary) / "release.zip"
                checksum = self._receive_client_zip(archive, length)
                try:
                    name, version, scenarios = inspect_archive(archive)
                    targets = read_targets(archive)
                except InvalidBundle as error:
                    _reject(422, "client_bundle_invalid", str(error))
                published = {"name": name, "version": version, "sha256": checksum, "bytes": length}
                source = Bundle(archive, version, published=published, checksum=checksum)
                try:
                    download, download_target = self.server.prepare_client_download(source, Path(temporary))
                    changed, download = self.server.publish_bundle(
                        source, download, download_target, scenarios, targets, session["user"], token,
                    )
                except InvalidBundle as error:
                    _reject(422, "client_bundle_invalid", str(error))
                except ScenarioVersionConflict as error:
                    _reject(409, "scenario_version_conflict", str(error))
            self._json(201 if changed else 200, {"bundle": download.info, "scenarioCount": len(scenarios)},
                       security_code="bundle_published" if changed else "bundle_unchanged")
        except OSError as error:
            if error.errno == errno.ENOSPC or getattr(error, "winerror", None) == 112:
                _reject(507, "bundle_storage_full", "The server does not have enough space to receive this ZIP.")
            raise
        finally:
            self.server.bundle_upload.release()

    def _change_client_release(self, operation):
        from .scenarios import ScenarioVersionConflict

        token, session = self._session("admin", csrf=True)
        manager = self.server.client_releases
        username = session["user"]
        if operation in ("components", "import"):
            if not self.server.bundle_upload.acquire(blocking=False):
                _reject(503, "bundle_upload_busy", "A client ZIP is already being received.")
            try:
                if operation == "components":
                    length = self._body_length(BUNDLE_LIMIT, ("application/zip", "application/octet-stream",
                                                              "application/x-zip-compressed"))
                    item = manager.upload_component(length, lambda path: self._receive_client_zip(path, length),
                                                    username, token)
                else:
                    payload = self._object()
                    if set(payload) != {"name"}:
                        _reject(400, "invalid_request", "Provide the server inbox ZIP filename.")
                    item = manager.import_component(payload["name"], username, token)
                self._json(201, {"component": item})
            except InvalidBundle as error:
                _reject(422, "client_bundle_invalid", str(error))
            except OSError as error:
                if error.errno == errno.ENOSPC or getattr(error, "winerror", None) == 112:
                    raise ReleaseSpace("The server does not have enough space to receive this ZIP.") from error
                raise
            finally:
                self.server.bundle_upload.release()
            return
        if operation == "draft":
            self._json(200, manager.save(self._object(256 * 1024), username, token))
            return
        fields = {"revision"} if operation == "build" else {"revision", "jobId"}
        payload = self._object()
        if set(payload) != fields:
            _reject(400, "invalid_request", "Provide the current release draft revision.")
        if operation == "build":
            self._json(202, manager.start(payload["revision"], username, token))
        else:
            try:
                state = manager.publish(payload["revision"], payload["jobId"], username, token)
            except ScenarioVersionConflict as error:
                _reject(409, "scenario_version_conflict", str(error))
            self._json(200, state, security_code="bundle_published")

    def _static(self, raw_path):
        try:
            path = unquote(raw_path, errors="strict")
            names = path[1:].split("/") if path != "/" else ["index.html"]
            if any(name in ("", ".", "..") or "\\" in name or "\0" in name for name in names):
                raise ValueError("invalid static name")
            file = self.server.dashboard.joinpath(*names).resolve()
            if (
                not file.is_relative_to(self.server.dashboard)
                or file.suffix.lower() not in STATIC_TYPES
                or not file.is_file()
                or file.relative_to(self.server.dashboard).parts[0].casefold() in ("restricted", "tests")
            ):
                raise ValueError("unknown static file")
        except (ValueError, OSError):
            _reject(404, "not_found", "This page could not be found.")
        media = mimetypes.guess_type(file)[0] or "application/octet-stream"
        charset = "; charset=utf-8" if media.startswith("text/") else ""
        self._file(file, media + charset)

    def _restricted_asset(self, filename, roles):
        session = self.server.store.session(self._cookie_token())
        if session is None or session["role"] not in roles or session["passwordChangeRequired"]:
            _reject(404, "not_found", "This page could not be found.")
        path = self.server.dashboard / "restricted" / filename
        if not path.is_file():
            _reject(404, "not_found", "This page could not be found.")
        self._file(path, "text/javascript; charset=utf-8")

    def _catalog_archive(self, *, change):
        token, session = self._session("admin", csrf=change)
        store = self.server.store
        configured = {
            "configured_targets": self.server.current_configured_targets(),
            "configured_scenarios": self.server.current_configured_catalog(),
        }
        if change:
            payload = self._object(1024)
            key = (payload.get("kind"), payload.get("id"), payload.get("version"))
            if set(payload) != {"kind", "id", "version", "archived"} or type(payload["archived"]) is not bool or not valid_catalog_key(*key):
                _reject(400, "invalid_catalog_entry", "Supply a catalog kind, ID, version, and archive setting.")
            result = store.set_catalog_archive(key, payload["archived"], session["user"], token, **configured)
            if result is None:
                _reject(404, "not_found", "This catalog entry could not be found.")
        else:
            result = store.admin_catalog(session["user"], token, **configured)
        self._json(200, result)

    def _get(self, path, query):
        if path == "/api/session":
            self._json(200, _identity(self.server.store.session(self._cookie_token())))
        elif path in RESTRICTED_ASSETS:
            self._restricted_asset(*RESTRICTED_ASSETS[path])
        elif path == "/api/admin/security":
            token, session = self._session("admin")
            self._json(200, self.server.store.security_settings(self.server.hardware, session["user"], token))
        elif path == "/api/admin/upload-cooldown":
            token, session = self._session("admin")
            self._json(200, self.server.store.upload_cooldown(session["user"], token))
        elif path == "/api/admin/security/events":
            token, session = self._session("admin")
            cursor = query.get("before")
            if cursor is not None and (
                len(cursor) != 1 or not re.fullmatch(r"[1-9][0-9]{0,18}", cursor[0]) or int(cursor[0]) >= 2**63
            ):
                _reject(400, "invalid_cursor", "The page cursor is invalid. Reload the list.")
            if query.keys() - {"before", "action", "outcome"}:
                _reject(400, "invalid_filter", "Unknown security activity filter.")
            filters = {}
            for field, choices in (("action", SECURITY_ACTIONS.values()), ("outcome", ("success", "failure"))):
                if field in query:
                    values = query[field]
                    if len(values) != 1 or values[0] not in choices:
                        _reject(400, "invalid_filter", "Invalid security activity filter.")
                    filters[field] = values[0]
            self._json(200, self.server.store.security_events(
                session["user"], token, int(cursor[0]) if cursor else None, **filters,
            ))
        elif path == "/api/sprints":
            token, session = self._session("admin")
            settings = self.server.store.upload_settings(session["user"], token)
            release = self.server.client_releases.public(with_id=True)
            if release.get("id"):
                settings["availableRelease"] = release
            self._json(200, settings)
        elif path == "/api/benchmark-periods":
            active = self.server.store.active_period()
            self._json(200, {"periods": self.server.client_releases.periods(), "activePeriodId": active["id"] if active else None})
        elif path == "/api/admin/client-bundle":
            self._session("admin")
            bundle = self.server.current_bundle()
            self._json(200, {"bundle": bundle.info if bundle else None})
        elif path == CLIENT_RELEASES_PATH:
            self._session("admin")
            self._json(200, self.server.client_releases.state())
        elif path == "/api/client-bundles":
            self._json(200, self.server.client_releases.public())
        elif path == "/api/admin/catalog":
            self._catalog_archive(change=False)
        elif path == "/api/release":
            requested = query.get("bundle")
            if requested is not None and (len(requested) != 1 or not SLUG.fullmatch(requested[0])):
                _reject(400, "invalid_bundle_id", "Provide a valid client package identifier.")
            bundle = self.server.client_releases.bundle(requested[0]) if requested else self.server.current_bundle()
            release = {
                "bundle": bundle.info if bundle else None,
                "sourceSha256": bundle.source_sha256 if bundle else None,
            }
            if requested:
                release["bundleId"] = requested[0]
            self._json(200, release)
        elif path == "/api/scenarios" or path.startswith("/api/scenarios/"):
            from .scenarios import serve_scenario

            serve_scenario(self, path, query, context=_context(query) if path == "/api/scenarios" else None)
        elif path == "/api/contexts":
            contexts = self.server.store.contexts(self.server.current_configured_targets())
            for entry in contexts:
                labels = self.server.area_labels.get(entry["id"])
                if labels:
                    entry.pop("shortName", None)
                    entry.pop("translations", None)
                    entry.update(labels)
            self._json(200, {"contexts": contexts})
        elif path == "/api/targets":
            targets = self.server.store.target_catalog(
                include_hidden=self._manage(query),
                configured_targets=self.server.current_configured_targets(),
                configured_scenarios=self.server.current_configured_catalog(),
                context=_context(query),
            )
            self._json(200, {"targets": targets})
        elif path == "/api/computers":
            include_hardware = self._can_view_hardware()
            rows = self.server.store.list_computers(include_hardware, context=_context(query))
            self._json(200, {"computers": [project_computer(row, include_hardware) for row in rows]})
        elif match := SUITE_PUBLICATION.fullmatch(path):
            if query.get("first") == ["1"]:
                self._json(200, self.server.store.suite_publication(match[1]))
            else:
                self._json(200, {"publishedCount": self.server.store.published_suite_count(match[1])})
        elif path == "/api/runs":
            manage = self._manage(query)
            raw_limit = query.get("limit", ["500"])
            if len(raw_limit) != 1 or not re.fullmatch(r"[0-9]{1,4}", raw_limit[0]) or not 1 <= int(raw_limit[0]) <= 2000:
                _reject(400, "invalid_limit", "The limit must be between 1 and 2000.")
            limit = int(raw_limit[0])
            after = query.get("after")
            if after is not None and (len(after) != 1 or not re.fullmatch(RUN_ID, after[0])):
                _reject(400, "invalid_cursor", "The page cursor is invalid.")
            context = _context(query)
            scenario = None
            if "scenario" in query or "scenarioVersion" in query:
                keys = ("scenario", "scenarioVersion")
                if not all(len(query.get(key, [])) == 1 and 0 < len(query[key][0]) <= 256 for key in keys):
                    _reject(400, "invalid_filter", "Choose a scenario and its exact version.")
                scenario = tuple(query[key][0] for key in keys)
            if not manage and not after and not scenario and query.get("summary") == ["1"]:
                index = self.server.store.summary_index(context, limit)
                if index:
                    bundle = self.server.current_bundle()
                    self._json(200, {"summaryIndex": index, "runs": [], "nextCursor": None,
                                     "bundle": bundle.info if bundle else None, "activePeriod": self.server.store.active_period()})
                    return
            filters = {}
            if manage:
                for field in ("computer", "application", "period"):
                    if field in query:
                        if len(query[field]) != 1 or not 0 < len(query[field][0]) <= 256:
                            _reject(400, "invalid_filter", "Choose one filter value.")
                        filters[field] = query[field][0]
            rows = self.server.store.list_runs(manage, limit + 1, after[0] if after else None,
                                               context=context, filters=filters, scenario=scenario)
            if rows is None:
                _reject(400, "invalid_cursor", "The page cursor has expired. Reload the list.")
            bundle = self.server.current_bundle()
            include_hardware = self._can_view_hardware(manage)
            self._json(200, {
                **({"choices": self.server.store.management_choices()}
                   if manage and query.get("choices") == ["1"] and len(rows) > limit else {}),
                "runs": [_run_projection(row, manage, include_hardware) for row in rows[:limit]],
                "activePeriod": self.server.store.active_period(),
                "truncated": len(rows) > limit,
                "nextCursor": rows[limit - 1]["id"] if len(rows) > limit else None,
                "bundle": bundle.info if bundle else None,
            })
        elif path.startswith("/api/admin/reports/"):
            token, session = self._session("admin")
            from .reports import REPORT_TYPES, write_report

            extension = path.removeprefix("/api/admin/reports/")
            if extension not in REPORT_TYPES:
                _reject(404, "not_found", "This report format is unavailable.")

            store = self.server.store
            with tempfile.TemporaryDirectory(dir=store.path.parent, prefix="benchmark-report-") as temporary:
                suffix = "zip" if extension == "md-zip" else extension
                report = Path(temporary) / f"benchmark-measurements-{datetime.now(UTC):%Y-%m-%d}.{suffix}"
                with store.report_snapshot(session["user"], token) as db:
                    write_report(db, extension, report)
                self._file(report, REPORT_TYPES[extension], attachment=report.name)
        elif path in ("/api/backup", "/api/metrics-export"):
            token, session = self._session("admin")
            store = self.server.store
            with tempfile.TemporaryDirectory(dir=store.path.parent, prefix="benchmark-studio-export-") as temporary:
                if path == "/api/metrics-export":
                    snapshot = Path(temporary) / "benchmark-studio-metrics.sqlite3"
                    store.export_metrics(snapshot, session["user"], token)
                else:
                    snapshot = Path(temporary) / "benchmark-studio-backup.sqlite3"
                    store.backup(snapshot, session["user"], token)
                self._file(snapshot, "application/vnd.sqlite3", attachment=snapshot.name)
        elif path == "/download":
            bundle = self.server.current_bundle()
            if not bundle:
                _reject(404, "bundle_unavailable", "No benchmark bundle is configured.")
            digest = query.get("sha256")
            if digest is not None and digest != [bundle.sha256]:
                _reject(404, "bundle_replaced", "This client bundle is no longer current. Reload the dashboard for the latest download.")
            self._file(bundle.path, "application/zip", attachment=bundle.info["name"], bundle=bundle)
        elif match := PERIOD_DOWNLOAD.fullmatch(path):
            bundle = self.server.client_releases.period_bundle(*match.groups())
            if not bundle:
                _reject(404, "bundle_unavailable", "This benchmark period package is unavailable.")
            self._file(bundle.path, "application/zip", attachment=bundle.info["name"], bundle=bundle)
        elif path.startswith("/download/"):
            slug = path.removeprefix("/download/")
            bundle = self.server.client_releases.bundle(slug) if SLUG.fullmatch(slug) and slug != "full" else None
            if not bundle or query.get("sha256") != [bundle.sha256]:
                _reject(404, "bundle_unavailable", "This client package is unavailable. Refresh Downloads and try again.")
            self._file(bundle.path, "application/zip", attachment=bundle.info["name"], bundle=bundle)
        elif match := RUN_PATH.fullmatch(path):
            run_id, image_path = match.groups()
            if image_path:
                image = self.server.store.image(run_id)
                if not image:
                    _reject(404, "not_found", "No published screenshot was found.")
                self._send(200, image, "image/png")
            else:
                manage = self._manage(query)
                row = self.server.store.detail(run_id, manage)
                if not row:
                    _reject(404, "not_found", "The run could not be found.")
                self._json(200, _run_projection(row, manage, self._can_view_hardware(manage), detail=True))
        elif path.startswith("/api/"):
            _reject(404, "not_found", "The API route could not be found.")
        else:
            self._static(path)

    def _change(self, path):
        store = self.server.store
        if self.command == "POST":
            if path == "/api/login":
                self._login()
                return
            if path == "/api/logout":
                token, _ = self._session(csrf=True, allow_initial=True)
                store.close_session(token)
                self._json(200, SIGNED_OUT, cookie=self._cookie("", 0))
                return
            if path == "/api/password":
                token, session = self._session(csrf=True, allow_initial=True)
                values = self._object()
                if set(values) != {"currentPassword", "newPassword"}:
                    _reject(400, "invalid_password_change", "Provide both the current and new passwords.")
                store.change_password(token, session["user"], values["currentPassword"], values["newPassword"])
                self._json(200, SIGNED_OUT, cookie=self._cookie("", 0))
                return
            if path in ("/api/upload", "/api/machine-upload"):
                self._upload(machine=path == "/api/machine-upload")
                return
            if path in ("/api/runs/delete", "/api/runs/publish"):
                token, session = self._session("admin", csrf=True)
                payload = self._object(1024 * 1024)
                run_ids = payload.get("runIds")
                if (set(payload) != {"runIds"} or not isinstance(run_ids, list) or not run_ids
                        or any(not isinstance(run_id, str) or not re.fullmatch(RUN_ID, run_id) for run_id in run_ids)):
                    _reject(400, "invalid_run_ids", "Supply a list of valid run IDs.")
                if path == "/api/runs/publish":
                    self._json(200, {"published": store.publish_runs(run_ids, session["user"], token)})
                else:
                    self._json(200, {"deleted": store.delete_runs(run_ids, session["user"], token)})
                return
            if path in ("/api/admin/machine-pairings", "/api/machine-pairing/redeem"):
                self._machine_pairing(issue=path == "/api/admin/machine-pairings")
                return
            if path == "/api/machine-enrollment":
                self._machine_enrollment()
                return
            if path == "/api/admin/client-bundle":
                self._publish_client_bundle()
                return
            if path.startswith(CLIENT_RELEASES_PATH + "/"):
                operation = path.removeprefix(CLIENT_RELEASES_PATH + "/")
                if operation in ("components", "import", "draft", "build", "publish"):
                    self._change_client_release(operation)
                    return
            if path == "/api/admin/catalog":
                self._catalog_archive(change=True)
                return
            if path == "/api/admin/security":
                token, session = self._session("admin", csrf=True)
                settings = self._object()
                if (not settings or not settings.keys() <= {"publicHardware", "autoPublishMachineRuns"}
                        or any(type(value) is not bool for value in settings.values())):
                    _reject(400, "invalid_security_settings", "Supply valid Boolean security settings.")
                self._json(200, store.set_security_settings(settings, self.server.hardware, session["user"], token))
                return
            if path == "/api/admin/upload-cooldown":
                token, session = self._session("admin", csrf=True)
                self._json(200, store.set_upload_cooldown(self._object(), session["user"], token))
                return
            if path == "/api/upload-policy":
                token, session = self._session("admin", csrf=True)
                policy = self._object()
                if set(policy) != {"uploadsEnabled"}:
                    _reject(400, "invalid_upload_policy", "Supply the upload setting.")
                result = store.set_upload_policy(policy["uploadsEnabled"], session["user"], token)
                self._json(200, result)
                return
            sprint = SPRINT_PATH.fullmatch(path)
            if path == "/api/sprints" or sprint:
                token, session = self._session("admin", csrf=True)
                fields = self._object()
                required = {"name", "startDate", "endDate"}
                if not required <= fields.keys() <= required | {"releaseId", "graceDays"}:
                    _reject(400, "invalid_sprint", "Provide the benchmark period name, start date, and end date.")
                prepared = None
                if fields.get("releaseId") is not None:
                    prepared = self.server.client_releases.prepare_sprint_release(fields["releaseId"])
                result = store.save_sprint(sprint[1] if sprint else None, fields, session["user"], token,
                                           prepared_release=prepared)
                if result is None:
                    _reject(404, "not_found", "The benchmark period could not be found.")
                self._json(200 if sprint else 201, result)
                return
            if path.startswith("/api/scenarios/"):
                from .scenarios import edit_scenario

                edit_scenario(self, path)
                return
        match = RUN_PATH.fullmatch(path)
        if not match or match[2]:
            _reject(404, "not_found", "The operation could not be found.")
        token, session = self._session("admin", csrf=True)
        run_id = match[1]
        if self.command == "DELETE":
            value = store.delete(run_id, session["user"], token)
            if not value:
                _reject(404, "not_found", "The run could not be found.")
            self._json(200, {"deleted": True})
        elif self.command == "POST":
            payload = self._object()
            if not payload or not set(payload) <= {"visible", "imagePublished"} or any(type(item) is not bool for item in payload.values()):
                _reject(400, "invalid_visibility", "Supply valid visibility settings.")
            value = store.publish(run_id, payload, session["user"], token)
            if value is False:
                _reject(404, "not_found", "The run could not be found.")
            self._json(200, value)

    def _dispatch(self):
        try:
            parsed = urlsplit(self.path)
            self._security_action = self._request_security_action(parsed.path)
            self._security_actor = None
            if [value.lower() for value in self.headers.get_all("Host", [])] != [self.server.authority]:
                _reject(400, "invalid_host", "The requested host is not configured.")
            if self.headers.get("Transfer-Encoding"):
                _reject(400, "transfer_encoding", "Send the request with a Content-Length header.")
            if parsed.scheme or parsed.netloc:
                _reject(400, "invalid_path", "Invalid request path.")
            origins = self.headers.get_all("Origin", [])
            if origins and origins != [self.server.origin]:
                _reject(403, "origin", "Send the request from the panel origin.")
            if self.headers.get("Sec-Fetch-Site") == "cross-site" and self.command not in ("GET", "HEAD"):
                _reject(403, "origin", "Send the request from the panel origin.")
            base = self.server.base_path
            if base and parsed.path == base and self.command in ("GET", "HEAD"):
                self.send_response(308)
                query = quote(parsed.query, safe="!$&'()*+,-./:;=?@_%~")
                location = base + "/" + ("?" + query if query else "")
                self.send_header("Location", location)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if not parsed.path.startswith(self.server.cookie_path):
                _reject(404, "not_found", "This page could not be found.")
            route = parsed.path[len(base):]
            if self.command in ("GET", "HEAD"):
                query = parse_qs(parsed.query, keep_blank_values=True, max_num_fields=12)
                self._get(route, query)
            else:
                self._change(route)
        except Problem as error:
            self._json(error.status, {"error": str(error), "code": error.code})
        except SuiteArchiveRequired as error:
            self._json(422, {"error": str(error), "code": "suite_archive_required"})
        except InvalidResult as error:
            self._json(422, {"error": str(error), "code": "invalid_package"})
        except SuiteConflict as error:
            self._json(409, {"error": str(error), "code": "suite_conflict"})
        except Conflict as error:
            self._json(409, {"error": str(error), "code": "run_conflict"})
        except AccessChanged as error:
            self._json(401, {"error": str(error), "code": "authorization_changed"})
        except UploadUnavailable as error:
            self._json(403, {"error": str(error), "code": error.code})
        except UploadCooldown as error:
            self._json(429, {
                "error": str(error), "code": "upload_cooldown", "retryAfterSeconds": error.retry_after_seconds,
                "nextAllowedUtc": error.next_allowed_utc,
            }, retry_after=error.retry_after_seconds)
        except InvalidCurrentPassword as error:
            self._json(422, {"error": str(error), "code": "invalid_current_password"})
        except InvalidNewPassword as error:
            self._json(422, {"error": str(error), "code": error.code})
        except SprintReleaseError as error:
            self._json(error.status, {"error": str(error), "code": error.code})
        except ReleaseConflict as error:
            self._json(409, {"error": str(error), "code": "release_conflict"})
        except ReleaseSpace as error:
            self._json(507, {"error": str(error), "code": "bundle_storage_full"})
        except StoreError as error:
            self._json(422, {"error": str(error), "code": "invalid_operation"})
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, TimeoutError):
            self._record_security_event(499, "request_interrupted")
            self.close_connection = True
        except ValueError:
            self._json(400, {"error": "Invalid request format.", "code": "invalid_request"})
        except (sqlite3.Error, OSError):
            LOG.exception("Could not complete the server operation.")
            self._json(500, {"error": "The server could not complete the request.", "code": "server_error"})

    do_GET = _dispatch
    do_HEAD = _dispatch
    do_POST = _dispatch
    do_DELETE = _dispatch


def is_loopback(address):
    try:
        return ipaddress.ip_address(address).is_loopback
    except ValueError:
        return address == "localhost"


def normalize_base_path(value):
    if value in ("", "/"):
        return ""
    if not isinstance(value, str) or not re.fullmatch(r"(?:/[A-Za-z0-9._~-]+)+/?", value):
        raise StoreError("Use an absolute panel path such as /test.")
    path = value.removesuffix("/")
    if any(segment in (".", "..") for segment in path.split("/")):
        raise StoreError("The panel path must not contain traversal segments.")
    return path
