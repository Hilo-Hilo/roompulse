# Transcription And Speaker Tracking

RoomPulse supports deterministic demo transcript mode and optional local mic
transcription.

## Demo transcript mode

Demo mode is always available from the room display. It adds transcript lines
with selectable `Speaker N` labels and is enough to test the heartbeat,
participation, agenda, and review flows.

## Mic mode

Mic mode streams browser audio to a local WebSocket service:

```bash
npm run transcription
```

Default endpoint:

```text
ws://127.0.0.1:8765/ws
```

The browser audio client captures microphone input, downsamples to 16 kHz mono
PCM through an anti-aliasing windowed-sinc filter, and streams it to the service. The service selects ElevenLabs Scribe v3
Live when `ELEVENLABS_API_KEY` is set. Otherwise it runs `faster-whisper` and
assigns each speech window to a local `Speaker N` cluster.

## ElevenLabs live transcription

Add `ELEVENLABS_API_KEY` to `.env.local` at the project root, or export it in
the shell that starts the service. Then run `npm run transcription`. The
Python service sends room audio to ElevenLabs and keeps the API key on the
server. Scribe supplies draft text and returns final word-level speaker
labels. RoomPulse groups the words into speaker turns and updates past labels
when Scribe merges them. Text with unresolved labels stays in the transcript
and does not count toward participation.

If ElevenLabs cannot connect or the stream fails, the service switches to local
Whisper. New audio continues locally. A connection failure can leave a gap in
the unconfirmed audio, and local speaker numbering continues with a new group.
The health endpoint reports the configured engine. The mic status shows the
engine in use and any switch to local Whisper.

If `NEXT_PUBLIC_ROOMPULSE_TRANSCRIPTION_WS` points to a local WebSocket URL
with a custom port, `npm run transcription` uses that port. An explicit
`--port` still takes precedence. For example, to start a separate local
instance on port 8766, run `npm run transcription -- --port 8766`.

Health check:

```bash
curl http://127.0.0.1:8765/health
```

## Lighter local runs

The default Whisper model is `small.en`. Use `tiny.en` for a faster CPU smoke:

```bash
ROOMPULSE_WHISPER_MODEL=tiny.en npm run transcription
```

Useful tuning variables:

```bash
ROOMPULSE_WHISPER_MODEL=small.en
ROOMPULSE_WHISPER_DEVICE=cpu
ROOMPULSE_WHISPER_COMPUTE_TYPE=int8
ROOMPULSE_WHISPER_LANGUAGE=en
ROOMPULSE_WHISPER_BEAM_SIZE=5
ROOMPULSE_WHISPER_BEST_OF=5
ROOMPULSE_SPEAKER_DISTANCE_THRESHOLD=0.14
ROOMPULSE_SPEAKER_MAX_CLUSTERS=12
```

## Optional neural speaker embeddings

The built-in DSP speaker embedder is dependency-light. For stronger recurring
voice separation, install optional speaker backends:

```bash
cd services/transcription
uv sync --extra speaker
ROOMPULSE_SPEAKER_EMBEDDING_BACKEND=speechbrain uv run uvicorn server:app --host 127.0.0.1 --port 8765
```

Other supported explicit backends include `pyannote`, `resemblyzer`, `nemo`,
and `wespeaker`. See `services/transcription/README.md` for the full backend
matrix and environment variables.

## Limitations

Speaker labels are not biometric identity. They are recurring voice-pattern
clusters. Labels can be wrong when:

- multiple people speak at once
- the microphone is far from the room
- background noise dominates a speech window
- two voices are similar
- a person speaks too briefly to form a stable cluster

RoomPulse compares expected participant count with observed `Speaker N` clusters
for participation reminders. It does not claim that a named person has or has
not spoken unless a future calibration flow maps a speaker cluster to a person.
