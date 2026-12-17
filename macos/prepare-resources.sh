#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
resources="$1"
identity="$2"
version=v22.16.0
archive="node-$version-darwin-arm64.tar.gz"
mkdir -p .cache "$resources"
if [[ ! -f ".cache/$archive" ]]; then
  curl --fail --location --silent --show-error "https://nodejs.org/dist/$version/$archive" -o ".cache/$archive"
fi
curl --fail --location --silent --show-error "https://nodejs.org/dist/$version/SHASUMS256.txt" -o .cache/SHASUMS256.txt
expected="$(awk -v name="$archive" '$2 == name {print $1}' .cache/SHASUMS256.txt)"
[[ -n "$expected" ]] && echo "$expected  .cache/$archive" | shasum -a 256 -c -
[[ "$(uname -m)" == arm64 ]] || { echo 'arm64 Mac required' >&2; exit 1; }
tar -xOf ".cache/$archive" "node-$version-darwin-arm64/bin/node" > "$resources/node"
npm_stage="$(mktemp -d)"
trap 'rm -rf "$npm_stage"' EXIT
tar -xzf ".cache/$archive" -C "$npm_stage" "node-$version-darwin-arm64/lib/node_modules/npm"
rm -rf "$resources/npm"
mv "$npm_stage/node-$version-darwin-arm64/lib/node_modules/npm" "$resources/npm"
rm -rf "$resources/bin"
mkdir "$resources/bin"
for command in npm npx; do
  cli="$command-cli.js"
  cat > "$resources/bin/$command" <<EOF
#!/bin/sh
root="\$(CDPATH= cd -- "\$(dirname -- "\$0")/.." && pwd)"
exec "\$root/node" "\$root/npm/bin/$cli" "\$@"
EOF
  chmod +x "$resources/bin/$command"
done
chmod +x "$resources/node"
codesign --force --sign "$identity" --options runtime --entitlements node.entitlements "$resources/node"
PATH="$resources:$PATH" bash build-client.sh "$resources"
PATH="$resources:$PATH" ./node_modules/.bin/esbuild host/host.ts --bundle --platform=node --format=esm --outfile="$resources/Host.mjs"
{
  echo "$expected"
  # The archive checksum identifies Node and npm; signing adds a new timestamp.
  shasum -a 256 "$resources/Host.mjs" node.entitlements "$resources/bin/npm" "$resources/bin/npx" | awk '{print $1}'
} > "$resources/Host.revision"
PATH="$resources:$PATH" ./node_modules/.bin/esbuild client/host-bridge.ts --bundle --platform=node --format=esm --outfile="$resources/HostBridge.mjs"
xcrun swift client/icon.swift ../vscode-extension/media/icon.png "$resources/Mischief.png"
sips -s format icns "$resources/Mischief.png" --out "$resources/Mischief.icns" >/dev/null
rm "$resources/Mischief.png"
SIGN_IDENTITY="$identity" bash build-notifier.sh "$resources/Mischief Notifier.app" "$resources/Mischief.icns"
