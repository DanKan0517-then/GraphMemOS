#!/bin/zsh
# Reverses install_autostart.sh: stops the background service (and the
# watchers it runs), removes the LaunchAgent and the launcher app.
# Your captured data in data/ is not touched.
set -u
LABEL="com.graphmemos.agent"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null && echo "• stopped $LABEL"
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist" && echo "• removed LaunchAgent"
launchctl bootout "gui/$(id -u)/com.graphmemos.voice" 2>/dev/null && echo "• stopped GraphMemOS Voice"
rm -f "$HOME/Library/LaunchAgents/com.graphmemos.voice.plist"
rm -rf "$HOME/Applications/GraphMemOS.app" && echo "• removed ~/Applications/GraphMemOS.app"
echo "VS Code extension left installed — remove it with: code --uninstall-extension graphmemos.graphmemos-connector"
