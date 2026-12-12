"""Open the standalone Parcel Sorter on a local HTTP server."""

from argparse import ArgumentParser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import Popen
from webbrowser import open_new_tab


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="Local HTTP port")
    parser.add_argument("--browser", type=Path, help="Use this browser executable")
    args = parser.parse_args()

    handler = partial(SimpleHTTPRequestHandler, directory=Path(__file__).resolve().parents[1])
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        url = f"http://127.0.0.1:{server.server_port}/web/index.html"
        print(f"Parcel Sorter is at {url}. Press Ctrl+C to stop.", flush=True)
        if args.browser:
            Popen([str(args.browser.resolve(strict=True)), url])
        else:
            open_new_tab(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
