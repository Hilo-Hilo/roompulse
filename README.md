# RoomPulse

RoomPulse is an AI facilitator for in-person meetings. A shared screen shows the
live transcript, agenda progress, and how many participants have spoken. At
regular intervals, RoomPulse reviews what changed and can show a short prompt
while the group still has time to act. For example, it can invite another voice
into the conversation or bring an unresolved decision back into view.

![RoomPulse meeting screen with a scripted transcript, live review, participation reminder, and floating demo controls](docs/assets/roompulse-meeting.jpg)

## Try the scripted demo

You need Node.js 24 or later. The demo uses a prepared transcript and local
facilitation, so it runs without a microphone, transcription service, or API keys.

```bash
npm ci
npm run demo
```

1. Open [localhost:3000](http://localhost:3000) and select **Launch demo**.
2. Select **Next line** to advance the conversation, or select **Auto** and
   choose a **Playback speed** from 1× to 10×.
3. Drag the **Demo controls** header to move the panel. With the header focused,
   use the arrow keys to move it or **Home** to return it to its starting position.
   Scripted sessions hide the microphone controls.
4. Watch the 15-second heartbeat update the review. When the script reaches the
   participation checkpoint, it waits for the room reminder before the next
   speaker joins. Select **Run heartbeat** to review the latest lines immediately.
5. Select **End & review** to open the saved review. You can copy the review or
   export the transcript as a text file.

[Watch the original hackathon demo](https://www.youtube.com/watch?v=lTGDQraXotw)

## What the room sees

| Area | What you can do |
| --- | --- |
| Meeting setup | Set the goal, context, agenda, expected participant count, and heartbeat interval. |
| Transcript | Follow live speech or scripted lines with anonymous speaker labels. |
| Live review | Track open decisions, risks, and action items. Review versions let you see what changed across heartbeats. |
| Agenda and participation | Check agenda progress and see how many expected speakers have been heard. |
| Saved review | Reopen the meeting from the dashboard and copy or export what was captured. |

![Saved RoomPulse meeting review with transcript and export controls](docs/assets/roompulse-saved-review.jpg)

## Run a live meeting

Start the web app with `npm run dev`. Select **New meeting**, enter the meeting
context, and start the session. For microphone input, install Python 3.11 or
later and `uv`, then run the transcription service in a second terminal.

```bash
npm run transcription
```

Allow microphone access when the browser asks. The browser needs localhost or
another secure context. With `ELEVENLABS_API_KEY` in `.env.local`, the service
can use ElevenLabs Scribe v3 Live for transcription and speaker labels. The
service uses local Whisper when ElevenLabs is unavailable or unconfigured. The
first local run can download a model. Use
`ROOMPULSE_WHISPER_MODEL=tiny.en npm run transcription` for a smaller model.
[Transcription setup](docs/transcription.md)

Speaker labels are approximate. Overlapping speech, room noise, and similar
voices can affect the count. RoomPulse compares the number of speakers heard
with the expected number of participants.

## How it works

With Jev and Gemini configured, RoomPulse uses two AI steps in a live meeting.
**Jev decides whether the new speech needs a review. Google Gemini 4 Hydrogen
does the review.** Pi is the server-side agent harness that gives Gemini the
meeting context and tools.
OpenRouter provides access to both models.

```mermaid
flowchart TD
    A["Room audio"] --> B["ElevenLabs Scribe or local Whisper"]
    B --> C["Transcript and speaker labels"]
    C --> D["Heartbeat checks new speech and meeting state"]
    D -->|"New speech, Jev gate enabled"| E{"Jev: does the review need an update?"}
    E -->|"Clearly routine"| F["Defer AI review"]
    E -->|"Material change, uncertain, or unavailable"| G["Pi harness runs Gemini 4 Hydrogen"]
    D -->|"Manual, final, or overdue review"| G
    G --> H["Update review, agenda, and room reminders"]
```

### 1. Transcribe and track participation

The browser sends microphone audio to the Python transcription service.
ElevenLabs Scribe v3 Live returns draft text and final speaker labels. When
ElevenLabs is unavailable, local Whisper transcribes the audio and RoomPulse
groups speakers using audio features. The transcript updates as people speak.
RoomPulse compares the speaker count with the expected participant count and
can show a participation reminder without calling either review model.

### 2. Use Jev to decide when a review is due

On an automatic heartbeat, RoomPulse sends Jev 1.14 up to 24 unreviewed
transcript lines, the meeting goal, and the current agenda item through
OpenRouter's Decisions API. Jev looks for changes worth recording, such as a
new decision, action owner, or blocker. It can also point to the transcript
line that supports a blocker cue on the shared display.

A confident quiet result defers the review. An uncertain result or failed Jev
request lets the Pi review proceed. RoomPulse keeps deferred lines and
triggers a review when the oldest has waited about 60 seconds or the backlog
reaches 24 lines. With the gate enabled, a heartbeat with no new speech and
no review due skips both model calls. **Run heartbeat** and **End & review**
bypass the Jev gate.

### 3. Run Gemini through the Pi harness

When a review is due, the backend starts a Pi agent session with Google
Gemini 4 Hydrogen. The model receives the new speech, recent transcript
context, agenda, participation state, and current review. Pi exposes a small
set of RoomPulse tools. For example:

- `update_review_document` records decisions, risks, and action items in a new
  version of the shared review.
- `set_agenda_item` marks a specific agenda item complete or reopens it.
- `send_room_reminder` shows a short prompt on the display for one heartbeat.

RoomPulse validates the results before updating the display. When Pi is
unavailable, the app uses deterministic local facilitation. The scripted
demo also uses local facilitation and keeps its fixed 15-second heartbeat.
[Architecture details](docs/architecture.md)

### Enable Jev and Gemini locally

Add these settings to `.env.local` on the app host, then run `npm run dev`.
Use `npm run dev:strict` when you want missing provider access to surface as
an error.

```dotenv
OPENROUTER_API_KEY=your-key
ROOMPULSE_ENABLE_JEV=1
ROOMPULSE_PI_PROVIDER=openrouter
ROOMPULSE_PI_MODEL=google/gemini-4-hydrogen
```

[Pi integration and provider options](docs/pi-integration.md) ·
[Gemini 4 Hydrogen on OpenRouter](https://openrouter.ai/google/gemini-4-hydrogen)

Meeting sessions are saved on the app host in `.roompulse/roompulse.sqlite`.
Git excludes that database. Use the dashboard to resume active meetings or
open saved reviews.

## Developer checks

```bash
npm test
npm run build
```

With a strict-mode server running, use `npm run smoke:heartbeat` to verify a
Pi review. See the [quickstart](docs/quickstart.md) for setup. Use
`npm run replay:jev` with live Jev configured to check how it handles blockers
and decides when a review is needed.
