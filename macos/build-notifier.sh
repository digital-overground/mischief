#!/usr/bin/env bash
set -euo pipefail
app="${1:?Pass an absolute path for Mischief Notifier.app}"
icon="${2:?Pass the absolute path to Mischief.icns from a built Mischief.app}"
cd "$(dirname "$0")"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp NotifierInfo.plist "$app/Contents/Info.plist"
cp "$icon" "$app/Contents/Resources/Mischief.icns"
xcrun swiftc -swift-version 5 -target arm64-apple-macosx13.0 -framework AppKit -framework UserNotifications client/notifier.swift -o "$app/Contents/MacOS/Notifier"
codesign --force --sign "${SIGN_IDENTITY:-Apple Development}" --options runtime "$app"
codesign --verify --strict "$app"
