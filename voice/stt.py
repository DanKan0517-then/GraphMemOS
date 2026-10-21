"""
Server-side speech-to-text for browsers without the Web Speech API
(Brave disables it) or when the user prefers on-device recognition.

Engines (GRAPHMEMOS_STT / Settings → Voice):
  local  macOS Speech framework via integrations/speech/GraphMemOSSpeech.app
         (on-device when supported; audio never leaves the Mac)
  groq   Groq Whisper (cloud) — used only when GROQ_API_KEY is set AND the
         user has consented to external processing in Settings
  auto   local if built and not denied, else groq if allowed, else error

Audio arrives as the raw request body, is written to a private temp dir,
converted with ffmpeg, transcribed, and deleted — nothing is kept.
"""
import json
import os
import shutil
import subprocess
import tempfile
import time

from core import config

HELPER_APP = os.path.join(config.REPO_ROOT, "integrations", "speech", "GraphMemOSSpeech.app")
HELPER_BIN = os.path.join(HELPER_APP, "Contents", "MacOS", "graphmemos-speech")
GROQ_STT_MODEL = "whisper-large-v3-turbo"
MAX_AUDIO_BYTES = 15 * 1024 * 1024
LOCAL_TIMEOUT = 45


class STTError(Exception):
    def __init__(self, message, code="stt_error", setup_required=False):
        super().__init__(message)
        self.code = code
        self.setup_required = setup_required


def _ffmpeg():
    for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if os.path.exists(p):
            return p
    return shutil.which("ffmpeg")


def local_status():
    if not os.path.exists(HELPER_BIN):
        return {"available": False, "status": "not_built",
                "detail": "Run integrations/speech/build.sh to build the on-device recognizer."}
    if not _ffmpeg():
        return {"available": False, "status": "no_ffmpeg", "detail": "Install ffmpeg (brew install ffmpeg)."}
    try:
        out = subprocess.run([HELPER_BIN, "--status"], capture_output=True, text=True, timeout=10)
        data = json.loads(out.stdout or "{}")
    except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
        return {"available": False, "status": "error", "detail": str(exc)}
    st = data.get("status", "unknown")
    return {"available": st in ("authorized", "not_determined"), "status": st, "on_device": data.get("on_device"),
            "detail": {"authorized": "Ready (on-device)" if data.get("on_device") else "Ready",
                       "not_determined": "macOS will ask for Speech Recognition permission on first use.",
                       "denied": "Speech Recognition is denied for GraphMemOS Speech — enable it in System Settings > Privacy & Security > Speech Recognition.",
                       "restricted": "Speech Recognition is restricted on this Mac."}.get(st, st)}


def groq_status(allow_external):
    if not os.environ.get("GROQ_API_KEY"):
        return {"available": False, "status": "no_key", "detail": "GROQ_API_KEY is not set."}
    if not allow_external:
        return {"available": False, "status": "no_consent",
                "detail": "External processing is off in Settings (audio would be sent to Groq)."}
    return {"available": True, "status": "ready", "detail": f"Groq {GROQ_STT_MODEL} (cloud)"}


def status(allow_external):
    return {"local": local_status(), "groq": groq_status(allow_external)}


def _convert(src, dst):
    ff = _ffmpeg()
    if not ff:
        raise STTError("ffmpeg is required to decode browser audio (brew install ffmpeg).", "no_ffmpeg", True)
    proc = subprocess.run([ff, "-nostdin", "-loglevel", "error", "-y", "-i", src, "-ac", "1", "-ar", "16000", dst],
                          capture_output=True, text=True, timeout=30)
    if proc.returncode != 0 or not os.path.exists(dst):
        raise STTError(f"Couldn't decode the recording: {proc.stderr.strip()[:200]}", "decode_failed")


def _local(wav_path, workdir, locale):
    out_path = os.path.join(workdir, "result.json")
    # Launched via LaunchServices (`open`) so the helper is its own TCC
    # client: macOS asks for permission for "GraphMemOS Speech" by name.
    proc = subprocess.run(["open", "-n", "-g", "-a", HELPER_APP, "--args", "--input", wav_path,
                           "--output", out_path, "--locale", locale], capture_output=True, text=True, timeout=15)
    if proc.returncode != 0:
        raise STTError(f"Couldn't start the local recognizer: {proc.stderr.strip()[:200]}", "local_launch_failed")
    deadline = time.monotonic() + LOCAL_TIMEOUT
    while time.monotonic() < deadline:
        if os.path.exists(out_path) and os.path.getsize(out_path) > 0:
            time.sleep(0.05)
            break
        time.sleep(0.15)
    else:
        raise STTError("The local recognizer didn't answer. If a Speech Recognition permission prompt is "
                       "showing, approve it and try again.", "local_timeout", True)
    with open(out_path, encoding="utf-8") as f:
        data = json.load(f)
    if data.get("status") in ("ok", "no_speech"):
        return data.get("text") or ""
    raise STTError(data.get("error") or "Local recognition failed", data.get("status", "local_failed"),
                   data.get("status") in ("denied", "not_determined", "restricted"))


def _groq(src_path, filename):
    from groq import Groq
    client = Groq(api_key=os.environ["GROQ_API_KEY"], timeout=30)
    with open(src_path, "rb") as f:
        resp = client.audio.transcriptions.create(file=(filename, f.read()), model=GROQ_STT_MODEL,
                                                  response_format="json", language="en")
    return (getattr(resp, "text", None) or "").strip()


def transcribe(audio: bytes, content_type: str, engine="auto", allow_external=False, locale="en-US"):
    if not audio:
        raise STTError("No audio received.", "empty")
    if len(audio) > MAX_AUDIO_BYTES:
        raise STTError("Recording is too long.", "too_large")
    ext = {"audio/webm": ".webm", "audio/ogg": ".ogg", "audio/mp4": ".m4a", "audio/mpeg": ".mp3",
           "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/aac": ".aac"}.get(
        (content_type or "").split(";")[0].strip().lower(), ".webm")

    engine = (engine or "auto").lower()
    if engine in ("browser", "auto_browser"):
        engine = "auto"
    if engine == "off":
        raise STTError("Server-side transcription is turned off.", "disabled", True)

    order = []
    if engine in ("auto", "local"):
        ls = local_status()
        if ls["available"] or engine == "local":
            order.append("local")
    if engine in ("auto", "groq"):
        if groq_status(allow_external)["available"]:
            order.append("groq")
        elif engine == "groq":
            raise STTError(groq_status(allow_external)["detail"], "groq_unavailable", True)
    if not order:
        detail = local_status()["detail"]
        raise STTError(f"No speech recognizer is available. {detail}", "no_engine", True)

    workdir = tempfile.mkdtemp(prefix="graphmemos-stt-")
    try:
        src = os.path.join(workdir, "input" + ext)
        with open(src, "wb") as f:
            f.write(audio)
        last_err = None
        for name in order:
            started = time.perf_counter()
            try:
                if name == "local":
                    wav = os.path.join(workdir, "input.wav")
                    _convert(src, wav)
                    text = _local(wav, workdir, locale)
                else:
                    text = _groq(src, "input" + ext)
                return {"text": text, "engine": name, "elapsed_ms": round((time.perf_counter() - started) * 1000)}
            except STTError as exc:
                last_err = exc
            except Exception as exc:  # network/SDK errors from Groq
                last_err = STTError(f"{name} transcription failed: {exc}", f"{name}_failed")
        raise last_err
    finally:
        shutil.rmtree(workdir, ignore_errors=True)  # never keep audio
