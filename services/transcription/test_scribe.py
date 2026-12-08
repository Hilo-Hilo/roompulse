import asyncio
import base64
import json
import os
import unittest
from unittest.mock import patch

from websockets.asyncio.server import serve

import scribe
from server import is_local_browser_origin, websocket_endpoint


class BrowserSocket:
    def __init__(self):
        self.input = asyncio.Queue()
        self.output = asyncio.Queue()
        self.headers = {}

    async def accept(self):
        pass

    async def close(self, code=1000):
        await self.output.put({"type": "websocket.close", "code": code})

    async def receive(self):
        return await self.input.get()

    async def send_json(self, event):
        await self.output.put(event)


class ScribeSessionTest(unittest.IsolatedAsyncioTestCase):
    async def test_streams_audio_diarizes_turns_and_drains_on_stop(self):
        pcm = b"\x01\x00" * 1_600

        async def upstream(socket):
            self.assertEqual(socket.request.headers["xi-api-key"], "test-key")
            await socket.send(json.dumps({"message_type": "session_started"}))
            audio = json.loads(await socket.recv())
            self.assertEqual(base64.b64decode(audio["audio_base_64"]), pcm)
            self.assertEqual(audio["sample_rate"], 16_000)
            for event in [
                {"message_type": "partial_transcript", "text": "Draft"},
                {"message_type": "committed_transcript", "segment_index": 0, "text": "Hello. Hi."},
                {"message_type": "diarized_transcript", "segment_index": 0, "words": [
                    {"text": "Hello.", "speaker_id": "speaker_17", "logprob": -0.2},
                    {"text": " ", "type": "spacing", "speaker_id": None},
                    {"text": "Hi.", "speaker_id": "speaker_3"},
                ]},
                {
                    "message_type": "speakers_merged",
                    "from_speaker_id": "speaker_3",
                    "to_speaker_id": "speaker_17",
                },
            ]:
                await socket.send(json.dumps(event))
            self.assertTrue(json.loads(await socket.recv())["commit"])
            await socket.send(json.dumps({
                "message_type": "diarized_transcript", "segment_index": 1, "words": [
                    {"text": "Unresolved words.", "speaker_id": None},
                ],
            }))
            await socket.wait_closed()

        browser = BrowserSocket()
        async with serve(upstream, "127.0.0.1", 0) as listener:
            port = listener.sockets[0].getsockname()[1]
            with patch.object(scribe, "SCRIBE_URL", f"ws://127.0.0.1:{port}"):
                async with asyncio.timeout(5), asyncio.TaskGroup() as tasks:
                    tasks.create_task(scribe.ScribeSession(browser).run("test-key"))
                    ready = await browser.output.get()
                    self.assertEqual(ready["status"], "ready")
                    browser.input.put_nowait({
                        "type": "websocket.receive",
                        "text": '{"type":"reset","speakerLabelOffset":27}',
                    })
                    browser.input.put_nowait({"type": "websocket.receive", "bytes": pcm})
                    self.assertEqual((await browser.output.get())["text"], "Draft")
                    self.assertEqual((await browser.output.get())["text"], "")
                    first, second = await browser.output.get(), await browser.output.get()
                    self.assertEqual((first["text"], first["speakerLabel"]), ("Hello.", "Speaker 28"))
                    self.assertEqual((second["text"], second["speakerLabel"]), ("Hi.", "Speaker 29"))
                    self.assertEqual(await browser.output.get(), {
                        "type": "speaker_merge", "fromLabel": "Speaker 29", "toLabel": "Speaker 28",
                    })
                    browser.input.put_nowait({"type": "websocket.receive", "text": '{"type":"flush"}'})
                    final = await browser.output.get()
                    self.assertEqual(final["speakerLabel"], "Unknown speaker")
                    self.assertEqual(final["observedSpeakerLabels"], ["Speaker 28"])
                    self.assertEqual((await browser.output.get())["status"], "flushed")
                    browser.input.put_nowait({"type": "websocket.disconnect"})

    async def test_stop_waits_for_slow_final_commit_instead_of_idling_out(self):
        pcm = b"\x01\x00" * 1_600

        async def upstream(socket):
            await socket.send(json.dumps({"message_type": "session_started"}))
            await socket.recv()
            await socket.send(json.dumps({"message_type": "partial_transcript", "text": "Last words"}))
            self.assertTrue(json.loads(await socket.recv())["commit"])
            # Slower than the 1.5s idle window that used to end the flush early.
            await asyncio.sleep(2.2)
            await socket.send(json.dumps({
                "message_type": "committed_transcript", "segment_index": 0, "text": "Last words",
            }))
            await asyncio.sleep(0.3)
            await socket.send(json.dumps({
                "message_type": "diarized_transcript", "segment_index": 0, "text": "Last words",
                "words": [{"text": "Last words", "speaker_id": "speaker_1", "logprob": -0.1}],
            }))
            await socket.wait_closed()

        browser = BrowserSocket()
        async with serve(upstream, "127.0.0.1", 0) as listener:
            port = listener.sockets[0].getsockname()[1]
            with patch.object(scribe, "SCRIBE_URL", f"ws://127.0.0.1:{port}"):
                async with asyncio.timeout(8), asyncio.TaskGroup() as tasks:
                    tasks.create_task(scribe.ScribeSession(browser).run("test-key"))
                    self.assertEqual((await browser.output.get())["status"], "ready")
                    browser.input.put_nowait({"type": "websocket.receive", "bytes": pcm})
                    self.assertEqual((await browser.output.get())["text"], "Last words")
                    browser.input.put_nowait({"type": "websocket.receive", "text": '{"type":"flush"}'})
                    events = []
                    while not events or events[-1].get("status") != "flushed":
                        events.append(await browser.output.get())
                    finals = [event for event in events if event["type"] == "final_transcript"]
                    self.assertEqual([event["text"] for event in finals], ["Last words"])
                    self.assertEqual(finals[0]["speakerLabel"], "Speaker 1")
                    browser.input.put_nowait({"type": "websocket.disconnect"})

    async def test_treats_documented_throttling_errors_as_fatal(self):
        session = scribe.ScribeSession(BrowserSocket())
        for kind in ("rate_limited", "queue_overflow", "resource_exhausted", "unaccepted_terms"):
            with self.assertRaises(scribe.ScribeUnavailable):
                await session.handle_result({"message_type": kind, "error": "x"})
        await session.handle_result({"message_type": "warning", "warning": "slow"})

    async def test_does_not_start_fallback_when_scribe_fails_during_stop(self):
        async def upstream(socket):
            await socket.send(json.dumps({"message_type": "session_started"}))
            self.assertFalse(json.loads(await socket.recv())["commit"])
            self.assertTrue(json.loads(await socket.recv())["commit"])
            await socket.send(json.dumps({"message_type": "error"}))

        browser = BrowserSocket()
        async with serve(upstream, "127.0.0.1", 0) as listener:
            port = listener.sockets[0].getsockname()[1]
            with (
                patch.object(scribe, "SCRIBE_URL", f"ws://127.0.0.1:{port}"),
                patch.dict(os.environ, {"ELEVENLABS_API_KEY": "test-only"}),
                patch("server.ensure_model_loaded") as local_model,
            ):
                async with asyncio.timeout(4), asyncio.TaskGroup() as tasks:
                    tasks.create_task(websocket_endpoint(browser))
                    self.assertEqual((await browser.output.get())["status"], "ready")
                    browser.input.put_nowait({"type": "websocket.receive", "bytes": b"\x00\x00"})
                    browser.input.put_nowait({"type": "websocket.receive", "text": '{"type":"flush"}'})
                    error = await browser.output.get()
                    self.assertEqual(error["type"], "engine_status")
                    self.assertEqual(error["status"], "flush_failed")
                    self.assertEqual(
                        error["message"],
                        "The final audio could not be saved because transcription did not finish.",
                    )
                    self.assertEqual((await browser.output.get())["type"], "websocket.close")
                local_model.assert_not_awaited()

    def test_metered_audio_rejects_external_browser_origins(self):
        self.assertTrue(is_local_browser_origin("http://127.0.0.1:3000"))
        self.assertTrue(is_local_browser_origin("http://[::1]:3000"))
        self.assertFalse(is_local_browser_origin("https://localhost.example.com"))
        self.assertFalse(is_local_browser_origin("null"))
