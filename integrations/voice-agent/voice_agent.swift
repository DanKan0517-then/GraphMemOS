// GraphMemOS Voice — system-wide "Hi Gem" wake word.
//
// A menu-bar agent (no Dock icon) that listens for "Hi Gem" / "Hey Gem"
// wherever you are, captures the command that follows, sends only that
// command to the local GraphMemOS API (/assistant/message, source=voice —
// the same pipeline as the dashboard), speaks the reply, and shows a small
// floating panel with what it heard and answered.
//
// Privacy:
//   - recognition is on-device only (requiresOnDeviceRecognition); if this
//     Mac can't do on-device recognition the agent refuses to listen
//   - audio is never written anywhere; transcripts that don't contain the
//     wake word are discarded and never leave the process
//   - only the words after "Hi Gem" are sent, and only to 127.0.0.1
//   - pausing (menu bar, or Settings in the dashboard) stops the audio
//     engine, releasing the microphone completely
//
// Usage: built by build.sh into GraphMemOSVoice.app and run by a
// LaunchAgent. `graphmemos-voice --selftest` checks wake-word parsing;
// `--simulate "hi gem open vs code" [--silent]` runs the pipeline without
// the microphone.
import AppKit
import AVFoundation
import Speech

let apiBase: String = {
    if let v = ProcessInfo.processInfo.environment["GRAPHMEMOS_API_URL"], !v.isEmpty {
        return v.hasSuffix("/") ? String(v.dropLast()) : v
    }
    return "http://127.0.0.1:8765"
}()

/// Timestamped line in data/logs/voice-agent.log (stderr is unbuffered).
/// Only wake events, commands and errors — never ambient transcripts.
func log(_ message: String) {
    let stamp = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withInternetDateTime])
    FileHandle.standardError.write("\(stamp) \(message)\n".data(using: .utf8)!)
}

/// Parses Python's datetime.isoformat() (local time, no zone; the fraction
/// is omitted when it is zero).
func parseLocalISO(_ text: String) -> Date? {
    for fractional in [true, false] {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withFullDate, .withTime, .withDashSeparatorInDate, .withColonSeparatorInTime]
        if fractional { f.formatOptions.insert(.withFractionalSeconds) }
        f.timeZone = .current
        if let d = f.date(from: text) { return d }
    }
    return nil
}

// MARK: - Wake word

enum WakeDetector {
    // Speech recognizers often hear "Gem" as Jem/Jim/Gym/Jen, sometimes
    // glued to the greeting ("Higem") — accept the common renderings, but
    // only right after a greeting, so "this gem" or "hi team" never triggers.
    static let regex = try! NSRegularExpression(
        pattern: #"\b(hi|hey|hai|high|hello|ok|okay)[\s,.!-]*(gem|gemm|jem|jemm|jim|gym|jam|gen|jen|jenn)\b"#,
        options: [.caseInsensitive])

    /// Text spoken after the last wake phrase, or nil if no wake phrase.
    static func command(in text: String) -> String? {
        let ns = text as NSString
        guard let m = regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).last else { return nil }
        let rest = ns.substring(from: m.range.location + m.range.length)
        return rest.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
    }
}

func selftest() -> Int32 {
    let cases: [(String, String?)] = [
        ("Hi Gem open VS Code", "open VS Code"),
        ("hey gem, what was I working on yesterday?", "what was I working on yesterday"),
        ("Hi Jim", ""),
        ("high gem restore my workspace", "restore my workspace"),
        ("Hey Jem. Open Chrome.", "Open Chrome"),
        ("okay gem switch to the browser", "switch to the browser"),
        ("Higem open Chrome and search numpy", "open Chrome and search numpy"),
        ("Hi gym, open VS Code and type import numpy", "open VS Code and type import numpy"),
        ("I found a gem in the code", nil),
        ("hi team let's start", nil),
        ("hello world", nil),
        ("they hit them hard", nil),
        ("ok general", nil),
    ]
    var failed = 0
    for (input, expected) in cases {
        let got = WakeDetector.command(in: input)
        let ok = got == expected
        if !ok { failed += 1 }
        print("\(ok ? "ok  " : "FAIL") \(input.debugDescription) -> \(String(describing: got))")
    }
    let incomplete: [(String, Bool)] = [
        ("open VS Code and", true), ("open chrome and search for", true), ("create a folder called", true),
        ("open VS Code and type import numpy", false), ("create a folder", false), ("open Chrome", false),
    ]
    for (input, expected) in incomplete {
        let ok = Agent.looksIncomplete(input) == expected
        if !ok { failed += 1 }
        print("\(ok ? "ok  " : "FAIL") incomplete(\(input.debugDescription)) == \(expected)")
    }
    print(failed == 0 ? "all passed" : "\(failed) failed")
    return failed == 0 ? 0 : 1
}

// MARK: - API

struct APIResult {
    let json: [String: Any]?
    let status: Int
    let error: URLError?

    /// The request never reached the server (e.g. it's restarting), so it
    /// is safe to retry — nothing can have been executed twice.
    var unreachable: Bool {
        guard let code = error?.code else { return false }
        return [.cannotConnectToHost, .cannotFindHost, .notConnectedToInternet].contains(code)
    }
}

enum API {
    static func post(_ path: String, _ body: [String: Any], timeout: TimeInterval = 60,
                     done: @escaping (APIResult) -> Void) {
        guard let url = URL(string: apiBase + path) else {
            return done(APIResult(json: nil, status: 0, error: URLError(.badURL)))
        }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let obj = (200..<300).contains(status)
                ? data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } : nil
            DispatchQueue.main.async { done(APIResult(json: obj, status: status, error: error as? URLError)) }
        }.resume()
    }

    static func get(_ path: String, done: @escaping ([String: Any]?) -> Void) {
        guard let url = URL(string: apiBase + path) else { return done(nil) }
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 5)) { data, _, _ in
            let obj = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            DispatchQueue.main.async { done(obj) }
        }.resume()
    }
}

// MARK: - Agent

enum Phase: String {
    case off = "Paused"
    case blocked = "Needs permission"
    case waiting = "Say “Hi Gem”"
    case capturing = "Listening…"
    case thinking = "Thinking…"
    case speaking = "Speaking"
}

final class Agent: NSObject, AVSpeechSynthesizerDelegate {
    let engine = AVAudioEngine()
    let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    let synth = AVSpeechSynthesizer()
    let tapLock = NSLock()
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var generation = 0
    var engineRunning = false
    var muted = false
    var level: Float = 0

    var phase: Phase = .off {
        didSet {
            if phase != oldValue {
                phaseSince = Date()
                if phase == .blocked { log("blocked: \(detail)") }
                onChange?()
                heartbeat()
            }
        }
    }
    var phaseSince = Date()
    var detail = ""
    var transcript = ""
    var command = ""
    var capturePrefix = ""          // command words heard in earlier recognition segments
    var lastReply = ""
    var manualBaseline: Int? = nil
    var lastChange = Date()
    var sessionStart = Date()
    var wakeAt = Date()
    var awaitingReply = false
    var pendingUtterances = 0
    var turn = 0                    // replies for an abandoned turn are ignored
    var lastBufferAt = CFAbsoluteTimeGetCurrent()   // guarded by tapLock
    var lastAudioRestart = Date.distantPast
    var lastRecoveryAttempt = Date.distantPast
    var serverEnabled = true
    var recordingPaused: Bool? = nil      // GraphMemOS capture state (nil = unknown / API down)
    var recordingPausedAt: String? = nil
    var pausedLocally: Bool {
        get { UserDefaults.standard.bool(forKey: "paused") }
        set { UserDefaults.standard.set(newValue, forKey: "paused") }
    }
    var conversationId: String? {
        get { UserDefaults.standard.string(forKey: "conversationId") }
        set { UserDefaults.standard.set(newValue, forKey: "conversationId") }
    }
    var onChange: (() -> Void)?
    var simulateSilent = false

    override init() {
        super.init()
        synth.delegate = self
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine,
                                               queue: .main) { [weak self] _ in
            // microphone changed (AirPods connected, etc.): rebuild the tap
            guard let self = self, self.engineRunning else { return }
            log("audio configuration changed — restarting microphone")
            self.restartAudio()
        }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil,
                                                          queue: .main) { [weak self] _ in
            // the input device often comes back dead after sleep
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                guard let self = self, self.shouldListen else { return }
                log("woke from sleep — restarting microphone")
                self.restartAudio()
            }
        }
    }

    // ---- lifecycle --------------------------------------------------------

    func start() {
        Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.tick() }
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.pollServer() }
        Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.heartbeat() }
        pollServer()
        if SFSpeechRecognizer.authorizationStatus() != .authorized
            || AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
            // otherwise this looks exactly like "Paused" while macOS waits on its prompt
            block("Waiting for microphone and Speech Recognition permission — answer the macOS prompt.")
        }
        requestPermissions { [weak self] in self?.resume() }
    }

    func requestPermissions(then: @escaping () -> Void) {
        AVCaptureDevice.requestAccess(for: .audio) { micOK in
            SFSpeechRecognizer.requestAuthorization { status in
                DispatchQueue.main.async {
                    if !micOK {
                        self.block("Allow microphone access for GraphMemOS Voice in System Settings → Privacy & Security → Microphone.")
                    } else if status != .authorized {
                        self.block("Allow Speech Recognition for GraphMemOS Voice in System Settings → Privacy & Security → Speech Recognition.")
                    } else {
                        then()
                    }
                }
            }
        }
    }

    func block(_ why: String) {
        detail = why
        stopEngine()
        phase = .blocked
    }

    var shouldListen: Bool { !pausedLocally && serverEnabled }

    func resume() {
        guard shouldListen else { stopEngine(); phase = .off; return }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized,
              AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { return }
        guard let rec = recognizer, rec.isAvailable else {
            return block("The speech recognizer isn't available right now.")
        }
        guard rec.supportsOnDeviceRecognition else {
            return block("On-device speech recognition isn't supported on this Mac, so GraphMemOS won't listen continuously (it would send audio to Apple).")
        }
        if !engineRunning {
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0 else { return block("No microphone input is available.") }
            tapLock.lock(); lastBufferAt = CFAbsoluteTimeGetCurrent(); tapLock.unlock()
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                guard let self = self else { return }
                if let ch = buffer.floatChannelData?[0] {
                    var sum: Float = 0
                    let n = Int(buffer.frameLength)
                    for i in 0..<n { sum += ch[i] * ch[i] }
                    self.level = n > 0 ? min(1, sqrt(sum / Float(n)) * 9) : 0
                }
                self.tapLock.lock()
                self.lastBufferAt = CFAbsoluteTimeGetCurrent()
                let req = self.muted ? nil : self.request
                self.tapLock.unlock()
                req?.append(buffer)
            }
            engine.prepare()
            do {
                try engine.start()
                engineRunning = true
                log("microphone started (\(Int(format.sampleRate)) Hz)")
            } catch {
                input.removeTap(onBus: 0)
                return block("Couldn't start the microphone: \(error.localizedDescription)")
            }
        }
        detail = ""
        muted = false
        phase = .waiting
        startSession()
    }

    func stopEngine() {
        endSession()
        if engineRunning {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            engineRunning = false
        }
        level = 0
    }

    /// Tear down and rebuild the audio input. A turn in progress (thinking /
    /// speaking) is left alone: finishTurn() → resume() reinstalls the tap.
    func restartAudio() {
        lastAudioRestart = Date()
        if engineRunning {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            engineRunning = false
        }
        engine.reset()
        level = 0
        if phase == .thinking || phase == .speaking { return }
        endSession()
        resume()
    }

    func pause(_ paused: Bool) {
        pausedLocally = paused
        if paused { stopEngine(); phase = .off } else { resume() }
    }

    // ---- recognition sessions --------------------------------------------

    func startSession() {
        endSession()
        guard let rec = recognizer else { return }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.requiresOnDeviceRecognition = true
        req.contextualStrings = ["Gem", "Hi Gem", "Hey Gem"]
        generation += 1
        let gen = generation
        tapLock.lock(); request = req; tapLock.unlock()
        transcript = ""
        sessionStart = Date()
        lastChange = Date()
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async { self?.handle(result: result, error: error, gen: gen) }
        }
    }

    func endSession() {
        generation += 1
        task?.cancel()
        task = nil
        tapLock.lock(); request?.endAudio(); request = nil; tapLock.unlock()
    }

    func handle(result: SFSpeechRecognitionResult?, error: Error?, gen: Int) {
        guard gen == generation else { return }   // stale callback from an ended session
        if let r = result {
            let text = r.bestTranscription.formattedString
            if text != transcript {
                transcript = text
                lastChange = Date()
                onTranscript()
            }
            if r.isFinal {
                if phase == .capturing { segmentEndedWhileCapturing() }
                else if phase == .waiting { startSession() }
            }
        } else if let error = error {
            if phase == .capturing {
                let code = (error as NSError).code
                if code != 1110 && code != 216 && code != 301 {
                    log("recognition error while capturing: \(error.localizedDescription) (\(code))")
                }
                segmentEndedWhileCapturing()
            } else if phase == .waiting {
                let code = (error as NSError).code
                if code != 1110 && code != 216 && code != 301 {   // no speech / cancelled: routine
                    log("recognition error: \(error.localizedDescription) (\(code))")
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                    guard let self = self, gen == self.generation, self.engineRunning else { return }
                    self.startSession()
                }
            }
        }
    }

    /// The recognizer closed its segment (final result or error) while we
    /// were still capturing. A complete-sounding command is submitted;
    /// otherwise capture continues in a fresh segment, keeping what was
    /// heard so far — the new segment no longer contains "Hi Gem".
    func segmentEndedWhileCapturing() {
        if !command.isEmpty && !Agent.looksIncomplete(command) { return submitCommand() }
        let gen = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self = self, gen == self.generation, self.phase == .capturing else { return }
            self.capturePrefix = self.command
            self.startSession()
            self.manualBaseline = 0
        }
    }

    /// How long after "Hi Gem" we wait for the first word of the command.
    static let commandWindow: TimeInterval = 12

    static let danglingWords: Set<String> = [
        "and", "then", "type", "write", "search", "google", "for", "called", "named", "to", "in", "into",
        "on", "open", "launch", "the", "a", "an", "my", "of", "with", "create", "make", "switch", "up",
    ]

    /// "open VS Code and" / "search for" — the speaker is probably mid-sentence.
    static func looksIncomplete(_ text: String) -> Bool {
        let words = text.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
        guard let last = words.last else { return true }
        return danglingWords.contains(last)
    }

    func capturedCommand() -> String? {
        let fresh: String?
        if let base = manualBaseline {
            let rest = transcript.count > base ? String(transcript.dropFirst(base)) : ""
            fresh = rest.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
        } else {
            fresh = WakeDetector.command(in: transcript)
        }
        let parts = [capturePrefix, fresh ?? ""].filter { !$0.isEmpty }
        return parts.isEmpty ? (fresh == nil ? nil : "") : parts.joined(separator: " ")
    }

    func onTranscript() {
        switch phase {
        case .waiting:
            if let cmd = WakeDetector.command(in: transcript) {
                wakeAt = Date()
                command = cmd
                capturePrefix = ""
                manualBaseline = nil
                lastReply = ""
                log("wake word heard")
                NSSound(named: "Tink")?.play()
                phase = .capturing
            }
        case .capturing:
            if let cmd = capturedCommand() { command = cmd }
            onChange?()
        default:
            break
        }
    }

    func listenNow() {
        guard engineRunning, phase == .waiting || phase == .capturing else { return }
        manualBaseline = transcript.count
        command = ""
        capturePrefix = ""
        lastReply = ""
        wakeAt = Date()
        lastChange = Date()
        NSSound(named: "Tink")?.play()
        phase = .capturing
    }

    func tick() {
        let now = Date()
        switch phase {
        case .capturing:
            // wait longer when the command sounds unfinished ("open VS Code and…")
            let pause = Agent.looksIncomplete(command) ? 3.0 : 1.6
            if !command.isEmpty && (now.timeIntervalSince(lastChange) > pause || now.timeIntervalSince(wakeAt) > 25) {
                submitCommand()
            } else if command.isEmpty && now.timeIntervalSince(wakeAt) > Agent.commandWindow {
                lastReply = "I didn't catch a command."
                log("gave up: no command heard \(Int(Agent.commandWindow))s after the wake word")
                NSSound(named: "Pop")?.play()      // audible "didn't hear you"
                manualBaseline = nil
                capturePrefix = ""
                phase = .waiting
                startSession()
            }
            onChange?()
        case .waiting:
            // keep sessions short so old speech never matches and memory stays small
            if now.timeIntervalSince(sessionStart) > 50
                || (!transcript.isEmpty && now.timeIntervalSince(lastChange) > 2.5) {
                startSession()
            }
        case .thinking:
            if !awaitingReply && pendingUtterances == 0 {
                finishTurn()
            } else if now.timeIntervalSince(phaseSince) > 110 {
                log("no reply after 110s — giving up on this turn")
                turn += 1
                awaitingReply = false
                lastReply = "GraphMemOS took too long to answer."
                say("Sorry, that took too long.")
            }
        case .speaking:
            // the synthesizer occasionally never calls back (output device
            // changed mid-utterance) — don't stay deaf forever
            if !synth.isSpeaking && now.timeIntervalSince(phaseSince) > 2 {
                pendingUtterances = 0
                if awaitingReply { phase = .thinking } else { finishTurn() }
            }
        case .blocked:
            if shouldListen && now.timeIntervalSince(lastRecoveryAttempt) > 10 {
                lastRecoveryAttempt = now
                resume()
            }
        case .off:
            break
        }
        // microphone watchdog: no audio buffers means the input died silently
        if engineRunning && (phase == .waiting || phase == .capturing)
            && now.timeIntervalSince(lastAudioRestart) > 8 {
            tapLock.lock(); let last = lastBufferAt; tapLock.unlock()
            if !engine.isRunning || CFAbsoluteTimeGetCurrent() - last > 5 {
                log("microphone stalled — restarting audio")
                restartAudio()
            }
        }
    }

    // ---- command → GraphMemOS → speech -----------------------------------

    func submitCommand() {
        let text = command
        manualBaseline = nil
        capturePrefix = ""
        muted = true                 // don't listen to our own voice
        endSession()
        run(text)
    }

    func run(_ text: String) {
        turn += 1
        let myTurn = turn
        command = text
        awaitingReply = true
        phase = .thinking
        log("command: \(text)")
        var body: [String: Any] = ["text": text, "source": "voice"]
        if let cid = conversationId { body["conversation_id"] = cid }
        API.post("/assistant/route", body, timeout: 5) { [weak self] pre in
            guard let self = self, myTurn == self.turn else { return }
            if let p = pre.json?["progress_speech"] as? String, !p.isEmpty { self.say(p) }
            self.sendMessage(body, turn: myTurn, attempt: 0)
        }
    }

    func sendMessage(_ body: [String: Any], turn myTurn: Int, attempt: Int) {
        API.post("/assistant/message", body, timeout: 90) { [weak self] r in
            guard let self = self, myTurn == self.turn else { return }
            if r.unreachable && attempt < 4 {
                // GraphMemOS is (re)starting — launchd brings it back within ~10s
                log("GraphMemOS unreachable, retrying (\(attempt + 1)/4)")
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                    self.sendMessage(body, turn: myTurn, attempt: attempt + 1)
                }
                return
            }
            self.awaitingReply = false
            guard let j = r.json, let reply = j["reply"] as? String else {
                let why = r.error != nil
                    ? "I couldn't reach GraphMemOS at \(apiBase) (\(r.error!.localizedDescription))."
                    : "GraphMemOS returned an error (HTTP \(r.status))."
                log("message failed: \(why)")
                self.lastReply = why
                self.say(r.error != nil ? "Sorry, I couldn't reach GraphMemOS." : "Sorry, something went wrong in GraphMemOS.")
                self.onChange?()
                return
            }
            if let cid = j["conversation_id"] as? String { self.conversationId = cid }
            if let name = (j["intent"] as? [String: Any])?["name"] as? String, name.hasPrefix("capture.") {
                self.refreshRecording()
            }
            self.lastReply = reply
            log("reply [\(j["status"] as? String ?? "?")]: \(reply.prefix(200))")
            if (j["client_action"] as? String) == "stop_speaking" {
                self.synth.stopSpeaking(at: .immediate)
            }
            let speech = (j["speech"] as? String) ?? reply
            if speech.isEmpty { self.finishTurn() } else { self.say(speech) }
            self.onChange?()
        }
    }

    func say(_ text: String) {
        if simulateSilent { print("[speak] \(text)"); if !awaitingReply { finishTurn() }; return }
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice.speechVoices().first { $0.language == "en-US" && $0.quality == .enhanced }
            ?? AVSpeechSynthesisVoice(language: "en-US")
        pendingUtterances += 1
        phase = .speaking
        synth.speak(u)
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { utteranceEnded() }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { utteranceEnded() }

    func utteranceEnded() {
        pendingUtterances = max(0, pendingUtterances - 1)
        if pendingUtterances == 0 {
            if awaitingReply { phase = .thinking } else { finishTurn() }
        }
    }

    func stopSpeaking() {
        synth.stopSpeaking(at: .immediate)
        pendingUtterances = 0
        if !awaitingReply { finishTurn() }
    }

    func finishTurn() {
        if simulateSilent { print("[reply] \(lastReply)"); exit(0) }
        muted = false
        command = ""
        if engineRunning && shouldListen { phase = .waiting; startSession() } else { resume() }
    }

    // ---- server settings + health ----------------------------------------

    func pollServer() {
        if phase == .off && shouldListen { resume() }   // e.g. resumed after a failed start
        refreshRecording()
        API.get("/settings") { [weak self] s in
            guard let self = self, let s = s else { return }
            let enabled = (s["wake_word_enabled"] as? Bool) ?? true
            if enabled != self.serverEnabled {
                self.serverEnabled = enabled
                if enabled { self.resume() } else { self.stopEngine(); self.phase = .off }
            }
        }
    }

    // ---- GraphMemOS recording pause ----------------------------------------

    func refreshRecording() {
        API.get("/capture/status") { [weak self] s in
            guard let self = self else { return }
            self.recordingPaused = s?["paused"] as? Bool
            self.recordingPausedAt = s?["paused_at"] as? String
            self.onChange?()
        }
    }

    func setRecording(paused: Bool) {
        API.post(paused ? "/capture/pause" : "/capture/resume", [:], timeout: 8) { [weak self] r in
            guard let self = self else { return }
            if let p = r.json?["paused"] as? Bool {
                self.recordingPaused = p
                self.recordingPausedAt = r.json?["paused_at"] as? String
                log(p ? "recording paused from the menu bar" : "recording resumed from the menu bar")
            } else {
                log("couldn't \(paused ? "pause" : "resume") recording: HTTP \(r.status) \(r.error?.localizedDescription ?? "")")
                NSSound(named: "Basso")?.play()
            }
            self.onChange?()
        }
    }

    func heartbeat() {
        let status: String
        switch phase {
        case .blocked: status = "error"
        case .off: status = "paused"
        default: status = "ok"
        }
        API.post("/voice/agent/heartbeat", [
            "connector": "voice_agent", "status": status, "error": phase == .blocked ? detail : NSNull(),
            "setup_required": phase == .blocked,
            "details": ["phase": phase.rawValue, "on_device": recognizer?.supportsOnDeviceRecognition ?? false,
                        "paused_locally": pausedLocally, "pid": ProcessInfo.processInfo.processIdentifier],
        ], timeout: 3) { _ in }
    }
}

// MARK: - Menu bar + floating panel

final class UI: NSObject, NSMenuDelegate {
    let agent: Agent
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let menu = NSMenu()
    let statusLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let pauseItem = NSMenuItem(title: "", action: #selector(togglePause), keyEquivalent: "")
    let recordingLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    let recordingItem = NSMenuItem(title: "", action: #selector(toggleRecording), keyEquivalent: "")
    var panel: NSPanel!
    let stateLabel = NSTextField(labelWithString: "")
    let mainLabel = NSTextField(wrappingLabelWithString: "")
    let replyLabel = NSTextField(wrappingLabelWithString: "")
    let levelBar = NSView()
    var levelWidth: NSLayoutConstraint!
    var hideWork: DispatchWorkItem?

    init(agent: Agent) {
        self.agent = agent
        super.init()
        buildMenu()
        buildPanel()
        agent.onChange = { [weak self] in self?.update() }
        Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in self?.updateLevel() }
        update()
    }

    func buildMenu() {
        statusLine.isEnabled = false
        menu.addItem(statusLine)
        menu.addItem(.separator())
        let listen = NSMenuItem(title: "Listen Now", action: #selector(listenNow), keyEquivalent: "")
        let stop = NSMenuItem(title: "Stop Speaking", action: #selector(stopSpeaking), keyEquivalent: "")
        let open = NSMenuItem(title: "Open GraphMemOS", action: #selector(openDashboard), keyEquivalent: "")
        let perms = NSMenuItem(title: "Privacy Settings…", action: #selector(openPrivacy), keyEquivalent: "")
        let quit = NSMenuItem(title: "Quit GraphMemOS Voice", action: #selector(quit), keyEquivalent: "")
        for m in [listen, stop, pauseItem, recordingItem, open, perms, quit] { m.target = self }
        recordingLine.isEnabled = false
        menu.addItem(listen)
        menu.addItem(stop)
        menu.addItem(pauseItem)
        menu.addItem(.separator())
        menu.addItem(recordingLine)
        menu.addItem(recordingItem)
        menu.addItem(.separator())
        menu.addItem(open)
        menu.addItem(perms)
        menu.addItem(.separator())
        menu.addItem(quit)
        menu.delegate = self
        item.menu = menu
    }

    func buildPanel() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 110),
                        styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true

        let fx = NSVisualEffectView()
        fx.material = .hudWindow
        fx.state = .active
        fx.blendingMode = .behindWindow
        fx.wantsLayer = true
        fx.layer?.cornerRadius = 16
        fx.layer?.masksToBounds = true

        stateLabel.font = .systemFont(ofSize: 11, weight: .medium)
        stateLabel.textColor = .secondaryLabelColor
        mainLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        mainLabel.maximumNumberOfLines = 2
        replyLabel.font = .systemFont(ofSize: 13)
        replyLabel.textColor = .secondaryLabelColor
        replyLabel.maximumNumberOfLines = 4
        levelBar.wantsLayer = true
        levelBar.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        levelBar.layer?.cornerRadius = 1.5

        let track = NSView()
        track.translatesAutoresizingMaskIntoConstraints = false
        levelBar.translatesAutoresizingMaskIntoConstraints = false
        track.addSubview(levelBar)
        levelWidth = levelBar.widthAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            track.heightAnchor.constraint(equalToConstant: 3),
            levelBar.leadingAnchor.constraint(equalTo: track.leadingAnchor),
            levelBar.topAnchor.constraint(equalTo: track.topAnchor),
            levelBar.bottomAnchor.constraint(equalTo: track.bottomAnchor),
            levelWidth,
        ])

        let stack = NSStackView(views: [stateLabel, mainLabel, replyLabel, track])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 5
        stack.edgeInsets = NSEdgeInsets(top: 14, left: 18, bottom: 14, right: 18)
        stack.translatesAutoresizingMaskIntoConstraints = false
        fx.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: fx.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: fx.trailingAnchor),
            stack.topAnchor.constraint(equalTo: fx.topAnchor),
            stack.bottomAnchor.constraint(equalTo: fx.bottomAnchor),
            mainLabel.widthAnchor.constraint(equalToConstant: 484),
            replyLabel.widthAnchor.constraint(equalToConstant: 484),
            track.widthAnchor.constraint(equalToConstant: 484),
        ])
        panel.contentView = fx
    }

    func update() {
        let p = agent.phase
        let symbol: String
        switch p {
        case .off: symbol = "mic.slash"
        case .blocked: symbol = "exclamationmark.triangle"
        case .waiting: symbol = "waveform"
        case .capturing: symbol = "mic.fill"
        case .thinking: symbol = "ellipsis.circle"
        case .speaking: symbol = "speaker.wave.2.fill"
        }
        if let img = NSImage(systemSymbolName: symbol, accessibilityDescription: "GraphMemOS Voice: \(p.rawValue)") {
            img.isTemplate = true
            item.button?.image = img
        }
        item.button?.toolTip = "GraphMemOS Voice — \(p.rawValue)"
        statusLine.title = p == .blocked ? agent.detail : (p == .off ? (agent.serverEnabled ? "Paused" : "Turned off in GraphMemOS Settings") : p.rawValue)
        pauseItem.title = agent.pausedLocally ? "Resume Listening" : "Pause Listening"
        switch agent.recordingPaused {
        case .some(true):
            var since = ""
            if let at = agent.recordingPausedAt, let d = parseLocalISO(at) {
                since = " since " + DateFormatter.localizedString(from: d, dateStyle: .none, timeStyle: .short)
            }
            recordingLine.title = "Recording: paused\(since)"
            recordingItem.title = "Resume Recording"
            recordingItem.isEnabled = true
        case .some(false):
            recordingLine.title = "Recording: on"
            recordingItem.title = "Pause Recording"
            recordingItem.isEnabled = true
        case .none:
            recordingLine.title = "Recording: GraphMemOS not reachable"
            recordingItem.title = "Pause Recording"
            recordingItem.isEnabled = false
        }

        switch p {
        case .capturing, .thinking, .speaking:
            stateLabel.stringValue = p == .capturing ? "LISTENING" : (p == .thinking ? "THINKING" : "GEM")
            mainLabel.stringValue = agent.command.isEmpty ? "…" : agent.command
            replyLabel.stringValue = agent.lastReply
            replyLabel.isHidden = agent.lastReply.isEmpty
            showPanel()
        default:
            if !agent.lastReply.isEmpty && panel.isVisible {
                replyLabel.stringValue = agent.lastReply
                stateLabel.stringValue = "GEM"
                hidePanel(after: 4)
            } else {
                hidePanel(after: 0.6)
            }
        }
    }

    func updateLevel() {
        let on = agent.phase == .capturing
        levelWidth.constant = on ? CGFloat(agent.level) * 484 : 0
    }

    func showPanel() {
        hideWork?.cancel()
        panel.contentView?.layoutSubtreeIfNeeded()
        let size = panel.contentView?.fittingSize ?? NSSize(width: 520, height: 110)
        if let screen = NSScreen.main {
            let f = screen.visibleFrame
            panel.setFrame(NSRect(x: f.midX - size.width / 2, y: f.maxY - size.height - 14,
                                  width: size.width, height: size.height), display: true)
        }
        panel.orderFrontRegardless()
    }

    func hidePanel(after seconds: Double) {
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.panel.orderOut(nil) }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    @objc func listenNow() { agent.listenNow() }
    @objc func stopSpeaking() { agent.stopSpeaking() }
    @objc func togglePause() { agent.pause(!agent.pausedLocally); update() }
    @objc func toggleRecording() { agent.setRecording(paused: !(agent.recordingPaused ?? false)) }
    @objc func openDashboard() { NSWorkspace.shared.open(URL(string: apiBase + "/app")!) }
    @objc func openPrivacy() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!)
    }
    @objc func quit() { NSApp.terminate(nil) }
    func menuWillOpen(_ menu: NSMenu) { agent.refreshRecording(); update() }
}

// MARK: - main

let args = CommandLine.arguments
if args.contains("--selftest") { exit(selftest()) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let agent = Agent()

if let i = args.firstIndex(of: "--simulate"), i + 1 < args.count {
    agent.simulateSilent = args.contains("--silent")
    let text = args[i + 1]
    guard let cmd = WakeDetector.command(in: text), !cmd.isEmpty else {
        print("no wake phrase / command in \(text.debugDescription)")
        exit(2)
    }
    print("[wake] command: \(cmd)")
    agent.run(cmd)
    if !agent.simulateSilent { _ = UI(agent: agent) }
    app.run()
} else {
    let ui = UI(agent: agent)
    agent.start()
    withExtendedLifetime(ui) { app.run() }
}
