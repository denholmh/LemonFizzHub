#!/bin/sh
# Writes the web app's runtime files from environment variables at container start.
# Values are validated against strict patterns because they are embedded in JS and JSON.
set -eu

out=/usr/share/nginx/runtime
mkdir -p "$out/.well-known"

fail() { echo "lemonfizz-web: $*" >&2; exit 1; }

API_URL="${API_URL:-}"
[ -n "$API_URL" ] || fail "API_URL is required (e.g. https://api.hub.example.com)"
echo "$API_URL" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$' \
  || fail "API_URL must be a plain http(s) URL, got: $API_URL"
API_URL="${API_URL%/}"
printf 'window.__LF_CONFIG__ = { apiUrl: "%s" };\n' "$API_URL" > "$out/config.js"

# Scripts only from this origin; network calls only to this origin and the API (fetch + Socket.IO).
api_origin=$(echo "$API_URL" | sed -E 's#^(https?://[^/]+).*#\1#')
ws_origin=$(echo "$api_origin" | sed -E 's#^http#ws#')
csp="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' $api_origin $ws_origin; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
printf 'add_header Content-Security-Policy "%s" always;\n' "$csp" > "$out/csp.conf"

rm -f "$out/.well-known/apple-app-site-association" "$out/.well-known/assetlinks.json"

APPLE_APP_ID="${APPLE_APP_ID:-}"
if [ -n "$APPLE_APP_ID" ]; then
  echo "$APPLE_APP_ID" | grep -Eq '^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$' \
    || fail "APPLE_APP_ID must look like TEAMID1234.au.com.lemonfizz.hub"
  cat > "$out/.well-known/apple-app-site-association" <<JSON
{
  "applinks": {
    "details": [
      { "appIDs": ["$APPLE_APP_ID"], "components": [{ "/": "/auth/verify*", "comment": "Magic sign-in links" }] }
    ]
  }
}
JSON
fi

ANDROID_PACKAGE="${ANDROID_PACKAGE:-}"
ANDROID_CERT_SHA256="${ANDROID_CERT_SHA256:-}"
if [ -n "$ANDROID_PACKAGE" ] && [ -n "$ANDROID_CERT_SHA256" ]; then
  echo "$ANDROID_PACKAGE" | grep -Eq '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$' \
    || fail "ANDROID_PACKAGE must look like au.com.lemonfizz.hub"
  fingerprints=""
  for fp in $(echo "$ANDROID_CERT_SHA256" | tr ',' ' '); do
    echo "$fp" | grep -Eq '^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$' \
      || fail "ANDROID_CERT_SHA256 entries must be colon-separated SHA-256 fingerprints"
    fingerprints="${fingerprints:+$fingerprints, }\"$fp\""
  done
  cat > "$out/.well-known/assetlinks.json" <<JSON
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": { "namespace": "android_app", "package_name": "$ANDROID_PACKAGE", "sha256_cert_fingerprints": [$fingerprints] }
  }
]
JSON
fi

echo "lemonfizz-web: runtime config written (API_URL=$API_URL)"
