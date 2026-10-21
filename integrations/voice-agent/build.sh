#!/bin/sh
# Builds GraphMemOSVoice.app (menu-bar "Hi Gem" agent). Needs Xcode Command
# Line Tools. Rebuilding changes the ad-hoc signature, so macOS may ask for
# microphone / speech permission again afterwards.
set -eu
cd "$(dirname "$0")"
APP="GraphMemOSVoice.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp Info.plist "$APP/Contents/Info.plist"
swiftc -O -swift-version 5 voice_agent.swift -o "$APP/Contents/MacOS/graphmemos-voice"
codesign --force --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP"
