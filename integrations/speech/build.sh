#!/bin/sh
# Builds GraphMemOSSpeech.app — the local, on-device speech recognizer the
# backend uses for browsers without the Web Speech API (e.g. Brave).
# Requires Xcode Command Line Tools (swiftc). Re-run after macOS updates
# if transcription starts failing.
set -eu
cd "$(dirname "$0")"
APP="GraphMemOSSpeech.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp Info.plist "$APP/Contents/Info.plist"
swiftc -O transcribe.swift -o "$APP/Contents/MacOS/graphmemos-speech"
codesign --force --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP"
