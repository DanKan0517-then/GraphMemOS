// GraphMemOS local speech recognizer (macOS Speech framework).
//
// Transcribes one audio file with SFSpeechRecognizer — on-device when the
// Mac supports it, so audio never leaves the machine — and writes JSON to
// --output. Packaged as GraphMemOSSpeech.app (see build.sh) so macOS asks
// for Speech Recognition permission for *this* helper, by name.
//
//   graphmemos-speech --input clip.wav --output result.json [--locale en-US]
//   graphmemos-speech --status --output status.json      (never prompts)
import Foundation
import Speech

struct Output: Encodable {
    var status: String
    var text: String?
    var error: String?
    var on_device: Bool
}

let args = CommandLine.arguments
func arg(_ name: String) -> String? {
    if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
    return nil
}
let outPath = arg("--output")
let localeId = arg("--locale") ?? "en-US"

func emit(_ o: Output, code: Int32) -> Never {
    let data = (try? JSONEncoder().encode(o)) ?? Data("{\"status\":\"error\"}".utf8)
    if let p = outPath {
        FileManager.default.createFile(atPath: p, contents: data)
    } else {
        FileHandle.standardOutput.write(data)
    }
    exit(code)
}

func name(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch s {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    default: return "not_determined"
    }
}

func spin(until done: () -> Bool, timeout: TimeInterval) {
    let deadline = Date().addingTimeInterval(timeout)
    while !done() && Date() < deadline {
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    }
}

let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId))
let onDevice = recognizer?.supportsOnDeviceRecognition ?? false
var auth = SFSpeechRecognizer.authorizationStatus()

if args.contains("--status") {
    emit(Output(status: name(auth), text: nil, error: nil, on_device: onDevice), code: 0)
}

if auth == .notDetermined {
    var answered = false
    SFSpeechRecognizer.requestAuthorization { s in auth = s; answered = true }
    spin(until: { answered }, timeout: 90)
}
guard auth == .authorized else {
    emit(Output(status: name(auth), text: nil,
                error: "Speech Recognition permission is \(name(auth)). Allow \"GraphMemOS Speech\" in System Settings > Privacy & Security > Speech Recognition.",
                on_device: onDevice), code: 2)
}
guard let input = arg("--input") else {
    emit(Output(status: "error", text: nil, error: "missing --input", on_device: onDevice), code: 64)
}
guard let rec = recognizer, rec.isAvailable else {
    emit(Output(status: "error", text: nil, error: "Speech recognizer unavailable for \(localeId)", on_device: onDevice), code: 3)
}

let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: input))
request.shouldReportPartialResults = false
if onDevice { request.requiresOnDeviceRecognition = true }
if #available(macOS 13, *) { request.addsPunctuation = true }

var result: Output? = nil
let task = rec.recognitionTask(with: request) { res, err in
    if let res = res, res.isFinal {
        result = Output(status: "ok", text: res.bestTranscription.formattedString, error: nil, on_device: onDevice)
    } else if let err = err {
        let nsErr = err as NSError
        // 1110 = no speech detected
        let message = nsErr.code == 1110 ? "No speech detected" : err.localizedDescription
        result = Output(status: nsErr.code == 1110 ? "no_speech" : "error", text: nsErr.code == 1110 ? "" : nil,
                        error: message, on_device: onDevice)
    }
}
spin(until: { result != nil }, timeout: 60)
task.cancel()
emit(result ?? Output(status: "error", text: nil, error: "Recognition timed out", on_device: onDevice),
     code: result?.status == "ok" || result?.status == "no_speech" ? 0 : 1)
