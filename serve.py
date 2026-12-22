"""Serve Control Room locally or build an allowlisted static site."""

import argparse
import hashlib
import io
import json
import os
import re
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
AUTH_ROUTES = {
    "/forgot-password/": "auth-pages.mjs",
    "/reset-password/": "auth-pages.mjs",
    "/accept-invite/": "auth-pages.mjs",
    "/verify-email/": "verify-email.mjs",
}
PUBLIC_FILES = {
    "/index.html",
    *(f"{route}index.html" for route in AUTH_ROUTES),
    "/styles.css",
    "/assets/black-brick-wall.jpg",
    "/assets/jersey-15.woff2",
    "/assets/jersey-15-OFL.txt",
    "/assets/tvtt-circle-logo.png",
    "/app.mjs",
    "/start-app.js",
    "/auth-pages.mjs",
    "/auth-flow.mjs",
    "/verify-email.mjs",
    "/my-account.mjs",
    "/core.mjs",
    "/domain.mjs",
    "/records.mjs",
    "/campaign.mjs",
    "/music-package.mjs",
    "/music-template/app.js",
    "/music-template/build.mjs",
    "/music-template/music.js",
    "/music-template/refresh.txt",
    "/music-template/shell.txt",
    "/music-template/site-settings.js",
    "/music-template/style.css",
    "/oathbound.mjs",
    "/release-preview.mjs",
    "/ob-preview.css",
    "/media-preview.mjs",
    "/venue-imagery.mjs",
    "/artist-directory.mjs",
    "/profile-template.mjs",
    "/scene-navigation.mjs",
    "/venue-profile-template.mjs",
    "/record-fields.mjs",
    "/record-export.mjs",
    "/research.mjs",
    "/research-data.mjs",
    "/research-apply.mjs",
    "/genre-review.mjs",
    "/research-workbench.mjs",
    "/event-draft.mjs",
    "/event-editor.mjs",
    "/image-upload.mjs",
    "/artist-sort-v1.mjs",
    "/table-sort.mjs",
    "/client-workspace.mjs",
    "/directory-profiles.mjs",
    "/vendor/LICENSE",
    "/vendor/supabase.js",
}
LOCAL_FILES = PUBLIC_FILES | {
    "/supabase/proposals/001_detach_relationship.sql",
    "/supabase/proposals/004_unified_event_editor.sql",
}
CONFIG_PATH = "/config.json"


def browser_config(values):
    project_url = values.get("projectUrl")
    key = values.get("publishableKey")
    asset_origins = values.get("assetBaseUrls", {})
    if not isinstance(project_url, str) or not re.fullmatch(r"https://[a-z0-9]+\.supabase\.co/?", project_url):
        raise ValueError("Set a valid HTTPS Supabase project URL.")
    if not isinstance(key, str) or not re.fullmatch(r"sb_publishable_[A-Za-z0-9_-]+", key):
        raise ValueError("Use a Supabase browser publishable key.")
    if not isinstance(asset_origins, dict) or any(
        not re.fullmatch(r"[a-zA-Z0-9_-]+", name)
        or not isinstance(origin, str)
        or not re.fullmatch(r"https://[a-zA-Z0-9.-]+/?", origin)
        for name, origin in asset_origins.items()
    ):
        raise ValueError("Asset base URLs must map client slugs to HTTPS origins.")
    config = {"projectUrl": project_url, "publishableKey": key, "assetBaseUrls": asset_origins}
    image_upload = values.get("imageUpload")
    if isinstance(image_upload, dict):
        settings = config["imageUpload"] = {}
        max_dimension = image_upload.get("maxDimension")
        webp_quality = image_upload.get("webpQuality")
        if type(max_dimension) is int and max_dimension > 0:
            settings["maxDimension"] = max_dimension
        if type(webp_quality) in (int, float) and 0 < webp_quality <= 1:
            settings["webpQuality"] = webp_quality
    return config


def static_config():
    try:
        origins = json.loads(os.environ.get("TVTT_PUBLIC_ASSET_BASE_URLS", "{}"))
    except ValueError:
        raise ValueError("TVTT_PUBLIC_ASSET_BASE_URLS must be a JSON object.") from None
    return browser_config({
        "projectUrl": os.environ.get("TVTT_SUPABASE_URL"),
        "publishableKey": os.environ.get("TVTT_SUPABASE_PUBLISHABLE_KEY"),
        "assetBaseUrls": origins,
    })


def build_static():
    output = ROOT / "dist"
    config = static_config()
    if output.exists() or output.is_symlink():
        raise ValueError("Move or remove the previous dist directory before building.")
    ensure_sdk()
    output.mkdir()
    for route in sorted(PUBLIC_FILES):
        path = route.lstrip("/")
        destination = output / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes((ROOT / path).read_bytes())
    # Fingerprint imports before their entry point so Pages serves matching modules.
    versioned = {}

    def version_asset(filename):
        if filename in versioned:
            return versioned[filename]
        asset = output / filename
        contents = asset.read_bytes()
        if asset.suffix == ".mjs":
            def version_import(match):
                name = version_asset(match[3].decode("ascii")).encode("ascii")
                return match[1] + match[2] + b"./" + name + match[2]

            contents = re.sub(rb"""(from\s+)(['"])\./([a-z0-9-]+\.mjs)\2""", version_import, contents)
        version = hashlib.sha256(contents).hexdigest()[:12]
        versioned_name = f"{asset.stem}.{version}{asset.suffix}"
        (output / versioned_name).write_bytes(contents)
        versioned[filename] = versioned_name
        return versioned_name

    for route in ("/", *AUTH_ROUTES):
        index_path = output / (route.lstrip("/") + "index.html")
        index = index_path.read_text(encoding="utf-8")
        prefix, entries = ("./", ("app.mjs", "start-app.js")) if route == "/" else ("../", (AUTH_ROUTES[route],))
        for filename in ("styles.css", *entries):
            versioned_name = version_asset(filename)
            index = index.replace(f'"{prefix}{filename}"', f'"{prefix}{versioned_name}"')
        index_path.write_text(index, encoding="utf-8")
    (output / CONFIG_PATH.lstrip("/")).write_text(json.dumps(config) + "\n", encoding="utf-8")
    print("Built the static site in dist/.")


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
        if path == "/" or path in AUTH_ROUTES:
            path += "index.html"
        if path == CONFIG_PATH:
            try:
                values = json.loads((ROOT / "config.local.json").read_text(encoding="utf-8-sig"))
                if not isinstance(values, dict):
                    raise ValueError("Expected a JSON object.")
                payload = json.dumps({**browser_config(values), "localSetup": True}).encode("utf-8")
            except (OSError, ValueError):
                self.send_error(404, "Local browser configuration unavailable")
                return None
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            return io.BytesIO(payload)
        if path not in LOCAL_FILES:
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
    parser.add_argument("--build-static", action="store_true", help="Build dist/ for an HTTPS static host")
    options = parser.parse_args()
    try:
        if options.build_static:
            build_static()
            return
        ensure_sdk()
        handler = partial(AppHandler, directory=ROOT)
        with ThreadingHTTPServer(("127.0.0.1", options.port), handler) as server:
            print(f"TVTT Control Room is at http://127.0.0.1:{server.server_port}/", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        return
    except (OSError, KeyError, tarfile.TarError, ValueError) as error:
        raise SystemExit(f"Control Room: {error}") from None


if __name__ == "__main__":
    main()
