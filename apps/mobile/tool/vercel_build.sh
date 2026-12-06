#!/usr/bin/env bash
# Builds the student web on Vercel (demo hosting, docs/demo-hosting.md). vercel.json runs
#   bash tool/vercel_build.sh install   (Install Command)
#   bash tool/vercel_build.sh build     (Build Command)
# from apps/mobile. The app calls /api on its own origin; vercel.json forwards that to the API on
# Render, so the session cookie is first-party. Optional project environment variables:
#   SENTRY_DSN_PUBLIC   error reporting (the CSP in vercel.json must then allow its origin)
#   COUPON_REDEMPTION   "false" hides activation-code redemption (default true for the demo)
set -euo pipefail

FLUTTER_VERSION=3.47.5
# Kept under node_modules/.cache, which Vercel's build cache restores between deploys when it can.
FLUTTER_ROOT_DIR="${FLUTTER_ROOT_DIR:-$PWD/node_modules/.cache/flutter-$FLUTTER_VERSION}"
export PATH="$FLUTTER_ROOT_DIR/bin:$PATH"
export CI=true FLUTTER_SUPPRESS_ANALYTICS=true PUB_CACHE="$PWD/node_modules/.cache/pub"

install() {
  # Flutter downloads its Dart SDK with curl and unzip; the Vercel image has dnf for anything missing.
  for tool in git curl unzip; do
    command -v "$tool" >/dev/null || dnf install -y "$tool"
  done
  git config --global --add safe.directory "$FLUTTER_ROOT_DIR"
  # Vercel's build cache can hand back a partial SDK (e.g. without .git, which the flutter tool
  # needs): use it only when it runs, otherwise clone it again.
  if ! { [ -d "$FLUTTER_ROOT_DIR/.git" ] && "$FLUTTER_ROOT_DIR/bin/flutter" --version >/dev/null 2>&1; }; then
    echo "Fetching Flutter $FLUTTER_VERSION"
    for attempt in 1 2 3; do
      rm -rf "$FLUTTER_ROOT_DIR"
      git clone --quiet --depth 1 --branch "$FLUTTER_VERSION" https://github.com/flutter/flutter.git \
        "$FLUTTER_ROOT_DIR" && break
      [ "$attempt" = 3 ] && exit 1
      sleep $((attempt * 5))
    done
  fi
  flutter config --disable-analytics --no-cli-animations >/dev/null
  flutter --version
  flutter precache --web --no-android --no-ios --no-linux --no-macos --no-windows --no-fuchsia
  # A damaged pub cache from the build cache: start it afresh once.
  flutter pub get || { rm -rf "$PUB_CACHE" && flutter pub get; }
}

build() {
  # Empty API_BASE_URL: the web app calls the API on its own origin (lib/core/api/api_base_url.dart).
  flutter build web --release --no-web-resources-cdn \
    --dart-define=API_BASE_URL= \
    --dart-define=COUPON_REDEMPTION="${COUPON_REDEMPTION:-true}" \
    --dart-define=SENTRY_DSN_PUBLIC="${SENTRY_DSN_PUBLIC:-}"
  node tool/web_sw_version.mjs build/web
  node tool/web_size.mjs build/web --budget-kb 4096
}

case "${1:-}" in
  install) install ;;
  build) build ;;
  *)
    echo "usage: $0 install|build" >&2
    exit 64
    ;;
esac
