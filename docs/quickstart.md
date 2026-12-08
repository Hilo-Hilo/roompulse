# Quickstart

This tutorial gets RoomPulse running locally, then shows the optional mic and
strict Pi paths.

## 1. Run the fallback demo

Use this first. It proves the UI, heartbeat loop, local meeting logs, and demo
transcript path work without any external credentials.

```bash
npm install
npm run demo
```

Open `http://localhost:3000`.

Click **Launch demo** on the dashboard or under **Demo mode** in the setup form.
The room opens with the prepared launch review and an empty transcript. Open
**Demo controls** and choose **Next line** to step manually or **Auto** to play
the transcript. **Playback speed** ranges from **1×** to **10×**.
The 15-second heartbeat starts review updates and invites the quiet participant
before their first turn. Select **Run heartbeat** for an immediate review.
When started with `npm run demo`, RoomPulse uses local facilitation.

## 2. Start a custom meeting

From the dashboard:

1. Click **New meeting**.
2. Fill in the meeting title, goal, important context, agenda, expected
   participant count, optional names/roles, and heartbeat interval.
3. Click **Start meeting**.
4. Use **Demo** transcript mode or start mic mode.
5. Click **Run heartbeat** whenever you want an immediate review.
6. Click **End & review** to open the saved review/export page.

To test Jev manually when it is enabled, select **Demo** in the transcript
panel and click **Run blocker example**. This adds a sample line to the regular
meeting transcript and starts a heartbeat.

## 3. Use microphone transcription

Mic mode needs a local WebSocket service in a second terminal.

```bash
npm run transcription
```

Then run the app:

```bash
npm run dev
```

Open `http://localhost:3000`, start a meeting, click **Mic**, and approve the
browser microphone prompt.

**Launch demo** opens the scripted transcript controls. Click **Mic** in the transcript
panel or **Mic off** in the bottom toolbar to switch to the microphone.

Notes:

- The browser must run on `localhost` or another secure context for mic access.
- The default local transcription service is `ws://127.0.0.1:8765/ws`.
- The first run can download the configured Whisper model into the local Hugging
  Face cache.
- For a lighter CPU check, run
  `ROOMPULSE_WHISPER_MODEL=tiny.en npm run transcription`.

If another app uses port `8765`, start the service on a free port, such as `8766`.

```bash
cd services/transcription
uv run uvicorn server:app --host 127.0.0.1 --port 8766
```

Set `NEXT_PUBLIC_ROOMPULSE_TRANSCRIPTION_WS=ws://127.0.0.1:8766/ws` in the
RoomPulse root `.env.local`. Restart development mode or rebuild the production
app so the browser uses the new address.

## 4. Use Pi or OpenRouter

Normal development mode attempts Pi/OpenRouter when configured and falls back to
local deterministic facilitation when unavailable.

```bash
npm run dev
```

To require remote facilitator output:

```bash
npm run dev:strict
npm run smoke:heartbeat
```

`npm run smoke:heartbeat` posts a heartbeat to the running local API and fails
unless the response source is `pi` or `openrouter`.

## 5. Verify before sharing

```bash
npm run check
```

That runs full TypeScript checking, the Vitest suite, and a production Next.js
build.
