// GraphMemOS Control — Gem's eyes and hands in other apps.
//
// Reads the frontmost app's windows through the macOS Accessibility API and
// performs one small action, then exits. The backend decides *what* to do
// (control/ui_control.py validates targets, keys and apps); this helper only
// executes and reports. Packaged as GraphMemOSControl.app (see build.sh) so
// macOS asks for Accessibility permission for "GraphMemOS Control" by name.
//
//   graphmemos-control --cmd status|prompt                 --output r.json
//   graphmemos-control --cmd snapshot [--bundle id]        --output r.json
//   graphmemos-control --cmd press --path 0.3.1 --label L  --output r.json
//   graphmemos-control --cmd type --text "import numpy"    --output r.json
//   graphmemos-control --cmd keys --keys cmd+t             --output r.json
import AppKit
import ApplicationServices

let args = CommandLine.arguments
func arg(_ name: String) -> String? {
    if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
    return nil
}

func emit(_ obj: [String: Any], code: Int32 = 0) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"status\":\"error\"}".utf8)
    if let p = arg("--output") {
        // write-then-rename so the backend never reads a half-written file
        let tmp = p + ".part"
        FileManager.default.createFile(atPath: tmp, contents: data)
        try? FileManager.default.moveItem(atPath: tmp, toPath: p)
    } else {
        FileHandle.standardOutput.write(data)
    }
    exit(code)
}

// MARK: - AX helpers

func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}

func str(_ e: AXUIElement, _ name: String) -> String? {
    guard let s = attr(e, name) as? String else { return nil }
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
}

func children(_ e: AXUIElement) -> [AXUIElement] {
    (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func actions(_ e: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(e, &names) == .success else { return [] }
    return (names as? [String]) ?? []
}

func frame(_ e: AXUIElement) -> CGRect? {
    guard let p = attr(e, kAXPositionAttribute), let s = attr(e, kAXSizeAttribute) else { return nil }
    var point = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: point, size: size)
}

/// Visible text of a node's descendants (for buttons whose name lives in a child).
func childText(_ e: AXUIElement, depth: Int = 0) -> [String] {
    if depth > 3 { return [] }
    var out: [String] = []
    for c in children(e).prefix(12) {
        if let r = str(c, kAXRoleAttribute), r == "AXStaticText" || r == "AXHeading" {
            if let v = str(c, kAXValueAttribute) ?? str(c, kAXTitleAttribute) ?? str(c, kAXDescriptionAttribute) { out.append(v) }
        }
        out += childText(c, depth: depth + 1)
        if out.count >= 4 { break }
    }
    return out
}

func label(_ e: AXUIElement) -> String {
    for key in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute] {
        if let s = str(e, key) { return s }
    }
    if let t = attr(e, kAXTitleUIElementAttribute), CFGetTypeID(t) == AXUIElementGetTypeID() {
        if let s = str(t as! AXUIElement, kAXValueAttribute) { return s }
    }
    let texts = childText(e)
    if !texts.isEmpty { return texts.joined(separator: " ") }
    if let v = str(e, kAXValueAttribute), v.count < 120 { return v }
    return ""
}

let actionableRoles: Set<String> = [
    "AXButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
    "AXTab", "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXCell", "AXRow", "AXDisclosureTriangle",
]
let editableRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]

struct Found {
    let element: AXUIElement
    let path: String
    let role: String
    let label: String
    let frame: CGRect
}

func targetApp() -> NSRunningApplication? {
    if let b = arg("--bundle") {
        return NSRunningApplication.runningApplications(withBundleIdentifier: b).first
    }
    return NSWorkspace.shared.frontmostApplication
}

func appElement(_ app: NSRunningApplication) -> AXUIElement {
    let el = AXUIElementCreateApplication(app.processIdentifier)
    // Chrome and Electron apps (VS Code, Slack…) only build their
    // accessibility tree for web content once an assistive client asks.
    if attr(el, "AXManualAccessibility") as? Bool != true {
        if AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success {
            Thread.sleep(forTimeInterval: 0.6)
        }
    }
    return el
}

func windows(_ appEl: AXUIElement) -> [AXUIElement] {
    var ws = (attr(appEl, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    if let f = attr(appEl, kAXFocusedWindowAttribute), CFGetTypeID(f) == AXUIElementGetTypeID() {
        let focused = f as! AXUIElement
        ws.removeAll { CFEqual($0, focused) }
        ws.insert(focused, at: 0)
    }
    return ws
}

func collect(_ appEl: AXUIElement, limit: Int = 350) -> (items: [Found], truncated: Bool) {
    var items: [Found] = []
    var visited = 0
    let deadline = Date().addingTimeInterval(3)
    var truncated = false
    let screens = NSScreen.screens.map { $0.frame }.reduce(CGRect.null) { $0.union($1) }

    func walk(_ e: AXUIElement, _ path: String, _ depth: Int) {
        if truncated { return }
        if items.count >= limit || visited > 8000 || Date() > deadline { truncated = true; return }
        visited += 1
        let role = str(e, kAXRoleAttribute) ?? ""
        if actionableRoles.contains(role) || actions(e).contains(kAXPressAction as String) {
            if let f = frame(e), f.width > 1, f.height > 1, screens.isNull || screens.intersects(f) {
                let l = label(e)
                if !l.isEmpty || editableRoles.contains(role) {
                    items.append(Found(element: e, path: path, role: role, label: String(l.prefix(120)), frame: f))
                }
            }
        }
        if depth > 45 { return }
        for (i, c) in children(e).enumerated() { walk(c, "\(path).\(i)", depth + 1) }
    }
    for (i, w) in windows(appEl).prefix(4).enumerated() { walk(w, "\(i)", 0) }
    return (items, truncated)
}

func resolve(_ appEl: AXUIElement, path: String) -> AXUIElement? {
    let idx = path.split(separator: ".").compactMap { Int($0) }
    guard let first = idx.first else { return nil }
    let ws = windows(appEl)
    guard first < ws.count else { return nil }
    var e = ws[first]
    for i in idx.dropFirst() {
        let cs = children(e)
        guard i < cs.count else { return nil }
        e = cs[i]
    }
    return e
}

// MARK: - input synthesis

func click(at p: CGPoint) {
    let src = CGEventSource(stateID: .hidSystemState)
    for t in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: src, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}

func typeText(_ text: String) {
    let src = CGEventSource(stateID: .hidSystemState)
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let chunk = Array(units[i..<min(i + 16, units.count)])
        for down in [true, false] {
            let ev = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: down)
            ev?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            ev?.post(tap: .cghidEventTap)
        }
        usleep(12_000)
        i += 16
    }
}

let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13,
    "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
    "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36,
    "l": 37, "j": 38, "k": 40, ";": 41, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49,
    "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126, "pageup": 116, "pagedown": 121,
    "home": 115, "end": 119,
]

func pressKeys(_ combo: String) -> Bool {
    var flags: CGEventFlags = []
    var key: CGKeyCode?
    for part in combo.lowercased().split(separator: "+").map(String.init) {
        switch part {
        case "cmd", "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt", "option": flags.insert(.maskAlternate)
        case "ctrl", "control": flags.insert(.maskControl)
        default: key = keyCodes[part]
        }
    }
    guard let k = key else { return false }
    let src = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        let ev = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: down)
        ev?.flags = flags
        ev?.post(tap: .cghidEventTap)
        usleep(20_000)
    }
    return true
}

// MARK: - main

let cmd = arg("--cmd") ?? "status"
if cmd == "status" { emit(["status": "ok", "trusted": AXIsProcessTrusted()]) }
if cmd == "prompt" {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    emit(["status": "ok", "trusted": AXIsProcessTrustedWithOptions(opts)])
}
guard AXIsProcessTrusted() else {
    emit(["status": "not_trusted",
          "error": "Allow “GraphMemOS Control” in System Settings → Privacy & Security → Accessibility."], code: 2)
}
guard let app = targetApp() else { emit(["status": "error", "error": "No frontmost app."], code: 1) }
let appInfo: [String: Any] = ["app": app.localizedName ?? "", "bundle_id": app.bundleIdentifier ?? "",
                              "pid": Int(app.processIdentifier)]

switch cmd {
case "snapshot":
    let appEl = appElement(app)
    let (items, truncated) = collect(appEl)
    let windowTitle = windows(appEl).first.flatMap { str($0, kAXTitleAttribute) } ?? ""
    emit(appInfo.merging([
        "status": "ok", "window": windowTitle, "truncated": truncated,
        "elements": items.map { ["path": $0.path, "role": $0.role, "label": $0.label,
                                 "x": Int($0.frame.midX), "y": Int($0.frame.midY),
                                 "w": Int($0.frame.width), "h": Int($0.frame.height)] },
    ]) { a, _ in a })

case "press":
    guard let path = arg("--path") else { emit(["status": "error", "error": "missing --path"], code: 1) }
    let expected = arg("--label") ?? ""
    let appEl = appElement(app)
    var target: AXUIElement? = resolve(appEl, path: path)
    // the tree can shift between snapshot and press: re-find by label if needed
    if let t = target, !expected.isEmpty, label(t) != expected { target = nil }
    if target == nil, !expected.isEmpty {
        target = collect(appEl).items.first { $0.label == expected }?.element
    }
    guard let el = target else {
        emit(appInfo.merging(["status": "not_found", "error": "That element is no longer on screen."]) { a, _ in a }, code: 1)
    }
    let role = str(el, kAXRoleAttribute) ?? ""
    var how = "press"
    if editableRoles.contains(role) {
        AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        if let f = frame(el) { click(at: CGPoint(x: f.midX, y: f.midY)) }
        how = "focus"
    } else if !actions(el).contains(kAXPressAction as String)
                || AXUIElementPerformAction(el, kAXPressAction as CFString) != .success {
        guard let f = frame(el) else {
            emit(appInfo.merging(["status": "error", "error": "Couldn't press or locate that element."]) { a, _ in a }, code: 1)
        }
        click(at: CGPoint(x: f.midX, y: f.midY))
        how = "click"
    }
    emit(appInfo.merging(["status": "ok", "how": how, "label": label(el), "role": role]) { a, _ in a })

case "type":
    guard let text = arg("--text"), !text.isEmpty else { emit(["status": "error", "error": "missing --text"], code: 1) }
    typeText(text)
    emit(appInfo.merging(["status": "ok"]) { a, _ in a })

case "keys":
    guard let combo = arg("--keys"), pressKeys(combo) else { emit(["status": "error", "error": "unknown keys"], code: 1) }
    emit(appInfo.merging(["status": "ok"]) { a, _ in a })

default:
    emit(["status": "error", "error": "unknown --cmd \(cmd)"], code: 1)
}
