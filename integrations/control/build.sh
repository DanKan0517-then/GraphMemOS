#!/bin/sh
# Builds GraphMemOSControl.app — the helper Gem uses to see and operate the
# frontmost app (click buttons/links by name, type, press keys) through the
# macOS Accessibility API. Needs Xcode Command Line Tools. Rebuilding changes
# the ad-hoc signature, so macOS may ask for Accessibility permission again.
set -eu
cd "$(dirname "$0")"
APP="GraphMemOSControl.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp Info.plist "$APP/Contents/Info.plist"
swiftc -O -swift-version 5 control.swift -o "$APP/Contents/MacOS/graphmemos-control"
codesign --force --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP"
