<a href="https://pollinations.ai/?ref=badge"><img src="https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg" alt="Made with pollinations.ai" width="180"></a>

# Pollinations Voice Coach

A browser-only practice room for **speaking and singing**. Record yourself, watch your pitch on a live scope,
get a transcript, and receive concrete coaching from Pollinations models.

**Visitors do not need to create an API key** — the app signs in with the Pollinations OAuth device flow and every
call is billed to the visitor's own Pollinations balance.

Live demo: <https://1715404020.github.io/pollinations-voice-coach/>

## What it does

- **Speak mode** — pick a tongue twister, record yourself, and get a transcript, a word-match score, your words per
  minute and a pronunciation/fluency coaching note.
- **No microphone? Upload a clip** — drop in an existing audio file (mp3, m4a, ogg, webm, wav). The browser converts
  it to PCM WAV before transcription, so the full feedback pipeline works without a live recording.
- **Sing mode** — choose a reference note, sing it, and the scope shows how many cents you drift from the target,
  how much of the take stayed inside ±25 cents and how steady the pitch was.
- **Live pitch scope** — autocorrelation pitch detection runs in the browser (`AnalyserNode` + normalized
  autocorrelation); no audio is needed for the pitch analysis itself.
- **Hear the drill** — the target sentence is read out loud with Pollinations TTS so you can copy the rhythm.
- **Read the feedback aloud** — the coaching note can be spoken back to you.
- Transcription auto-detects the language (`microsoft/mai-transcribe-2` rejects an explicit language field); the
  language selector is only a hint for the coaching note.

## Models used

| Job | Model | Endpoint | `paid_only` |
| --- | --- | --- | --- |
| Transcription | `microsoft/mai-transcribe-2` | `POST /v1/audio/transcriptions` | `false` |
| Coaching text | `community/YoannDev90/vercel-nemotron-3.5-lightning:free` | `POST /v1/chat/completions` | `false` |
| Read-aloud | `openai/tts-1` | `POST /v1/audio/speech` | `false` |

The coaching model is a free community model, so the written feedback does not spend balance. Transcription and
read-aloud are billed to whoever presses the button.

## How the sign-in works

1. Click **Sign in with Pollinations**.
2. The app asks `enter.pollinations.ai` for a device code and shows it on the page.
3. Approve the code in the browser tab that opens.
4. The page polls for the token, stores it in `localStorage` and shows your balance.

The token is a normal Pollinations API token; it is sent as `Authorization: Bearer …` to `gen.pollinations.ai` only.
A browser can call the API directly, so there is no backend and no key in the repository.

## Privacy

Audio is recorded locally in the browser and uploaded only to `https://gen.pollinations.ai/v1/audio/transcriptions`
when you press **Transcribe & get feedback**. Nothing is stored on a server by this app — the recording lives in the
page and disappears when you reload.

## Run it locally

```bash
python -m http.server 8080
# then open http://localhost:8080
```

Any static file server works. The microphone and `getUserMedia` need a secure context, so use `localhost` or HTTPS.
The upload field works on plain HTTP too.

## Repository layout

```text
index.html    markup and layout
styles.css    dark theme, responsive two-column workbench
app.js        device flow, pitch detection, scope drawing, transcription, coaching
examples/     screenshot used for the app directory entry
```

## License

MIT — see [LICENSE](LICENSE).
