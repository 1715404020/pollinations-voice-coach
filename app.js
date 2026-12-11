// Pollinations Voice Coach — practise speaking or singing, billed to the visitor's own balance.
const GEN = "https://gen.pollinations.ai";
const ENTER = "https://enter.pollinations.ai";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const ASR_MODEL = "microsoft/mai-transcribe-2";
const TTS_MODEL = "openai/tts-1";
const COACH_MODEL = "community/YoannDev90/vercel-nemotron-3.5-lightning:free";
const TOKEN_KEY = "pollinations.voice.token";

const NOTES = [
    ["C3", 130.81],
    ["D3", 146.83],
    ["E3", 164.81],
    ["F3", 174.61],
    ["G3", 196.0],
    ["A3", 220.0],
    ["B3", 246.94],
    ["C4", 261.63],
    ["D4", 293.66],
    ["E4", 329.63],
    ["F4", 349.23],
    ["G4", 392.0],
    ["A4", 440.0],
    ["B4", 493.88],
    ["C5", 523.25],
];

const DRILLS = [
    "The quick brown fox jumps over the lazy dog.",
    "She sells seashells by the seashore.",
    "Red leather, yellow leather.",
    "How much wood would a woodchuck chuck?",
    "Peter Piper picked a peck of pickled peppers.",
    "Six slippery snails slid slowly seaward.",
    "Unique New York, unique New York.",
    "The thirty-three thieves thought they thrilled the throne.",
];

const state = {
    token: localStorage.getItem(TOKEN_KEY) || "",
    mode: "speak",
    stream: null,
    ctx: null,
    analyser: null,
    source: null,
    recorder: null,
    chunks: [],
    blob: null,
    recording: false,
    startedAt: 0,
    durationMs: 0,
    trace: [],
    lastCents: null,
    raf: null,
    busy: false,
    targetHz: 261.63,
};

const el = (id) => document.getElementById(id);

function status(id, text, tone = "") {
    const node = el(id);
    node.textContent = text;
    node.className = tone ? `status ${tone}` : "status";
}

const HTML_AMP = String.fromCharCode(38);
const HTML_LT = String.fromCharCode(60);
const HTML_GT = String.fromCharCode(62);

function escapeHtml(text) {
    return String(text || "")
        .split(HTML_AMP)
        .join(`${HTML_AMP}amp;`)
        .split(HTML_LT)
        .join(`${HTML_LT}lt;`)
        .split(HTML_GT)
        .join(`${HTML_GT}gt;`);
}

async function errorText(response) {
    const body = await response.text();
    try {
        const parsed = JSON.parse(body);
        return (
            parsed.error?.message ||
            parsed.error_description ||
            parsed.error ||
            parsed.message ||
            body
        );
    } catch {
        return body.slice(0, 200) || response.statusText;
    }
}

// ---------------------------------------------------------------- sign in

async function signIn() {
    el("signin-button").disabled = true;
    status("signin-status", "Requesting a device code…");
    try {
        const response = await fetch(`${ENTER}/api/device/code`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope: "generate profile usage" }),
        });
        if (!response.ok) throw new Error(await errorText(response));
        const device = await response.json();

        el("code-box").hidden = false;
        el("user-code").textContent = device.user_code;
        el("verify-link").href = device.verification_uri_complete || device.verification_uri;
        status(
            "signin-status",
            "Approve the code in the Pollinations tab. This page waits for you.",
        );

        let interval = (device.interval || 5) * 1000;
        for (;;) {
            await new Promise((resolve) => setTimeout(resolve, interval));
            const tokenResponse = await fetch(`${ENTER}/api/device/token`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    grant_type: DEVICE_GRANT,
                    device_code: device.device_code,
                }),
            });
            if (tokenResponse.ok) {
                const token = await tokenResponse.json();
                state.token = token.access_token;
                localStorage.setItem(TOKEN_KEY, token.access_token);
                status("signin-status", "Signed in.", "ok");
                el("code-box").hidden = true;
                el("signin-button").disabled = false;
                await onSignedIn();
                return;
            }
            const problem = await tokenResponse.json().catch(() => ({}));
            if (problem.error === "authorization_pending") continue;
            if (problem.error === "slow_down") {
                interval += 5000;
                continue;
            }
            throw new Error(problem.error_description || problem.error || "sign-in failed");
        }
    } catch (error) {
        status("signin-status", error.message, "error");
        el("signin-button").disabled = false;
    }
}

async function onSignedIn() {
    el("signin-card").hidden = true;
    el("record-button").disabled = false;
    status(
        "record-status",
        "Ready. Press Record — your own balance pays for each call.",
        "ok",
    );
    await refreshBalance();
}

function sessionExpired() {
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    el("signin-card").hidden = false;
    el("record-button").disabled = true;
    status("signin-status", "That saved sign-in expired. Sign in again.", "error");
}

async function refreshBalance() {
    try {
        const response = await fetch(`${GEN}/account/balance`, {
            headers: { Authorization: `Bearer ${state.token}` },
        });
        if (response.status === 401) {
            sessionExpired();
            return;
        }
        if (!response.ok) throw new Error(await errorText(response));
        const balance = await response.json();
        const total = Number(
            balance.balance ??
                balance.accountBalance?.total ??
                balance.total ??
                balance.tier ??
                0,
        );
        el("balance-chip").textContent = `balance $${total.toFixed(2)}`;
    } catch {
        el("balance-chip").textContent = "balance —";
    }
}

// ---------------------------------------------------------------- pitch

function detectPitch(buffer, sampleRate) {
    const size = buffer.length;
    let energy = 0;
    for (let i = 0; i < size; i++) energy += buffer[i] * buffer[i];
    const rms = Math.sqrt(energy / size);
    if (rms < 0.012) return null;

    const minLag = Math.max(2, Math.floor(sampleRate / 1000));
    const maxLag = Math.min(size - 2, Math.floor(sampleRate / 70));
    let bestLag = -1;
    let bestValue = 0;
    const corr = new Float32Array(maxLag + 2);
    for (let lag = minLag; lag <= maxLag; lag++) {
        let sum = 0;
        for (let i = 0; i < size - lag; i++) sum += buffer[i] * buffer[i + lag];
        const value = sum / (size - lag);
        corr[lag] = value;
        if (value > bestValue) {
            bestValue = value;
            bestLag = lag;
        }
    }
    if (bestLag < 0 || bestValue <= 0) return null;

    const y0 = corr[bestLag - 1] ?? bestValue;
    const y1 = corr[bestLag];
    const y2 = corr[bestLag + 1] ?? bestValue;
    const denominator = 2 * (2 * y1 - y0 - y2);
    const shift = denominator ? (y2 - y0) / denominator : 0;
    const lag = bestLag + shift;
    const hz = sampleRate / lag;
    if (!Number.isFinite(hz) || hz < 70 || hz > 1000) return null;
    const clarity = bestValue / (energy / size);
    if (clarity < 0.32) return null;
    return hz;
}

function pitchStats() {
    const cents = state.trace.map((p) => p.cents).filter((c) => Number.isFinite(c));
    if (cents.length < 3) return null;
    const inTune = cents.filter((c) => Math.abs(c) <= 25).length / cents.length;
    const meanAbs = cents.reduce((sum, c) => sum + Math.abs(c), 0) / cents.length;
    const mean = cents.reduce((sum, c) => sum + c, 0) / cents.length;
    const variance = cents.reduce((sum, c) => sum + (c - mean) ** 2, 0) / cents.length;
    return { inTune, meanAbs, std: Math.sqrt(variance), frames: cents.length };
}

function drawScope() {
    const canvas = el("scope");
    const ctx = canvas.getContext("2d");
    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#070b14";
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = "#1c2740";
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
        const y = (height / 6) * i;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
    }

    const singing = state.mode === "sing";
    const toY = (cents) => height / 2 - (cents / 100) * (height / 2 - 12);
    if (singing) {
        ctx.fillStyle = "rgba(34, 211, 238, 0.12)";
        ctx.fillRect(0, toY(25), width, toY(-25) - toY(25));
        ctx.strokeStyle = "#22d3ee";
        ctx.beginPath();
        ctx.moveTo(0, toY(0));
        ctx.lineTo(width, toY(0));
        ctx.stroke();
    }

    const trace = state.trace;
    if (trace.length > 1) {
        const last = trace[trace.length - 1].t;
        const windowSeconds = 12;
        ctx.lineWidth = 2.5;
        ctx.lineJoin = "round";
        trace.forEach((point, index) => {
            const x = width - ((last - point.t) / windowSeconds) * width;
            if (x < -10) return;
            const y = singing
                ? toY(Math.max(-100, Math.min(100, point.cents)))
                : height - 14 - ((point.hz - 80) / 720) * (height - 28);
            const color = singing
                ? Math.abs(point.cents) <= 25
                    ? "#34d399"
                    : Math.abs(point.cents) <= 50
                      ? "#fbbf24"
                      : "#f87171"
                : "#22d3ee";
            ctx.strokeStyle = color;
            ctx.beginPath();
            if (index === 0 || x < 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
            ctx.stroke();
        });
    }
}

// ---------------------------------------------------------------- recording

async function startRecording() {
    if (state.busy || state.recording) return;
    status("record-status", "Asking for the microphone…");
    try {
        state.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
        });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        state.ctx = new AudioCtx();
        await state.ctx.resume();
        const analyser = state.ctx.createAnalyser();
        analyser.fftSize = 2048;
        state.source = state.ctx.createMediaStreamSource(state.stream);
        state.source.connect(analyser);
        state.analyser = analyser;

        const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
        state.recorder = new MediaRecorder(
            state.stream,
            mime ? { mimeType: mime } : undefined,
        );
        state.chunks = [];
        state.recorder.ondataavailable = (event) => {
            if (event.data && event.data.size) state.chunks.push(event.data);
        };
        state.recorder.onstop = onRecordingStopped;
        state.recorder.start();

        state.trace = [];
        state.lastCents = null;
        state.recording = true;
        state.startedAt = performance.now();
        el("record-button").textContent = "Stop";
        el("record-button").classList.add("recording");
        el("cents").textContent = "—";
        status("record-status", "Recording — sing or speak, then press Stop.");
        drawScope();
        loop();
    } catch (error) {
        status("record-status", `Microphone unavailable (${error.message}).`, "error");
    }
}

function loop() {
    if (!state.recording || !state.analyser) return;
    const analyser = state.analyser;
    const buffer = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buffer);
    const hz = detectPitch(buffer, state.ctx.sampleRate);
    const seconds = (performance.now() - state.startedAt) / 1000;
    if (hz) {
        const cents = 1200 * Math.log2(hz / state.targetHz);
        state.lastCents = cents;
        state.trace.push({ t: seconds, hz, cents });
        el("cents").textContent = `${cents > 0 ? "+" : ""}${cents.toFixed(0)}`;
    }
    drawScope();
    state.raf = requestAnimationFrame(loop);
}

function stopRecording() {
    if (!state.recording) return;
    state.recording = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    if (state.recorder && state.recorder.state !== "inactive") state.recorder.stop();
    el("record-button").textContent = "Record";
    el("record-button").classList.remove("recording");
    status("record-status", "Finishing the recording…");
}

function onRecordingStopped() {
    state.durationMs = performance.now() - state.startedAt;
    const type = state.chunks[0]?.type || "audio/webm";
    state.blob = new Blob(state.chunks, { type });
    state.stream?.getTracks().forEach((track) => track.stop());
    const audio = el("recording-audio");
    audio.src = URL.createObjectURL(state.blob);
    audio.hidden = false;
    el("feedback-button").disabled = false;
    status(
        "record-status",
        `Recorded ${(state.durationMs / 1000).toFixed(1)}s. Now ask for feedback.`,
        "ok",
    );
    drawScope();
}

// ---------------------------------------------------------------- uploaded clips

function audioDuration(audio) {
    return new Promise((resolve) => {
        const finish = () => {
            audio.removeEventListener("loadedmetadata", finish);
            resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
        };
        if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
            resolve(audio.duration);
            return;
        }
        audio.addEventListener("loadedmetadata", finish);
        setTimeout(finish, 5000);
    });
}

async function loadAudioFile(file) {
    if (!file) return;
    if (!state.token) {
        status("record-status", "Sign in first to upload a clip.", "error");
        return;
    }
    status("record-status", `Loading ${file.name}…`);
    try {
        const audio = el("recording-audio");
        audio.src = URL.createObjectURL(file);
        audio.hidden = false;
        const duration = await audioDuration(audio);
        state.blob = file;
        state.durationMs = Math.round(duration * 1000);
        state.trace = [];
        state.lastCents = null;
        el("cents").textContent = "—";
        el("feedback-button").disabled = false;
        status(
            "record-status",
            duration
                ? `Loaded ${file.name} (${duration.toFixed(1)}s). Now ask for feedback.`
                : `Loaded ${file.name}. Now ask for feedback.`,
            "ok",
        );
        drawScope();
    } catch (error) {
        status("record-status", `Could not read that file (${error.message}).`, "error");
    }
}

// ---------------------------------------------------------------- feedback

function normalizeWords(text) {
    return String(text || "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter(Boolean);
}

function wordSimilarity(a, b) {
    const left = normalizeWords(a);
    const right = normalizeWords(b);
    if (!left.length && !right.length) return 1;
    if (!left.length || !right.length) return 0;
    const rows = left.length + 1;
    const cols = right.length + 1;
    const table = Array.from({ length: rows }, () => new Array(cols).fill(0));
    for (let i = 0; i < rows; i++) table[i][0] = i;
    for (let j = 0; j < cols; j++) table[0][j] = j;
    for (let i = 1; i < rows; i++) {
        for (let j = 1; j < cols; j++) {
            const cost = left[i - 1] === right[j - 1] ? 0 : 1;
            table[i][j] = Math.min(
                table[i - 1][j] + 1,
                table[i][j - 1] + 1,
                table[i - 1][j - 1] + cost,
            );
        }
    }
    const distance = table[left.length][right.length];
    return Math.max(0, 1 - distance / Math.max(left.length, right.length));
}

function buildCoachPrompt(transcript, target, stats, wpm, language) {
    const singing = state.mode === "sing";
    const system =
        "You are a precise voice coach. Reply with plain text and exactly these four lines, nothing else:\n" +
        "SCORE: <integer 0-100>\n" +
        "STRENGTHS: <one short sentence>\n" +
        "FOCUS: <one short sentence>\n" +
        "EXERCISE: <one short drill sentence>";
    const pitchLine = stats
        ? `Pitch data: ${stats.frames} voiced frames, mean deviation ${stats.meanAbs.toFixed(0)} cents, ` +
          `${Math.round(stats.inTune * 100)}% of frames within 25 cents, stability ${stats.std.toFixed(0)} cents.`
        : "Pitch data: no reliable pitch was detected.";
    const user = singing
        ? `The user practised singing the reference note ${el("note").selectedOptions[0].text} ` +
          `(${state.targetHz.toFixed(1)} Hz).\n${pitchLine}\nWords heard: "${transcript || "(none)"}"\n` +
          "Give a singing score and one concrete pitch drill."
        : `Target sentence: "${target}"\nThe user said: "${transcript}"\n` +
          `Speech rate: ${wpm.toFixed(0)} words per minute, language ${language}.\n` +
          "Give a speaking score and one concrete pronunciation drill.";
    return { system, user };
}

function parseCoach(text) {
    const out = { score: null, strengths: "", focus: "", exercise: "", raw: text.trim() };
    for (const rawLine of text.split(/\r?\n/)) {
        // Models sometimes write "Score 78/100" or "**Focus:** ..." instead of "SCORE: 78".
        const line = rawLine.replace(/^\s*[*_#>\-\s]+/, "").trim();
        const match = line.match(/^(SCORE|STRENGTHS|FOCUS|EXERCISE)\b\s*[:\-–—]?\s*(.*)$/i);
        if (!match) continue;
        const key = match[1].toLowerCase();
        const value = match[2].trim();
        if (key === "score") {
            const number = parseInt(value, 10);
            if (Number.isFinite(number)) out.score = Math.max(0, Math.min(100, number));
        } else if (key === "strengths") out.strengths = value.replace(/^\**\s*/, "");
        else if (key === "focus") out.focus = value;
        else if (key === "exercise") out.exercise = value;
    }
    return out;
}

function renderCoach(coach) {
    const parts = [];
    if (coach.score !== null) parts.push(`<b>Score</b> ${coach.score}/100`);
    if (coach.strengths) parts.push(`<b>Strengths</b> ${escapeHtml(coach.strengths)}`);
    if (coach.focus) parts.push(`<b>Focus</b> ${escapeHtml(coach.focus)}`);
    if (coach.exercise) parts.push(`<b>Exercise</b> ${escapeHtml(coach.exercise)}`);
    if (!parts.length) parts.push(escapeHtml(coach.raw));
    el("answer").innerHTML = parts.join("\n");
}

async function toWavBlob(blob) {
    // Browsers record audio/webm (Opus); the transcription models want PCM WAV.
    const bytes = await blob.arrayBuffer();
    const ctx = state.ctx || new (window.AudioContext || window.webkitAudioContext)();
    const buffer = await ctx.decodeAudioData(bytes);
    const channels = Math.min(buffer.numberOfChannels || 1, 1);
    const length = buffer.length;
    const sampleRate = buffer.sampleRate;
    const mono = new Float32Array(length);
    for (let c = 0; c < channels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < length; i++) mono[i] += data[i] / channels;
    }
    const pcm = new Int16Array(length);
    for (let i = 0; i < length; i++) {
        const sample = Math.max(-1, Math.min(1, mono[i]));
        pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    const header = new ArrayBuffer(44);
    const view = new DataView(header);
    const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + pcm.length * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, pcm.length * 2, true);
    return new Blob([header, pcm.buffer], { type: "audio/wav" });
}

async function getFeedback() {
    if (state.busy || !state.blob) return;
    state.busy = true;
    el("feedback-button").disabled = true;
    el("result").hidden = false;
    status("feedback-status", "Transcribing your recording…");
    try {
        const form = new FormData();
        let upload = state.blob;
        const sourceExt = (state.blob.type || "audio/webm").split("/")[1]?.split(";")[0];
        let uploadName = `recording.${sourceExt || "webm"}`;
        try {
            upload = await toWavBlob(state.blob);
            uploadName = "recording.wav";
        } catch (error) {
            status("feedback-status", "Converting the recording failed — sending it as-is.");
        }
        form.append("file", upload, uploadName);
        form.append("model", ASR_MODEL);
        form.append("response_format", "json");
        // microsoft/mai-transcribe-2 detects the language itself and rejects a language field.
        const response = await fetch(`${GEN}/v1/audio/transcriptions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${state.token}` },
            body: form,
        });
        if (response.status === 401) {
            sessionExpired();
            return;
        }
        if (!response.ok) throw new Error(await errorText(response));
        const data = await response.json();
        const transcript = String(data.text || "").trim();
        const target = el("target").value.trim();
        const stats = pitchStats();
        const minutes = Math.max(state.durationMs / 60000, 1 / 60);
        const wpm = normalizeWords(transcript).length / minutes;

        status("feedback-status", "Writing your feedback…");
        const prompt = buildCoachPrompt(
            transcript,
            target,
            stats,
            wpm,
            el("language").value,
        );
        const coach = await coachReply(prompt);
        renderCoach(coach);

        el("transcript").textContent = transcript
            ? `You said: “${transcript}”`
            : "No words were recognised in that recording.";
        const singing = state.mode === "sing";
        const match = wordSimilarity(target, transcript);
        el("score-match").textContent = singing
            ? `${Math.round((stats?.inTune || 0) * 100)}%`
            : `${Math.round(match * 100)}%`;
        el("label-match").textContent = singing ? "in tune" : "match";
        el("score-pitch").textContent = stats
            ? `${stats.std.toFixed(0)}¢`
            : "—";
        el("label-pitch").textContent = singing ? "steady" : "spread";
        el("score-rate").textContent = singing
            ? `${(state.durationMs / 1000).toFixed(1)}s`
            : `${wpm.toFixed(0)}`;
        el("label-rate").textContent = singing ? "length" : "wpm";
        el("speak-feedback").disabled = false;
        status("feedback-status", "Feedback ready.", "ok");
    } catch (error) {
        status("feedback-status", error.message, "error");
    } finally {
        state.busy = false;
        el("feedback-button").disabled = false;
    }
}

async function coachReply(prompt) {
    const attempts = [
        { reasoning_effort: "none", max_tokens: 1200 },
        { reasoning_effort: "low", max_tokens: 2400 },
    ];
    let lastError = "coach failed";
    for (const attempt of attempts) {
        const response = await fetch(`${GEN}/v1/chat/completions`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${state.token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model: COACH_MODEL,
                messages: [
                    { role: "system", content: prompt.system },
                    { role: "user", content: prompt.user },
                ],
                temperature: 0.3,
                ...attempt,
            }),
        });
        if (response.status === 401) {
            sessionExpired();
            throw new Error("Session expired — sign in again.");
        }
        if (!response.ok) {
            lastError = await errorText(response);
            continue;
        }
        const data = await response.json();
        const content =
            data.choices?.[0]?.message?.content ||
            data.choices?.[0]?.text ||
            "";
        if (content && content.trim()) return parseCoach(content);
        lastError = "The coach returned an empty answer.";
    }
    throw new Error(lastError);
}

async function speak(text) {
    if (!text) return;
    try {
        const response = await fetch(`${GEN}/v1/audio/speech`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${state.token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                model: TTS_MODEL,
                input: String(text).slice(0, 1200),
                voice: "alloy",
            }),
        });
        if (response.status === 401) {
            sessionExpired();
            return;
        }
        if (!response.ok) throw new Error(await errorText(response));
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        await audio.play();
    } catch (error) {
        status("feedback-status", error.message, "error");
    }
}

// ---------------------------------------------------------------- wiring

function setMode(mode) {
    state.mode = mode;
    el("tab-speak").classList.toggle("active", mode === "speak");
    el("tab-sing").classList.toggle("active", mode === "sing");
    el("note-wrap").hidden = mode !== "sing";
    el("scope-hint").textContent =
        mode === "sing"
            ? "Record a note and the scope shows how far you are from the reference note."
            : "Start recording and the scope draws your live pitch contour.";
    drawScope();
}

function init() {
    const noteSelect = el("note");
    for (const [name, hz] of NOTES) {
        const option = document.createElement("option");
        option.value = String(hz);
        option.textContent = `${name} · ${hz.toFixed(1)} Hz`;
        noteSelect.appendChild(option);
    }
    noteSelect.value = String(state.targetHz);
    noteSelect.addEventListener("change", () => {
        state.targetHz = Number(noteSelect.value);
        drawScope();
    });

    el("tab-speak").addEventListener("click", () => setMode("speak"));
    el("tab-sing").addEventListener("click", () => setMode("sing"));
    el("signin-button").addEventListener("click", signIn);
    el("record-button").addEventListener("click", () => {
        if (state.recording) stopRecording();
        else startRecording();
    });
    el("feedback-button").addEventListener("click", getFeedback);
    el("audio-file").addEventListener("change", (event) => {
        loadAudioFile(event.target.files?.[0]);
    });
    el("play-target").addEventListener("click", () => {
        if (!state.token) {
            status("signin-status", "Sign in first to hear the drill.", "error");
            return;
        }
        speak(el("target").value.trim());
    });
    el("new-target").addEventListener("click", () => {
        const current = el("target").value.trim();
        const index = DRILLS.indexOf(current);
        const next = DRILLS[(index + 1 + DRILLS.length) % DRILLS.length];
        el("target").value = next;
    });
    el("speak-feedback").addEventListener("click", () => {
        const text = el("answer").textContent.trim();
        speak(text || "Keep practising — small steps every day.");
    });

    drawScope();
    if (state.token) {
        el("signin-card").hidden = true;
        el("record-button").disabled = false;
        status("record-status", "Signed in. Press Record to start.", "ok");
        refreshBalance();
    }
}

init();
