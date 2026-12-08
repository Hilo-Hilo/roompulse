import asyncio
import base64
import json
import math
import re
import time
from itertools import groupby

from fastapi import WebSocket
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import WebSocketException

SCRIBE_MODEL = "scribe_v3_live"
SCRIBE_URL = (
    "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
    f"?model_id={SCRIBE_MODEL}&audio_format=pcm_16000"
    "&diarize=true&commit_strategy=turn_prediction"
)
UNKNOWN_SPEAKER = "Unknown speaker"
# Documented realtime error events that end the session. Warnings, commit_throttled and
# insufficient_audio_activity are left to the stream itself: if the server closes,
# receive_results raises.
FATAL_ERROR_EVENTS = {
    "error", "auth_error", "quota_exceeded", "invalid_request", "input_error",
    "transcriber_error", "session_time_limit_exceeded", "unaccepted_terms",
    "rate_limited", "queue_overflow", "resource_exhausted", "chunk_size_exceeded",
}
FLUSH_TIMEOUT_SECONDS = 6
FLUSH_IDLE_SECONDS = 1.5
TEXT_LIMIT = 1_000


def cap_text(text: str) -> str:
    """Cap in UTF-16 code units, the unit the browser validates against."""
    encoded = text.encode("utf-16-le", "surrogatepass")
    if len(encoded) <= TEXT_LIMIT * 2:
        return text
    return encoded[: TEXT_LIMIT * 2].decode("utf-16-le", "ignore")


MAX_SPEAKER_LABEL_OFFSET = 999_999 - 24


class ScribeUnavailable(Exception):
    pass


class ScribeSession:
    def __init__(self, browser: WebSocket) -> None:
        self.browser = browser
        self.speaker_offset = 0
        self.max_speaker_clusters: int | None = None
        self.speakers: dict[str, str] = {}
        self.aliases: dict[str, str] = {}
        self.pending: dict[int, str] = {}
        self.last_segment = -1
        self.sequence = 0
        self.draft = ""
        self.sent_audio = False
        self.flush_requested = False
        self.flush_completed = False
        self.last_event = 0.0
        # Outstanding-work tracking for flush. A commit has no ack: it is answered by a
        # committed_transcript and then, with diarize, a diarized_transcript in commit order.
        self.open_partial = False
        self.committed_count = 0
        self.diarized_count = 0
        self.result_count = 0

    async def run(self, key: str) -> None:
        try:
            async with connect(
                SCRIBE_URL,
                additional_headers={"xi-api-key": key},
                open_timeout=5,
                close_timeout=1,
            ) as socket:
                async with asyncio.timeout(5):
                    started = json.loads(await socket.recv())
                if not isinstance(started, dict) or started.get("message_type") != "session_started":
                    raise ScribeUnavailable("ElevenLabs did not start the session.")
                await self.status("ready", "ElevenLabs Scribe v3 Live is ready")
                sender = asyncio.create_task(self.send_audio(socket))
                receiver = asyncio.create_task(self.receive_results(socket))
                try:
                    done, _ = await asyncio.wait(
                        {sender, receiver}, return_when=asyncio.FIRST_COMPLETED
                    )
                    for task in done:
                        task.result()
                finally:
                    for task in (sender, receiver):
                        task.cancel()
                    await asyncio.gather(sender, receiver, return_exceptions=True)
        except (OSError, TimeoutError, WebSocketException, ValueError) as exc:
            raise ScribeUnavailable("ElevenLabs connection unavailable.") from exc

    async def send_audio(self, socket: ClientConnection) -> None:
        while True:
            incoming = await self.browser.receive()
            if incoming["type"] == "websocket.disconnect":
                return
            if audio := incoming.get("bytes"):
                await audio_message(socket, audio)
                self.sent_audio = True
            elif raw := incoming.get("text"):
                control = parse_control(raw)
                control_type = control.get("type")
                if control_type in ("reset", "configure"):
                    cap = control.get("maxSpeakerClusters")
                    if type(cap) is int and 1 <= cap <= 24:
                        self.max_speaker_clusters = cap
                    offset = control.get("speakerLabelOffset")
                    if not self.sent_audio and type(offset) is int and 0 <= offset <= MAX_SPEAKER_LABEL_OFFSET:
                        self.speaker_offset = offset
                elif control_type == "flush":
                    await self.flush(socket)

    async def flush(self, socket: ClientConnection) -> None:
        self.flush_requested = True
        if self.sent_audio:
            results_before = self.result_count
            await audio_message(socket, b"", commit=True)
            started_at = time.monotonic()
            while time.monotonic() - started_at < FLUSH_TIMEOUT_SECONDS:
                await asyncio.sleep(0.05)
                if self.has_outstanding_results():
                    # Words were heard but not committed or diarized yet. A quiet gap here
                    # is server latency, not completion, so keep waiting.
                    continue
                if self.result_count > results_before:
                    break
                if time.monotonic() - max(started_at, self.last_event) >= FLUSH_IDLE_SECONDS:
                    # Nothing was outstanding; allow trailing audio a short grace period.
                    break
        await self.emit_pending()
        await self.status("flushed", "ElevenLabs transcription flushed")
        self.flush_completed = True

    async def receive_results(self, socket: ClientConnection) -> None:
        async for raw in socket:
            event = json.loads(raw)
            if isinstance(event, dict):
                await self.handle_result(event)
        raise ScribeUnavailable("The ElevenLabs stream closed.")

    def has_outstanding_results(self) -> bool:
        return (
            self.open_partial
            or self.committed_count > self.diarized_count
            or bool(self.pending)
        )

    async def handle_result(self, event: dict) -> None:
        kind = event.get("message_type")
        if kind in ("partial_transcript", "committed_transcript", "diarized_transcript"):
            self.last_event = time.monotonic()
        if kind == "committed_transcript":
            self.open_partial = False
            self.committed_count += 1
            self.result_count += 1
        elif kind == "diarized_transcript":
            self.diarized_count += 1
            self.result_count += 1
        index = event.get("segment_index")
        text = event.get("text", "")
        if kind == "partial_transcript" and isinstance(text, str):
            self.open_partial = bool(text.strip())
            await self.show_draft(text)
        elif kind == "committed_transcript" and isinstance(text, str):
            # The spec documents segment_index on diarized_transcript; keep committed
            # text keyed by it when present so a missing diarization can still be emitted.
            if type(index) is int and index > self.last_segment:
                self.pending[index] = cap_text(text)
            await self.show_draft("")
        elif kind == "diarized_transcript":
            if type(index) is not int or index <= self.last_segment:
                return
            self.last_segment = index
            committed = self.pending.pop(index, "")
            words = event.get("words")
            if not await self.emit_turns(words):
                await self.emit(text or committed, None, 0)
        elif kind == "speakers_merged":
            await self.merge(event.get("from_speaker_id"), event.get("to_speaker_id"))
        elif isinstance(kind, str) and (kind in FATAL_ERROR_EVENTS or kind.endswith("_error")):
            raise ScribeUnavailable("ElevenLabs reported a transcription error.")

    async def emit_turns(self, words: object) -> bool:
        if not isinstance(words, list):
            return False
        tokens = [
            word for word in words
            if isinstance(word, dict) and isinstance(word.get("text"), str)
            and word.get("type") != "audio_event"
        ]
        separator = "" if any(not word["text"].strip() for word in tokens) else " "
        speaker = None
        word_speakers = []
        for word in tokens:
            if word["text"].strip():
                speaker = self.canonical_id(word.get("speaker_id"))
            word_speakers.append((speaker, word))
        for speaker, group in groupby(word_speakers, key=lambda entry: entry[0]):
            turn = [word for _, word in group]
            probabilities = [
                math.exp(min(0, value)) for word in turn
                if isinstance(value := word.get("logprob"), (int, float))
                and math.isfinite(value)
            ]
            confidence = sum(probabilities) / len(probabilities) if probabilities else 0
            await self.emit(separator.join(word["text"] for word in turn), speaker, confidence)
        return any(word["text"].strip() for word in tokens)

    async def emit(self, text: object, speaker: str | None, confidence: float) -> None:
        if not isinstance(text, str) or not (text := text.strip()):
            return
        label = self.label(speaker) if speaker else UNKNOWN_SPEAKER
        self.sequence += 1
        await self.browser.send_json({
            "type": "final_transcript",
            "id": f"scribe-{int(time.time() * 1000)}-{self.sequence}",
            "speakerId": label.lower().replace(" ", "-"),
            "speakerLabel": label,
            "text": cap_text(text),
            "confidence": confidence,
            "observedSpeakerLabels": list(dict.fromkeys(self.speakers.values()))[:24],
        })

    async def merge(self, old: object, new: object) -> None:
        source = self.canonical_id(old)
        target = self.canonical_id(new)
        if source is None or target is None or source == target:
            return
        old_label = self.speakers.pop(source, None)
        self.aliases[source] = target
        if old_label is None:
            return
        if target not in self.speakers:
            self.speakers[target] = old_label
            return
        await self.browser.send_json({
            "type": "speaker_merge",
            "fromLabel": old_label,
            "toLabel": self.speakers[target],
        })

    def canonical_id(self, value: object) -> str | None:
        if not isinstance(value, str) or not re.fullmatch(r"speaker_\d{1,6}", value):
            return None
        while value in self.aliases:
            value = self.aliases[value]
        return value

    def label(self, speaker: str) -> str:
        if speaker not in self.speakers:
            self.speaker_offset += 1
            self.speakers[speaker] = f"Speaker {self.speaker_offset}"
        return self.speakers[speaker]

    async def emit_pending(self) -> None:
        pending, self.pending = self.pending, {}
        for index, text in pending.items():
            self.last_segment = max(self.last_segment, index)
            await self.emit(text, None, 0)
        await self.show_draft("")

    async def show_draft(self, text: str) -> None:
        text = cap_text(text)
        if self.draft != text:
            self.draft = text
            await self.browser.send_json({"type": "partial_transcript", "text": text})

    async def status(self, status: str, message: str) -> None:
        await self.browser.send_json({
            "type": "engine_status", "status": status, "message": message,
        })


async def audio_message(socket: ClientConnection, audio: bytes, commit: bool = False) -> None:
    await socket.send(json.dumps({
        "message_type": "input_audio_chunk",
        "audio_base_64": base64.b64encode(audio).decode("ascii"),
        "sample_rate": 16_000,
        "commit": commit,
    }))


def parse_control(raw: str) -> dict:
    if len(raw) <= 2_000:
        try:
            control = json.loads(raw)
        except ValueError:
            pass
        else:
            if isinstance(control, dict):
                return control
    return {}
