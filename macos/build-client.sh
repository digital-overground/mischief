#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
resources="${1:-$PWD/dist/client-dev}"
mkdir -p "$resources/fonts"
./node_modules/.bin/esbuild client/page.tsx --bundle --minify --format=iife --outfile="$resources/page.js"
cp client/index.html client/app.css "$resources/"
cp ../shared/webview/webview.css "$resources/webview.css"
cp ../shared/theme/tokens.css "$resources/theme.css"
cp -R ../shared/theme/fonts/. "$resources/fonts/"
