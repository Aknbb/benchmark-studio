"""Start the packaged, loopback-only Benchmark Studio dashboard."""

import argparse
from contextlib import nullcontext
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

from server.__main__ import password_from_terminal, serve
from server.result import InvalidResult
from server.store import InvalidNewPassword, Store, StoreError

APP = Path(__file__).resolve().parent
DATA = APP.parent / "data"


def prepare_admin(store):
    status = store.initial_admin_status()
    if status == "username_in_use":
        raise StoreError("The admin username is taken. Use the server CLI to create an administrator.")
    if status == "ready":
        return
    print("Create a password for the local admin account (12-128 characters).")
    print("Typing is hidden. Confirm the same password a second time.")
    while True:
        try:
            password = password_from_terminal()
            if store.set_initial_admin_password(password):
                print("Account created. Sign in as admin with your new password.")
            return
        except InvalidNewPassword as error:
            print(error)


def open_browser(address):
    try:
        os.startfile(address)
    except OSError:
        print("Could not open a browser. Copy the address above into your browser.")


def run(demo, browser):
    port = 8766 if demo else 8765
    options = argparse.Namespace(
        listen="127.0.0.1", port=port, base_path="/demo" if demo else "",
        tls_cert=None, tls_key=None, public_origin=None, public_hardware=True, bundle=None,
    )
    directory = TemporaryDirectory(prefix="studio-demo-") if demo else nullcontext(DATA)
    with directory as folder:
        store = Store(Path(folder) / "dashboard.sqlite3")
        if demo:
            print("DEMO | Simulated measurements only. This session is temporary.")
            for pc in ("A", "B"):
                with (APP / "samples" / f"demo-{pc}.benchmark-suite.zip").open("rb") as stream:
                    store.ingest(stream, "local-cli", publish=True, publish_image=True)
            print("Explore Summary and Measurements without signing in.")
        else:
            prepare_admin(store)
            print(f"Local database: {store.path}")
        print("Keep this window open. Press Ctrl+C here to stop the dashboard.")
        try:
            serve(options, store, on_ready=open_browser if browser else None)
        except OSError as error:
            if getattr(error, "winerror", None) == 10048:
                raise StoreError(f"Port {port} is busy. Check for another dashboard window.") from error
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo", action="store_true", help="Explore temporary sample data")
    parser.add_argument("--no-browser", action="store_true", help="Print the URL without opening a browser")
    args = parser.parse_args()
    try:
        run(args.demo, not args.no_browser)
    except KeyboardInterrupt:
        return 0
    except (OSError, sqlite3.Error, StoreError, InvalidResult, ValueError) as error:
        print(f"Dashboard could not start: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
