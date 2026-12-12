"""Observe a server-side client ZIP and publish only complete releases."""

from hashlib import sha256
import logging
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import tempfile
from threading import Event, Thread
import time

from .bundles import DISK_BUNDLE_LIMIT, InvalidBundle, _check_directory, inspect_archive, managed_archive
from .http import Bundle
from .scenarios import ScenarioVersionConflict
from .store import StoreError
from .targets import read_targets


LOG = logging.getLogger(__name__)
POLL_SECONDS = 2
STABLE_SECONDS = 2
RETRY_SECONDS = 20


class WatchStopped(Exception):
    pass


def _identity(file):
    return file.st_dev, file.st_ino, file.st_size, file.st_mtime_ns


def _stamp(file):
    return ":".join(str(field) for field in (*_identity(file), file.st_ctime_ns))


class BundleDrop:
    def __init__(self, server):
        self.server = server
        self.path = server.bundle_source
        self.key = sha256(os.fsencode(self.path)).hexdigest()
        self.stopping = Event()
        self.thread = Thread(target=self.watch, name="client-zip-watch", daemon=True)
        self.observed = None
        self.stable_at = 0
        self.retry_at = 0
        try:
            self.initial_stamp = _stamp(self.path.stat())
        except OSError:
            self.initial_stamp = None

    def __enter__(self):
        self.thread.start()

    def __exit__(self, *error):
        self.stopping.set()
        self.thread.join()

    def check_running(self):
        if self.stopping.is_set():
            raise WatchStopped

    def watch(self):
        try:
            self.restore_published()
            while not self.stopping.is_set():
                self.poll()
                self.stopping.wait(POLL_SECONDS)
        except WatchStopped:
            return

    def restore_published(self):
        store = self.server.store
        try:
            if self.server.client_releases.active():
                return
            active = store.active_bundle()
            if active is None:
                return
            directory = self.server.bundle_directory
            path = managed_archive(directory, active["sha256"])
            source = Bundle(path, active["version"], published=active, check=self.check_running)
            try:
                store.backfill_bundle_targets(source.sha256, read_targets(path))
            except InvalidBundle:
                LOG.warning("Target metadata could not be read from the previously published client ZIP.")
            with tempfile.TemporaryDirectory(dir=directory, prefix=".restore-") as temporary:
                download, target = self.server.prepare_client_download(source, Path(temporary), check=self.check_running)
                with self.server.bundle_lock:
                    self.check_running()
                    if store.active_bundle() != active:
                        return
                    if target:
                        self.server.install_client_download(download, target)
                    self.server.managed_bundle = source
                    self.server.published_download = download
        except (InvalidBundle, OSError, sqlite3.Error, StoreError):
            LOG.warning("The previously published client ZIP could not be restored.", exc_info=True)

    def poll(self):
        try:
            if self.server.client_releases.active():
                return
            candidate = self.path.stat()
        except FileNotFoundError:
            self.observed = None
            return
        except OSError:
            LOG.debug("The client ZIP path is temporarily unavailable.", exc_info=True)
            return
        if not stat.S_ISREG(candidate.st_mode):
            return
        stamp = _stamp(candidate)
        now = time.monotonic()
        if self.observed != stamp:
            self.observed = stamp
            self.stable_at = now + STABLE_SECONDS
            self.retry_at = 0
            return
        if now < max(self.stable_at, self.retry_at):
            return
        try:
            self.import_candidate(candidate, stamp)
        except (InvalidBundle, ScenarioVersionConflict) as error:
            # A partial transfer is retried when its file metadata changes.
            self.retry_at = float("inf")
            LOG.warning("Waiting for a valid client ZIP at %s: %s", self.path, error)
        except (OSError, sqlite3.Error, StoreError):
            self.retry_at = now + RETRY_SECONDS
            LOG.warning("Could not publish the client ZIP at %s. The previous release remains available.", self.path,
                        exc_info=True)

    def import_candidate(self, candidate, stamp):
        store = self.server.store
        active = store.active_bundle()
        known = store.bundle_drop_state(self.key)
        active_digest = active["sha256"] if active else None
        repairing = known and active_digest == known["sha256"] and self.server.current_bundle() is None
        if known and known["stamp"] == stamp and not repairing:
            return
        if candidate.st_size > DISK_BUNDLE_LIMIT:
            raise InvalidBundle("The client ZIP exceeds the 64 GiB file limit.")
        _check_directory(self.path)
        expected = active_digest
        if active and not known and stamp == self.initial_stamp:
            published_at = store.bundle_published_at()
            if published_at is not None and max(candidate.st_mtime, candidate.st_ctime) <= published_at:
                expected = None
        directory = self.server.bundle_directory
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        if shutil.disk_usage(directory).free < candidate.st_size:
            raise OSError("There is insufficient space to stage the client ZIP.")
        with tempfile.TemporaryDirectory(dir=directory, prefix=".drop-") as temporary:
            archive = Path(temporary) / "release.zip"
            digest = self.copy_candidate(archive, candidate, stamp)
            if digest is None:
                return
            drop = (self.key, stamp, expected)
            if ((known and digest == known["sha256"] and not repairing)
                    or (active_digest is not None and expected is None)):
                store.activate_bundle(None, None, {"sha256": digest}, (), drop=drop)
                return
            name, version, scenarios = inspect_archive(archive, disk=True, check=self.check_running)
            targets = read_targets(archive)
            info = {"name": name, "version": version, "sha256": digest, "bytes": candidate.st_size}
            source = Bundle(archive, version, published=info, checksum=digest)
            download, target = self.server.prepare_client_download(source, Path(temporary), check=self.check_running)
            if _stamp(self.path.stat()) != stamp:
                return
            self.check_running()
            changed, _ = self.server.publish_bundle(source, download, target, scenarios, targets, drop=drop)
            if changed:
                LOG.info("Published client ZIP %s (%d bytes).", name, candidate.st_size)

    def copy_candidate(self, destination, candidate, expected):
        digest = sha256()
        with self.path.open("rb") as source, destination.open("xb") as output:
            before = os.fstat(source.fileno())
            # Windows reports different creation timestamps from stat and fstat.
            if not stat.S_ISREG(before.st_mode) or _identity(before) != _identity(candidate):
                return None
            remaining = before.st_size
            while remaining:
                self.check_running()
                chunk = source.read(min(remaining, 1024**2))
                if not chunk:
                    return None
                remaining -= len(chunk)
                digest.update(chunk)
                output.write(chunk)
            if _stamp(os.fstat(source.fileno())) != _stamp(before) or _stamp(self.path.stat()) != expected:
                return None
            output.flush()
            os.fsync(output.fileno())
        return digest.hexdigest()
