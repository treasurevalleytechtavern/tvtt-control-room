"""Serve Control Room's application files on loopback."""

import argparse
import hashlib
import io
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tarfile
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parent
SDK_PATH = ROOT / "vendor" / "supabase.js"
SDK_VERSION = "2.120.0"
SDK_SHA256 = "41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474"
SDK_ARCHIVE = (
    "https://registry.npmjs.org/@supabase/supabase-js/-/"
    f"supabase-js-{SDK_VERSION}.tgz"
)
APP_FILES = {
    "/index.html",
    "/styles.css",
    "/app.mjs",
    "/core.mjs",
    "/domain.mjs",
    "/config.local.json",
    "/vendor/supabase.js",
}


def verified_sdk(contents):
    return hashlib.sha256(contents).hexdigest() == SDK_SHA256


def ensure_sdk():
    if SDK_PATH.exists():
        if not verified_sdk(SDK_PATH.read_bytes()):
            raise ValueError("The cached browser SDK failed verification. Remove vendor/supabase.js and restart.")
        return

    print(f"Downloading Supabase browser SDK {SDK_VERSION} from npm…", flush=True)
    with urlopen(SDK_ARCHIVE, timeout=20) as response:
        package = io.BytesIO(response.read())
    with tarfile.open(fileobj=package, mode="r:gz") as archive:
        with archive.extractfile("package/dist/umd/supabase.js") as bundle:
            contents = bundle.read()
    if not verified_sdk(contents):
        raise ValueError("The downloaded browser SDK failed verification.")

    with NamedTemporaryFile(dir=SDK_PATH.parent, delete=False) as temporary:
        temporary.write(contents)
    temp_path = Path(temporary.name)
    try:
        temp_path.replace(SDK_PATH)
    finally:
        temp_path.unlink(missing_ok=True)


class AppHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript"}

    def send_head(self):
        path = urlsplit(self.path).path
        if path == "/":
            path = "/index.html"
        if path not in APP_FILES:
            self.send_error(404)
            return None
        self.path = path
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=46119)
    options = parser.parse_args()
    try:
        ensure_sdk()
        handler = partial(AppHandler, directory=ROOT)
        with ThreadingHTTPServer(("127.0.0.1", options.port), handler) as server:
            print(f"TVTT Control Room is at http://127.0.0.1:{server.server_port}/", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        return
    except (OSError, KeyError, tarfile.TarError, ValueError) as error:
        raise SystemExit(f"Could not start Control Room: {error}") from error


if __name__ == "__main__":
    main()
