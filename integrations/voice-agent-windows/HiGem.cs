// GraphMemOS Voice for Windows: the system-wide "Hi Gem" wake word.
//
// The Windows twin of integrations/voice-agent/voice_agent.swift. A system
// tray agent that listens for "Hi Gem" / "Hey Gem", captures the command
// that follows, sends only that command to the local GraphMemOS API
// (/assistant/message, source=voice, the same pipeline as the dashboard),
// speaks the reply and shows a small panel with what it heard and answered.
//
// Privacy:
//   - wake-word and command recognition use Windows' built-in on-device
//     recognizer (System.Speech / SAPI), so nothing leaves the computer
//     while it waits for "Hi Gem"
//   - audio is never written to disk; speech that doesn't contain the wake
//     word is discarded and never leaves the process or reaches the log
//   - only the command after "Hi Gem" is sent, and only to GraphMemOS on
//     127.0.0.1. If the user added a Groq key AND allowed external
//     processing in Settings, the command's audio (never the waiting audio)
//     goes through GraphMemOS to Groq Whisper for a more accurate transcript
//   - pausing (tray menu, or Settings > Voice in the dashboard) disposes the
//     recognizer, which releases the microphone completely
//
// Written for C# 5 so Windows PowerShell 5.1's Add-Type can compile it with
// no SDK installed. hi-gem.ps1 compiles and starts it.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace GraphMemOSVoice
{
    public static class Log
    {
        static readonly object Gate = new object();
        public static string FilePath;

        /// Only wake events, commands, replies and errors, never ambient speech.
        public static void Write(string message)
        {
            string line = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture) + " " + message;
            lock (Gate)
            {
                try { Console.Error.WriteLine(line); } catch { }
                if (string.IsNullOrEmpty(FilePath)) return;
                try
                {
                    var info = new FileInfo(FilePath);
                    if (info.Exists && info.Length > 2 * 1024 * 1024) File.Delete(FilePath);
                    File.AppendAllText(FilePath, line + Environment.NewLine, Encoding.UTF8);
                }
                catch { }
            }
        }
    }

    // ---- wake word ----------------------------------------------------------

    public static class Wake
    {
        // Same phrases as the Mac agent: recognizers hear "Gem" as Jem/Jim/
        // Gym/Jen, sometimes glued to the greeting ("Higem"). Accept them only
        // right after a greeting, so "this gem" or "hi team" never triggers.
        public static readonly Regex Phrase = new Regex(
            @"\b(hi|hey|hai|high|hello|ok|okay)[\s,.!-]*(gem|gemm|jem|jemm|jim|gym|jam|gen|jen|jenn)\b",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        static readonly HashSet<string> Dangling = new HashSet<string>(new[] {
            "and", "then", "type", "write", "search", "google", "for", "called", "named", "to", "in", "into",
            "on", "open", "launch", "the", "a", "an", "my", "of", "with", "create", "make", "switch", "up",
        });

        public static string Trim(string s)
        {
            if (s == null) return null;
            int a = 0, b = s.Length;
            while (a < b && (char.IsWhiteSpace(s[a]) || char.IsPunctuation(s[a]))) a++;
            while (b > a && (char.IsWhiteSpace(s[b - 1]) || char.IsPunctuation(s[b - 1]))) b--;
            return s.Substring(a, b - a);
        }

        /// Text spoken after the last wake phrase, or null if there is none.
        public static string Command(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            MatchCollection ms = Phrase.Matches(text);
            if (ms.Count == 0) return null;
            Match m = ms[ms.Count - 1];
            return Trim(text.Substring(m.Index + m.Length));
        }

        /// "open VS Code and" / "search for": the speaker is probably mid-sentence.
        public static bool LooksIncomplete(string text)
        {
            string[] words = Regex.Split((text ?? "").ToLowerInvariant(), @"[^\p{L}\p{N}]+")
                .Where(w => w.Length > 0).ToArray();
            if (words.Length == 0) return true;
            return Dangling.Contains(words[words.Length - 1]);
        }

        public static int SelfTest()
        {
            var cases = new List<KeyValuePair<string, string>> {
                new KeyValuePair<string, string>("Hi Gem open VS Code", "open VS Code"),
                new KeyValuePair<string, string>("hey gem, what was I working on yesterday?", "what was I working on yesterday"),
                new KeyValuePair<string, string>("Hi Jim", ""),
                new KeyValuePair<string, string>("high gem restore my workspace", "restore my workspace"),
                new KeyValuePair<string, string>("Hey Jem. Open Chrome.", "Open Chrome"),
                new KeyValuePair<string, string>("okay gem switch to the browser", "switch to the browser"),
                new KeyValuePair<string, string>("Higem open Chrome and search numpy", "open Chrome and search numpy"),
                new KeyValuePair<string, string>("Hi gym, open VS Code and type import numpy", "open VS Code and type import numpy"),
                new KeyValuePair<string, string>("I found a gem in the code", null),
                new KeyValuePair<string, string>("hi team let's start", null),
                new KeyValuePair<string, string>("hello world", null),
                new KeyValuePair<string, string>("they hit them hard", null),
                new KeyValuePair<string, string>("ok general", null),
            };
            int failed = 0;
            foreach (var c in cases)
            {
                string got = Command(c.Key);
                bool ok = got == c.Value;
                if (!ok) failed++;
                Console.WriteLine((ok ? "ok   " : "FAIL ") + "\"" + c.Key + "\" -> " + (got == null ? "null" : "\"" + got + "\""));
            }
            var incomplete = new List<KeyValuePair<string, bool>> {
                new KeyValuePair<string, bool>("open VS Code and", true),
                new KeyValuePair<string, bool>("open chrome and search for", true),
                new KeyValuePair<string, bool>("create a folder called", true),
                new KeyValuePair<string, bool>("open VS Code and type import numpy", false),
                new KeyValuePair<string, bool>("create a folder", false),
                new KeyValuePair<string, bool>("open Chrome", false),
            };
            foreach (var c in incomplete)
            {
                bool ok = LooksIncomplete(c.Key) == c.Value;
                if (!ok) failed++;
                Console.WriteLine((ok ? "ok   " : "FAIL ") + "incomplete(\"" + c.Key + "\") == " + c.Value);
            }
            Console.WriteLine(failed == 0 ? "all passed" : failed + " failed");
            return failed == 0 ? 0 : 1;
        }
    }

    // ---- GraphMemOS API -----------------------------------------------------

    public class ApiResult
    {
        public int Status;
        public Dictionary<string, object> Json;
        public string Error;
        public bool Unreachable;
    }

    public static class Api
    {
        public static string Base = "http://127.0.0.1:8765";
        static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };

        public static string ToJson(object o) { return Serializer.Serialize(o); }

        public static ApiResult Send(string method, string path, byte[] body, string contentType, int timeoutMs)
        {
            var r = new ApiResult();
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(Base + path);
                req.Method = method;
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.Proxy = null;              // always straight to 127.0.0.1
                req.Accept = "application/json";
                if (body != null)
                {
                    req.ContentType = contentType;
                    req.ContentLength = body.Length;
                    using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                }
                HttpWebResponse resp;
                try { resp = (HttpWebResponse)req.GetResponse(); }
                catch (WebException we)
                {
                    if (we.Response == null) throw;
                    resp = (HttpWebResponse)we.Response;
                }
                using (resp)
                {
                    r.Status = (int)resp.StatusCode;
                    using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string text = reader.ReadToEnd();
                        try { r.Json = Serializer.DeserializeObject(text) as Dictionary<string, object>; } catch { }
                    }
                }
                if (r.Status >= 400 && r.Json != null && r.Json.ContainsKey("error")) r.Error = Str(r.Json, "error");
            }
            catch (WebException we)
            {
                r.Error = we.Message;
                r.Unreachable = we.Status == WebExceptionStatus.ConnectFailure
                    || we.Status == WebExceptionStatus.ConnectionClosed
                    || we.Status == WebExceptionStatus.ReceiveFailure
                    || we.Status == WebExceptionStatus.NameResolutionFailure;
            }
            catch (Exception e) { r.Error = e.Message; }
            return r;
        }

        public static ApiResult Post(string path, Dictionary<string, object> body, int timeoutMs)
        {
            return Send("POST", path, Encoding.UTF8.GetBytes(ToJson(body ?? new Dictionary<string, object>())),
                        "application/json", timeoutMs);
        }

        public static ApiResult Get(string path, int timeoutMs) { return Send("GET", path, null, null, timeoutMs); }

        public static object Path(Dictionary<string, object> d, params string[] keys)
        {
            object cur = d;
            foreach (string k in keys)
            {
                var dict = cur as Dictionary<string, object>;
                if (dict == null || !dict.TryGetValue(k, out cur)) return null;
            }
            return cur;
        }

        public static string Str(Dictionary<string, object> d, params string[] keys) { return Path(d, keys) as string; }

        public static bool? Bool(Dictionary<string, object> d, params string[] keys)
        {
            object v = Path(d, keys);
            return v is bool ? (bool?)(bool)v : null;
        }
    }

    // ---- local state (pause flag, conversation id) ----------------------------

    public static class Prefs
    {
        public static string Dir;
        static string FilePath(string key) { return System.IO.Path.Combine(Dir, "voice-" + key + ".txt"); }

        public static string Get(string key)
        {
            try { string p = FilePath(key); return File.Exists(p) ? File.ReadAllText(p).Trim() : null; } catch { return null; }
        }

        public static void Set(string key, string value)
        {
            try
            {
                if (value == null) File.Delete(FilePath(key));
                else File.WriteAllText(FilePath(key), value);
            }
            catch { }
        }
    }

    // ---- the agent ------------------------------------------------------------

    public enum Phase { Off, Waiting, Capturing, Thinking, Speaking, Blocked }

    public class Agent
    {
        const double CommandWindow = 12;          // seconds to start a command after "Hi Gem"
        const string GrammarWake = "wake";
        const string GrammarWakeCommand = "wake+command";
        const string GrammarDictation = "dictation";

        readonly SynchronizationContext ui;
        readonly SpeechSynthesizer synth = new SpeechSynthesizer();
        readonly System.Windows.Forms.Timer tickTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer pollTimer = new System.Windows.Forms.Timer();
        readonly System.Windows.Forms.Timer beatTimer = new System.Windows.Forms.Timer();
        SpeechRecognitionEngine engine;
        int generation;
        public RecognizerInfo Recognizer;
        public double WakeConfidence = 0.55;

        Phase phase = Phase.Off;
        public DateTime PhaseSince = DateTime.Now;
        public string Detail = "";
        public string Command = "";
        public string LastReply = "";
        readonly List<RecognizedAudio> commandAudio = new List<RecognizedAudio>();
        bool commandAudioHasWake;
        DateTime lastChange = DateTime.Now;
        DateTime wakeAt = DateTime.Now;
        DateTime listenAfter = DateTime.MinValue;     // ignore audio that started before this (our own voice)
        DateTime lastRecoveryAttempt = DateTime.MinValue;
        bool awaitingReply;
        int pendingUtterances;
        int turn;
        public bool ServerEnabled = true;
        public bool TtsEnabled = true;
        public bool WhisperAvailable;
        public bool? RecordingPaused;
        public event Action Changed;

        public Agent(SynchronizationContext ui)
        {
            this.ui = ui;
            synth.SpeakCompleted += (s, e) => Post(UtteranceEnded);
            try { synth.SetOutputToDefaultAudioDevice(); } catch { }
            string threshold = Environment.GetEnvironmentVariable("GRAPHMEMOS_WAKE_CONFIDENCE");
            double t;
            if (!string.IsNullOrEmpty(threshold) && double.TryParse(threshold, NumberStyles.Float, CultureInfo.InvariantCulture, out t))
                WakeConfidence = Math.Max(0.1, Math.Min(0.95, t));
            Microsoft.Win32.SystemEvents.PowerModeChanged += (s, e) =>
            {
                if (e.Mode != Microsoft.Win32.PowerModes.Resume) return;
                // the input device often comes back dead after sleep
                Post(() => { if (ShouldListen) { Log.Write("woke from sleep, restarting microphone"); RestartAudio(); } });
            };
        }

        public Phase Phase
        {
            get { return phase; }
            set
            {
                if (phase == value) return;
                phase = value;
                PhaseSince = DateTime.Now;
                if (value == Phase.Blocked) Log.Write("blocked: " + Detail);
                Notify();
                Heartbeat();
            }
        }

        void Post(Action a) { ui.Post(_ => a(), null); }
        void Notify() { var c = Changed; if (c != null) c(); }

        public bool PausedLocally
        {
            get { return Prefs.Get("paused") == "1"; }
            set { Prefs.Set("paused", value ? "1" : null); }
        }

        string ConversationId
        {
            get { return Prefs.Get("conversation"); }
            set { Prefs.Set("conversation", value); }
        }

        public bool ShouldListen { get { return !PausedLocally && ServerEnabled; } }
        public bool MicOpen { get { return engine != null; } }

        // ---- lifecycle --------------------------------------------------------

        public void Start()
        {
            tickTimer.Interval = 200; tickTimer.Tick += (s, e) => Tick(); tickTimer.Start();
            pollTimer.Interval = 15000; pollTimer.Tick += (s, e) => PollServer(); pollTimer.Start();
            beatTimer.Interval = 30000; beatTimer.Tick += (s, e) => Heartbeat(); beatTimer.Start();
            PollServer();
            Resume();
        }

        public static RecognizerInfo PickRecognizer()
        {
            var all = SpeechRecognitionEngine.InstalledRecognizers();
            RecognizerInfo best = all.FirstOrDefault(r => r.Culture.Name == "en-US");
            if (best == null) best = all.FirstOrDefault(r => r.Culture.TwoLetterISOLanguageName == "en");
            return best;
        }

        void Block(string why)
        {
            Detail = why;
            StopEngine();
            Phase = Phase.Blocked;
        }

        public void Resume()
        {
            if (!ShouldListen) { StopEngine(); Phase = Phase.Off; return; }
            if (engine == null)
            {
                Recognizer = PickRecognizer();
                if (Recognizer == null)
                {
                    Block("Windows has no English speech recognizer. Add English (United States) with its speech pack in "
                        + "Settings > Time & language > Language & region, then restart GraphMemOS Voice.");
                    return;
                }
                SpeechRecognitionEngine e = null;
                try
                {
                    e = new SpeechRecognitionEngine(Recognizer);
                    e.SetInputToDefaultAudioDevice();
                    LoadGrammars(e);
                    e.EndSilenceTimeout = TimeSpan.FromMilliseconds(700);
                    e.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(1000);
                    e.BabbleTimeout = TimeSpan.Zero;
                    e.InitialSilenceTimeout = TimeSpan.Zero;
                    int gen = ++generation;
                    e.SpeechRecognized += (s, a) => { var res = a.Result; Post(() => OnRecognized(res, gen)); };
                    e.RecognizeCompleted += (s, a) =>
                    {
                        string err = a.Error != null ? a.Error.Message : null;
                        Post(() => OnRecognizeCompleted(err, gen));
                    };
                    e.RecognizeAsync(RecognizeMode.Multiple);
                    engine = e;
                    Log.Write("microphone started (" + Recognizer.Culture.Name + " on-device recognizer)");
                }
                catch (Exception ex)
                {
                    if (e != null) try { e.Dispose(); } catch { }
                    Block("Couldn't start the microphone: " + ex.Message + " Check that a microphone is connected and that "
                        + "Settings > Privacy & security > Microphone allows desktop apps.");
                    return;
                }
            }
            Detail = "";
            listenAfter = DateTime.Now;
            Phase = Phase.Waiting;
        }

        void LoadGrammars(SpeechRecognitionEngine e)
        {
            var greeting = new Choices("hi", "hey", "hello", "okay", "ok");
            var wake = new GrammarBuilder(greeting) { Culture = Recognizer.Culture };
            wake.Append("gem");
            var wakeOnly = new Grammar(wake) { Name = GrammarWake, Weight = 1f, Priority = 1 };

            var withCommand = new GrammarBuilder(new Choices("hi", "hey", "hello", "okay", "ok")) { Culture = Recognizer.Culture };
            withCommand.Append("gem");
            withCommand.AppendDictation();
            var wakeCommand = new Grammar(withCommand) { Name = GrammarWakeCommand, Weight = 1f, Priority = 1 };
            // Free dictation soaks up everyday speech, so ordinary talk matches
            // it rather than being forced onto "hi gem". Its text is only kept
            // when it contains the wake phrase or while a command is captured.
            var dictation = new DictationGrammar { Name = GrammarDictation, Weight = 0.6f, Priority = 0 };
            e.LoadGrammar(wakeOnly);
            e.LoadGrammar(wakeCommand);
            e.LoadGrammar(dictation);
        }

        public void StopEngine()
        {
            generation++;
            SpeechRecognitionEngine e = engine;
            engine = null;
            if (e == null) return;
            try { e.RecognizeAsyncCancel(); } catch { }
            try { e.SetInputToNull(); } catch { }
            try { e.Dispose(); } catch { }
            Log.Write("microphone released");
        }

        /// Tear down and rebuild the audio input. A turn in progress (thinking /
        /// speaking) is left alone: FinishTurn() reopens the microphone.
        void RestartAudio()
        {
            StopEngine();
            if (phase == Phase.Thinking || phase == Phase.Speaking) return;
            Resume();
        }

        public void Pause(bool paused)
        {
            PausedLocally = paused;
            Log.Write(paused ? "paused from the tray" : "resumed from the tray");
            if (paused) { StopEngine(); Phase = Phase.Off; } else Resume();
        }

        void OnRecognizeCompleted(string error, int gen)
        {
            if (gen != generation) return;
            // the device went away (headset unplugged) or the engine stopped
            Log.Write("recognizer stopped" + (error != null ? ": " + error : "") + ", restarting microphone");
            engine = null;
            if (phase == Phase.Waiting || phase == Phase.Capturing)
            {
                Detail = "The microphone stopped. Retrying...";
                Phase = Phase.Blocked;
            }
        }

        // ---- recognition -------------------------------------------------------

        void OnRecognized(RecognitionResult r, int gen)
        {
            if (gen != generation || r == null) return;
            if (phase != Phase.Waiting && phase != Phase.Capturing) return;      // thinking / speaking: ignore
            if (r.Audio != null && r.Audio.StartTime < listenAfter) return;      // started while we were talking
            string grammar = r.Grammar != null ? r.Grammar.Name : "";
            string text = r.Text ?? "";

            if (phase == Phase.Waiting)
            {
                string cmd = null;
                if (grammar == GrammarWake || grammar == GrammarWakeCommand)
                {
                    float wakeConf = WakeWordConfidence(r);
                    if (wakeConf < WakeConfidence) return;      // a near miss: stay quiet
                    cmd = grammar == GrammarWake ? "" : Wake.Trim(string.Join(" ", r.Words.Skip(2).Select(w => w.Text)));
                }
                else
                {
                    cmd = Wake.Command(text);                   // dictation heard "hi gem ..." itself
                    if (cmd == null) return;                    // everyday speech: discarded
                }
                OnWake(cmd, r);
                return;
            }

            // capturing: everything heard now is the command
            string more = grammar == GrammarDictation ? text : (Wake.Command(text) ?? text);
            more = Wake.Trim(more);
            if (more.Length == 0) return;
            Command = Command.Length == 0 ? more : Command + " " + more;
            if (r.Audio != null) commandAudio.Add(r.Audio);
            lastChange = DateTime.Now;
            Notify();
        }

        static float WakeWordConfidence(RecognitionResult r)
        {
            if (r.Words.Count < 2) return r.Confidence;
            return Math.Min(r.Words[0].Confidence, r.Words[1].Confidence) * 0.5f + r.Confidence * 0.5f;
        }

        void OnWake(string cmd, RecognitionResult r)
        {
            wakeAt = DateTime.Now;
            lastChange = DateTime.Now;
            Command = cmd ?? "";
            LastReply = "";
            commandAudio.Clear();
            commandAudioHasWake = Command.Length > 0;
            if (Command.Length > 0 && r.Audio != null) commandAudio.Add(r.Audio);
            Log.Write("wake word heard");
            System.Media.SystemSounds.Asterisk.Play();
            Phase = Phase.Capturing;
        }

        public void ListenNow()
        {
            if (engine == null || (phase != Phase.Waiting && phase != Phase.Capturing)) return;
            wakeAt = DateTime.Now;
            lastChange = DateTime.Now;
            Command = "";
            LastReply = "";
            commandAudio.Clear();
            commandAudioHasWake = false;
            listenAfter = DateTime.Now;
            System.Media.SystemSounds.Asterisk.Play();
            Phase = Phase.Capturing;
            Notify();
        }

        public void Cancel()
        {
            if (phase == Phase.Capturing)
            {
                Command = "";
                LastReply = "Cancelled.";
                Phase = Phase.Waiting;
            }
            else if (phase == Phase.Thinking || phase == Phase.Speaking)
            {
                turn++;
                awaitingReply = false;
                LastReply = "Cancelled.";
                StopSpeaking();
            }
        }

        void Tick()
        {
            DateTime now = DateTime.Now;
            switch (phase)
            {
                case Phase.Capturing:
                    // wait longer when the command sounds unfinished ("open VS Code and...")
                    double pause = Wake.LooksIncomplete(Command) ? 3.0 : 1.2;
                    if (Command.Length > 0 && ((now - lastChange).TotalSeconds > pause || (now - wakeAt).TotalSeconds > 25))
                        SubmitCommand();
                    else if (Command.Length == 0 && (now - wakeAt).TotalSeconds > CommandWindow)
                    {
                        LastReply = "I didn't catch a command.";
                        Log.Write("gave up: no command heard " + (int)CommandWindow + "s after the wake word");
                        System.Media.SystemSounds.Hand.Play();
                        Phase = Phase.Waiting;
                        Notify();
                    }
                    break;
                case Phase.Thinking:
                    if (!awaitingReply && pendingUtterances == 0) FinishTurn();
                    else if ((now - PhaseSince).TotalSeconds > 110)
                    {
                        Log.Write("no reply after 110s, giving up on this turn");
                        turn++;
                        awaitingReply = false;
                        LastReply = "GraphMemOS took too long to answer.";
                        Say("Sorry, that took too long.");
                    }
                    break;
                case Phase.Speaking:
                    if (synth.State == SynthesizerState.Ready && (now - PhaseSince).TotalSeconds > 2)
                    {
                        pendingUtterances = 0;
                        if (awaitingReply) Phase = Phase.Thinking; else FinishTurn();
                    }
                    break;
                case Phase.Blocked:
                    if (ShouldListen && (now - lastRecoveryAttempt).TotalSeconds > 10)
                    {
                        lastRecoveryAttempt = now;
                        Resume();
                    }
                    break;
            }
        }

        // ---- command -> GraphMemOS -> speech ------------------------------------

        void SubmitCommand()
        {
            string text = Command;
            List<RecognizedAudio> audio = WhisperAvailable ? new List<RecognizedAudio>(commandAudio) : null;
            bool hasWake = commandAudioHasWake;
            commandAudio.Clear();
            int myTurn = ++turn;
            awaitingReply = true;
            Phase = Phase.Thinking;
            if (audio == null || audio.Count == 0) { Run(text, myTurn); return; }
            // Optional: a sharper transcript from Groq Whisper, through GraphMemOS.
            var wavs = new List<byte[]>();
            foreach (var a in audio)
            {
                try { using (var ms = new MemoryStream()) { a.WriteToWaveStream(ms); wavs.Add(ms.ToArray()); } } catch { }
            }
            ThreadPool.QueueUserWorkItem(_ =>
            {
                var parts = new List<string>();
                for (int i = 0; i < wavs.Count; i++)
                {
                    ApiResult res = Api.Send("POST", "/voice/transcribe?engine=groq", wavs[i], "audio/wav", 20000);
                    string t = res.Json != null ? Api.Str(res.Json, "text") : null;
                    if (string.IsNullOrEmpty(t)) { parts = null; break; }
                    if (i == 0 && hasWake) t = Wake.Command(t) ?? t;
                    t = Wake.Trim(t);
                    if (t.Length > 0) parts.Add(t);
                }
                string better = parts != null && parts.Count > 0 ? string.Join(" ", parts) : null;
                if (better == null) Log.Write("Whisper transcript unavailable, using the on-device transcript");
                Post(() => { if (myTurn == turn) Run(better ?? text, myTurn); });
            });
        }

        public void Run(string text, int myTurn)
        {
            Command = text;
            Notify();
            Log.Write("command: " + text);
            var body = new Dictionary<string, object> { { "text", text }, { "source", "voice" } };
            string cid = ConversationId;
            if (!string.IsNullOrEmpty(cid)) body["conversation_id"] = cid;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                ApiResult pre = Api.Post("/assistant/route", body, 5000);
                string progress = pre.Json != null ? Api.Str(pre.Json, "progress_speech") : null;
                Post(() => { if (myTurn == turn && !string.IsNullOrEmpty(progress)) Say(progress); });
                ApiResult r = null;
                for (int attempt = 0; attempt <= 4; attempt++)
                {
                    r = Api.Post("/assistant/message", body, 90000);
                    if (!r.Unreachable || attempt == 4) break;
                    // GraphMemOS is (re)starting: Docker brings it back within seconds
                    Log.Write("GraphMemOS unreachable, retrying (" + (attempt + 1) + "/4)");
                    Thread.Sleep(2500);
                }
                Post(() => OnReply(r, myTurn));
            });
        }

        void OnReply(ApiResult r, int myTurn)
        {
            if (myTurn != turn) return;
            awaitingReply = false;
            string reply = r.Json != null ? Api.Str(r.Json, "reply") : null;
            if (reply == null)
            {
                string why = r.Status == 0
                    ? "I couldn't reach GraphMemOS at " + Api.Base + " (" + r.Error + "). Is Docker Desktop running?"
                    : "GraphMemOS returned an error (HTTP " + r.Status + ").";
                Log.Write("message failed: " + why);
                LastReply = why;
                Say(r.Status == 0 ? "Sorry, I couldn't reach GraphMemOS." : "Sorry, something went wrong in GraphMemOS.");
                Notify();
                return;
            }
            string cid = Api.Str(r.Json, "conversation_id");
            if (!string.IsNullOrEmpty(cid)) ConversationId = cid;
            string intent = Api.Str(r.Json, "intent", "name");
            if (intent != null && intent.StartsWith("capture.")) RefreshRecording();
            LastReply = reply;
            string status = Api.Str(r.Json, "status") ?? "?";
            Log.Write("reply [" + status + "]: " + (reply.Length > 200 ? reply.Substring(0, 200) : reply));
            if (Api.Str(r.Json, "client_action") == "stop_speaking") synth.SpeakAsyncCancelAll();
            string speech = Api.Str(r.Json, "speech") ?? reply;
            if (speech.Length == 0) FinishTurn(); else Say(speech);
            Notify();
        }

        public void Say(string text)
        {
            if (!TtsEnabled || string.IsNullOrEmpty(text))
            {
                if (!awaitingReply && pendingUtterances == 0) FinishTurn();
                return;
            }
            pendingUtterances++;
            Phase = Phase.Speaking;
            try { synth.SpeakAsync(text); }
            catch (Exception e) { Log.Write("speech output failed: " + e.Message); pendingUtterances = 0; }
        }

        void UtteranceEnded()
        {
            pendingUtterances = Math.Max(0, pendingUtterances - 1);
            if (pendingUtterances == 0)
            {
                if (awaitingReply) Phase = Phase.Thinking; else FinishTurn();
            }
        }

        public void StopSpeaking()
        {
            try { synth.SpeakAsyncCancelAll(); } catch { }
            pendingUtterances = 0;
            if (!awaitingReply) FinishTurn();
        }

        void FinishTurn()
        {
            Command = "";
            listenAfter = DateTime.Now.AddMilliseconds(300);      // skip the tail of our own voice
            if (engine != null && ShouldListen) Phase = Phase.Waiting; else Resume();
            Notify();
        }

        // ---- server settings + health -----------------------------------------

        public void PollServer()
        {
            if (phase == Phase.Off && ShouldListen) Resume();
            RefreshRecording();
            ThreadPool.QueueUserWorkItem(_ =>
            {
                ApiResult s = Api.Get("/settings", 5000);
                ApiResult v = Api.Get("/voice/status", 5000);
                Post(() =>
                {
                    if (s.Json != null)
                    {
                        bool enabled = Api.Bool(s.Json, "wake_word_enabled") ?? true;
                        TtsEnabled = Api.Bool(s.Json, "tts_enabled") ?? true;
                        if (enabled != ServerEnabled)
                        {
                            ServerEnabled = enabled;
                            Log.Write(enabled ? "turned on in Settings" : "turned off in Settings");
                            if (enabled) Resume(); else { StopEngine(); Phase = Phase.Off; }
                        }
                    }
                    if (v.Json != null) WhisperAvailable = Api.Bool(v.Json, "server", "groq", "available") ?? false;
                    Notify();
                });
            });
        }

        public void RefreshRecording()
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                ApiResult s = Api.Get("/capture/status", 5000);
                Post(() => { RecordingPaused = s.Json != null ? Api.Bool(s.Json, "paused") : null; Notify(); });
            });
        }

        public void SetRecording(bool paused)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                ApiResult r = Api.Post(paused ? "/capture/pause" : "/capture/resume", null, 8000);
                Post(() =>
                {
                    bool? p = r.Json != null ? Api.Bool(r.Json, "paused") : null;
                    if (p.HasValue)
                    {
                        RecordingPaused = p;
                        Log.Write(p.Value ? "recording paused from the tray" : "recording resumed from the tray");
                    }
                    else
                    {
                        Log.Write("couldn't " + (paused ? "pause" : "resume") + " recording: HTTP " + r.Status + " " + (r.Error ?? ""));
                        System.Media.SystemSounds.Hand.Play();
                    }
                    Notify();
                });
            });
        }

        public void Heartbeat()
        {
            string status = phase == Phase.Blocked ? "error" : phase == Phase.Off ? "paused" : "ok";
            var body = new Dictionary<string, object> {
                { "connector", "voice_agent" }, { "status", status },
                { "error", phase == Phase.Blocked ? Detail : null },
                { "setup_required", phase == Phase.Blocked },
                { "details", new Dictionary<string, object> {
                    { "phase", phase.ToString().ToLowerInvariant() }, { "platform", "windows" },
                    { "on_device", true }, { "recognizer", Recognizer != null ? Recognizer.Name : null },
                    { "whisper", WhisperAvailable }, { "paused_locally", PausedLocally },
                    { "pid", System.Diagnostics.Process.GetCurrentProcess().Id } } },
            };
            ThreadPool.QueueUserWorkItem(_ => Api.Post("/voice/agent/heartbeat", body, 3000));
        }

        // ---- --simulate (no microphone) ------------------------------------------

        public static int Simulate(string spoken, bool silent)
        {
            string cmd = Wake.Command(spoken);
            if (cmd == null) { Console.WriteLine("no wake phrase / command in \"" + spoken + "\""); return 1; }
            Console.WriteLine("[wake] command: " + cmd);
            var body = new Dictionary<string, object> { { "text", cmd }, { "source", "voice" } };
            ApiResult pre = Api.Post("/assistant/route", body, 5000);
            string progress = pre.Json != null ? Api.Str(pre.Json, "progress_speech") : null;
            if (!string.IsNullOrEmpty(progress)) Console.WriteLine("[speak] " + progress);
            ApiResult r = Api.Post("/assistant/message", body, 90000);
            string reply = r.Json != null ? Api.Str(r.Json, "reply") : null;
            if (reply == null) { Console.WriteLine("[error] HTTP " + r.Status + " " + r.Error); return 1; }
            Console.WriteLine("[reply] " + reply);
            if (!silent) using (var s = new SpeechSynthesizer()) { s.SetOutputToDefaultAudioDevice(); s.Speak(Api.Str(r.Json, "speech") ?? reply); }
            return 0;
        }

        /// --check: what this computer has, without opening the microphone for long.
        public static int Check()
        {
            int problems = 0;
            var recs = SpeechRecognitionEngine.InstalledRecognizers();
            Console.WriteLine("Speech recognizers: " + (recs.Count == 0 ? "none" : string.Join(", ", recs.Select(r => r.Name + " [" + r.Culture.Name + "]"))));
            RecognizerInfo pick = PickRecognizer();
            if (pick == null) { problems++; Console.WriteLine("  PROBLEM: no English recognizer. Add English (United States) with speech in Settings > Time & language."); }
            else
            {
                try
                {
                    using (var e = new SpeechRecognitionEngine(pick)) { e.SetInputToDefaultAudioDevice(); }
                    Console.WriteLine("Microphone: ok (default input device)");
                }
                catch (Exception ex) { problems++; Console.WriteLine("  PROBLEM: microphone: " + ex.Message); }
            }
            using (var s = new SpeechSynthesizer())
                Console.WriteLine("Voices: " + string.Join(", ", s.GetInstalledVoices().Where(x => x.Enabled).Select(x => x.VoiceInfo.Name)));
            ApiResult h = Api.Get("/health", 3000);
            Console.WriteLine("GraphMemOS at " + Api.Base + ": " + (h.Status == 200 ? "ok" : "not reachable (" + (h.Error ?? "HTTP " + h.Status) + ")"));
            if (h.Status != 200) problems++;
            ApiResult v = Api.Get("/voice/status", 3000);
            if (v.Json != null)
                Console.WriteLine("Groq Whisper for commands: " + ((Api.Bool(v.Json, "server", "groq", "available") ?? false) ? "on" : "off (" + Api.Str(v.Json, "server", "groq", "detail") + ")"));
            Console.WriteLine(problems == 0 ? "ready" : problems + " problem(s)");
            return problems == 0 ? 0 : 1;
        }
    }

    // ---- tray icon + floating panel -------------------------------------------

    public class Panel : Form
    {
        public readonly Label Title = new Label();
        public readonly Label Body = new Label();

        public Panel()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(28, 28, 32);
            Size = new Size(360, 96);
            Padding = new Padding(14, 10, 14, 10);
            Title.Dock = DockStyle.Top;
            Title.Height = 24;
            Title.ForeColor = Color.FromArgb(160, 200, 255);
            Title.Font = new Font("Segoe UI Semibold", 10f);
            Body.Dock = DockStyle.Fill;
            Body.ForeColor = Color.White;
            Body.Font = new Font("Segoe UI", 10f);
            Body.AutoEllipsis = true;
            Controls.Add(Body);
            Controls.Add(Title);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= 0x08000000 /* WS_EX_NOACTIVATE */ | 0x00000080 /* WS_EX_TOOLWINDOW */ | 0x00000008 /* WS_EX_TOPMOST */;
                return cp;
            }
        }

        public void PlaceBottomRight()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            Location = new Point(wa.Right - Width - 16, wa.Bottom - Height - 16);
        }
    }

    public class TrayApp : ApplicationContext
    {
        readonly Agent agent;
        readonly NotifyIcon tray = new NotifyIcon();
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly ToolStripMenuItem statusItem = new ToolStripMenuItem { Enabled = false };
        readonly ToolStripMenuItem listenItem, cancelItem, pauseItem, recordingItem;
        readonly Panel panel = new Panel();
        readonly System.Windows.Forms.Timer hideTimer = new System.Windows.Forms.Timer();
        readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
        Phase shownPhase = (Phase)(-1);

        public TrayApp()
        {
            agent = new Agent(SynchronizationContext.Current);
            listenItem = new ToolStripMenuItem("Listen now (no need to say \"Hi Gem\")", null, (s, e) => agent.ListenNow());
            cancelItem = new ToolStripMenuItem("Cancel / stop speaking", null, (s, e) => agent.Cancel());
            pauseItem = new ToolStripMenuItem("Pause listening", null, (s, e) => agent.Pause(!agent.PausedLocally));
            recordingItem = new ToolStripMenuItem("Pause GraphMemOS recording", null,
                (s, e) => agent.SetRecording(!(agent.RecordingPaused ?? false)));
            menu.Items.Add(statusItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(listenItem);
            menu.Items.Add(cancelItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(pauseItem);
            menu.Items.Add(recordingItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(new ToolStripMenuItem("Open dashboard", null, (s, e) => Open(Api.Base + "/app")));
            menu.Items.Add(new ToolStripMenuItem("Microphone privacy settings", null, (s, e) => Open("ms-settings:privacy-microphone")));
            menu.Items.Add(new ToolStripMenuItem("Quit GraphMemOS Voice", null, (s, e) => Quit()));
            menu.Opening += (s, e) => { agent.RefreshRecording(); Update(); };
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => agent.ListenNow();
            tray.Visible = true;
            hideTimer.Tick += (s, e) => { hideTimer.Stop(); panel.Hide(); };
            agent.Changed += Update;
            Update();
            agent.Start();
        }

        static void Open(string target)
        {
            try { System.Diagnostics.Process.Start(target); } catch (Exception e) { Log.Write("couldn't open " + target + ": " + e.Message); }
        }

        void Quit()
        {
            agent.StopEngine();
            tray.Visible = false;
            tray.Dispose();
            ExitThread();
        }

        Icon IconFor(Phase p, bool micOpen)
        {
            string key = p + "/" + micOpen;
            Icon cached;
            if (icons.TryGetValue(key, out cached)) return cached;
            Color c;
            switch (p)
            {
                case Phase.Capturing: c = Color.FromArgb(230, 60, 60); break;      // red: taking your command
                case Phase.Thinking: c = Color.FromArgb(240, 170, 40); break;
                case Phase.Speaking: c = Color.FromArgb(60, 140, 240); break;
                case Phase.Blocked: c = Color.FromArgb(150, 150, 150); break;
                case Phase.Off: c = Color.FromArgb(120, 120, 120); break;
                default: c = Color.FromArgb(70, 190, 120); break;                  // green: listening for "Hi Gem"
            }
            using (var bmp = new Bitmap(32, 32))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);
                    if (p == Phase.Off || p == Phase.Blocked)
                        using (var pen = new Pen(c, 4)) g.DrawEllipse(pen, 4, 4, 24, 24);
                    else
                        using (var b = new SolidBrush(c)) g.FillEllipse(b, 3, 3, 26, 26);
                    // three bars: a small waveform
                    using (var w = new SolidBrush(p == Phase.Off || p == Phase.Blocked ? c : Color.White))
                    {
                        g.FillRectangle(w, 10, 13, 3, 6);
                        g.FillRectangle(w, 15, 9, 3, 14);
                        g.FillRectangle(w, 20, 13, 3, 6);
                    }
                }
                Icon icon = Icon.FromHandle(bmp.GetHicon());
                icons[key] = icon;
                return icon;
            }
        }

        string StatusText()
        {
            switch (agent.Phase)
            {
                case Phase.Waiting: return "Listening for \"Hi Gem\" (microphone on)";
                case Phase.Capturing: return "Listening to your command...";
                case Phase.Thinking: return "Working on it...";
                case Phase.Speaking: return "Answering";
                case Phase.Blocked: return "Not listening: " + agent.Detail;
                default:
                    return agent.PausedLocally ? "Paused (microphone off)" : !agent.ServerEnabled
                        ? "Off in GraphMemOS Settings (microphone off)" : "Off (microphone off)";
            }
        }

        void Update()
        {
            Phase p = agent.Phase;
            string status = StatusText();
            tray.Icon = IconFor(p, agent.MicOpen);
            string tip = "GraphMemOS Voice: " + status;
            tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;     // NotifyIcon limit
            statusItem.Text = status.Length > 90 ? status.Substring(0, 90) + "..." : status;
            listenItem.Enabled = agent.MicOpen && (p == Phase.Waiting || p == Phase.Capturing);
            cancelItem.Enabled = p == Phase.Capturing || p == Phase.Thinking || p == Phase.Speaking;
            pauseItem.Text = agent.PausedLocally ? "Resume listening" : "Pause listening (turns the microphone off)";
            recordingItem.Enabled = agent.RecordingPaused.HasValue;
            recordingItem.Text = agent.RecordingPaused == true ? "Resume GraphMemOS recording" : "Pause GraphMemOS recording";

            bool active = p == Phase.Capturing || p == Phase.Thinking || p == Phase.Speaking;
            if (active)
            {
                hideTimer.Stop();
                panel.Title.Text = p == Phase.Capturing ? "Listening... (right-click the tray icon to cancel)"
                    : p == Phase.Thinking ? "Working on it..." : "Gem";
                panel.Body.Text = p == Phase.Speaking || (p == Phase.Thinking && agent.LastReply.Length > 0)
                    ? agent.LastReply
                    : (agent.Command.Length > 0 ? "\u201C" + agent.Command + "\u201D" : "Say your command");
                if (!panel.Visible) { panel.PlaceBottomRight(); panel.Show(); }
            }
            else if (panel.Visible && shownPhase != p)
            {
                if (agent.LastReply.Length > 0) { panel.Title.Text = "Gem"; panel.Body.Text = agent.LastReply; }
                hideTimer.Interval = agent.LastReply.Length > 0 ? 6000 : 800;
                hideTimer.Start();
            }
            shownPhase = p;
        }
    }

    public static class Program
    {
        public static int Main(string[] args, string dataDir)
        {
            string url = Environment.GetEnvironmentVariable("GRAPHMEMOS_API_URL");
            if (!string.IsNullOrEmpty(url)) Api.Base = url.TrimEnd('/');
            Directory.CreateDirectory(System.IO.Path.Combine(dataDir, "logs"));
            Prefs.Dir = dataDir;
            Log.FilePath = System.IO.Path.Combine(dataDir, "logs", "voice-agent.log");

            string mode = args.Length > 0 ? args[0] : "";
            if (mode == "--selftest") return Wake.SelfTest();
            if (mode == "--check") return Agent.Check();
            if (mode == "--simulate")
                return Agent.Simulate(args.Length > 1 ? args[1] : "", args.Contains("--silent"));

            bool created;
            using (var mutex = new Mutex(true, "Local\\GraphMemOSVoice", out created))
            {
                if (!created) { Console.WriteLine("GraphMemOS Voice is already running (see the tray)."); return 0; }
                Log.Write("GraphMemOS Voice for Windows started (API " + Api.Base + ")");
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
                Application.Run(new TrayApp());
                Log.Write("GraphMemOS Voice stopped");
            }
            return 0;
        }
    }
}
