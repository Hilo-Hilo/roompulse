import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_JEV_REVIEW_TRANSCRIPT_LINES } from "@/lib/jev-demo";
import type { MeetingLogSnapshot } from "@/lib/meeting-log-store";
import RoomPulseApp from "./RoomPulseApp";

const heartbeatPath = "/api/heartbeat";
const decisionPath = "/api/heartbeat/decision";
const heartbeatMs = 15_000;

const piOutput = {
  source: "pi",
  cards: [],
  summary: "Pi finished the review.",
  reviewMarkdown: "# Review updated by Pi",
  agendaActions: [],
  uiActions: [],
  ephemeralReminder: null,
  nextHeartbeatHint: "Continue with the next heartbeat."
};

interface ReviewRequest {
  reviewGate?: boolean;
  transcript: { id: string; text: string; timestamp?: number }[];
  lastHeartbeatAt?: number;
}

type GateResponse = (input: ReviewRequest, signal?: AbortSignal | null) => Response | Promise<Response>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function startMeeting({
  decide = () => Response.json({ cue: null, review: "skip" }),
  review = () => Response.json(piOutput),
  heartbeatIntervalSeconds = heartbeatMs / 1_000,
  gateEnabled = true,
  scripted = false,
  savedMeeting
}: {
  decide?: GateResponse;
  review?: () => Response;
  heartbeatIntervalSeconds?: number;
  gateEnabled?: boolean;
  scripted?: boolean;
  savedMeeting?: MeetingLogSnapshot;
} = {}) {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === heartbeatPath) return review();
    if (url === decisionPath) {
      const body = JSON.parse(String(init?.body)) as ReviewRequest;
      return body.reviewGate
        ? decide(body, init?.signal)
        : Response.json({ cue: null });
    }
    if (url === "/api/review-document/init") {
      return Response.json({ source: "pi", markdown: "# Starting review", summary: "Ready." });
    }
    if (url === "/api/meetings") {
      return init?.method === "POST"
        ? Response.json({ id: "jev-gate-session" }, { status: 201 })
        : Response.json({ meetings: savedMeeting ? [savedMeeting.metadata] : [] });
    }
    if (savedMeeting && url === `/api/meetings/${savedMeeting.metadata.id}` && !init?.method) {
      return Response.json(savedMeeting);
    }
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<RoomPulseApp jevMode="live" jevReviewGateEnabled={gateEnabled} />);

  if (savedMeeting) {
    await act(async () => {});
    await click("Resume");
  } else if (scripted) {
    await click("Launch demo");
  } else {
    await click("New meeting");
    fireEvent.change(screen.getByLabelText(/heartbeat interval/i), {
      target: { value: String(heartbeatIntervalSeconds) }
    });
    await click("Start meeting");
    const transcript = screen.getByRole("region", { name: "Live raw transcript" });
    await act(async () => {
      fireEvent.click(within(transcript).getByRole("button", { name: "Demo" }));
    });
  }

  return {
    requests: <Body = ReviewRequest>(path: string, method?: string) => fetchMock.mock.calls
      .filter(([url, init]) => url === path && (!method || init?.method === method))
      .map(([, init]) => JSON.parse(String(init?.body)) as Body),
    requestSignal: (path: string) =>
      fetchMock.mock.calls.find(([url]) => url === path)?.[1]?.signal
  };
}

async function click(name: string) {
  const button = screen.getAllByRole("button", { name })[0];
  await act(async () => {
    fireEvent.click(button);
  });
}

async function addLine(text: string) {
  fireEvent.change(screen.getByLabelText("Demo line"), { target: { value: text } });
  await click("Add line");
}

async function tick(ms = heartbeatMs) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function pendingDecision() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("skips silence and quiet discussion while carrying speech to the next successful review", async () => {
  const pending = pendingDecision();
  const decide = vi.fn<GateResponse>()
    .mockImplementationOnce(() => Response.json({ cue: null, review: "skip" }))
    .mockImplementationOnce(() => pending.promise);
  const { requests } = await startMeeting({ decide });

  await tick();
  expect(requests(decisionPath)).toHaveLength(0);
  expect(requests(heartbeatPath)).toHaveLength(0);

  const proposal = "Should Noor own the customer comms draft?";
  await addLine(proposal);
  await tick();
  expect(requests(decisionPath)).toEqual([
    expect.objectContaining({
      reviewGate: true,
      transcript: [expect.objectContaining({ text: proposal })]
    })
  ]);
  expect(requests(heartbeatPath)).toHaveLength(0);
  expect(screen.getByText(/people have not been heard yet/i)).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Review updated by Pi" })).toBeNull();

  await tick();
  expect(requests(decisionPath)).toHaveLength(1);
  expect(requests(heartbeatPath)).toHaveLength(0);

  const assignment = "Yes, Noor will send it by 4 PM.";
  await addLine(assignment);
  await tick();
  expect(requests(decisionPath).map((request) => request.transcript.map((line) => line.text)))
    .toEqual([[proposal], [proposal, assignment]]);
  expect(requests(heartbeatPath)).toHaveLength(0);

  await act(async () => pending.resolve(Response.json({ cue: null, review: "run" })));
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(requests(heartbeatPath)[0].transcript.map((line) => line.text))
    .toEqual([proposal, assignment]);
  expect(screen.getByRole("heading", { name: "Review updated by Pi" })).toBeVisible();
});

it("reviews previously skipped speech at the age limit after the room goes quiet", async () => {
  const { requests } = await startMeeting();
  const firstLine = "I have the draft open on my screen.";
  await addLine(firstLine);
  await tick();
  await tick();
  await tick();
  expect(requests(decisionPath).filter((request) => request.reviewGate)).toHaveLength(1);
  expect(requests(heartbeatPath)).toHaveLength(0);

  await tick();
  await tick();
  expect(requests(decisionPath).filter((request) => request.reviewGate)).toHaveLength(1);
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(requests(heartbeatPath)[0].transcript.map((line) => line.text)).toEqual([firstLine]);
});

it("runs the age backstop before a longer configured heartbeat", async () => {
  const { requests } = await startMeeting({ heartbeatIntervalSeconds: 120 });
  await addLine("I have the draft open on my screen.");
  await tick(61_000);
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(requests(decisionPath).some((request) => request.reviewGate)).toBe(false);
});

it.each([
  ["service error", () => new Response(null, { status: 503 })],
  ["unavailable", () => Response.json({ cue: null, review: "unavailable" })],
  ["invalid response", () => Response.json({ cue: null })],
  ["timed out", (_input: ReviewRequest, signal?: AbortSignal | null) =>
    new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })]
] satisfies [string, GateResponse][])("runs Pi when Jev reports %s", async (_label, decide) => {
  const { requests } = await startMeeting({ decide });
  await addLine("Let's check the draft timeline.");
  await tick();
  await tick(3_000);
  expect(requests(decisionPath)).toHaveLength(1);
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Review updated by Pi" })).toBeVisible();
});

it("does not start a stale review after pausing during a Jev check", async () => {
  const pending = pendingDecision();
  const { requests, requestSignal } = await startMeeting({ decide: () => pending.promise });
  await addLine("Noor will send it by 4 PM.");
  await tick();
  expect(requests(decisionPath)).toHaveLength(1);
  await click("Pause");
  expect(requestSignal(decisionPath)?.aborted).toBe(true);
  await act(async () => pending.resolve(Response.json({ cue: null, review: "run" })));
  expect(requests(heartbeatPath)).toHaveLength(0);
});

it("runs manual and final reviews without asking Jev to gate them", async () => {
  const { requests } = await startMeeting();
  await addLine("The current review is on screen.");
  await click("Run heartbeat now");
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(requests(decisionPath).some((request) => request.reviewGate)).toBe(false);

  await click("End & review");
  expect(requests(heartbeatPath)).toHaveLength(2);
  expect(requests(decisionPath).some((request) => request.reviewGate)).toBe(false);
});

it("reviews an oversized transcript backlog oldest-first without dropping lines", async () => {
  const { requests } = await startMeeting();
  const limit = MAX_JEV_REVIEW_TRANSCRIPT_LINES;
  const lines = Array.from({ length: limit * 2 + 3 }, (_, index) => `Transcript sentence ${index + 1}.`);
  for (const line of lines) await addLine(line);

  await tick();
  expect(requests(heartbeatPath)[0].transcript.map((line) => line.text)).toEqual(lines.slice(0, limit));
  expect(requests(decisionPath).some((request) => request.reviewGate)).toBe(false);

  await click("End & review");
  const freshBatches = requests(heartbeatPath).map((request) =>
    request.transcript.filter((line) => (line.timestamp ?? 0) > (request.lastHeartbeatAt ?? 0))
  );
  expect(freshBatches.map((batch) => batch.length)).toEqual([limit, limit, 3]);
  expect(freshBatches.flatMap((batch) => batch.map((line) => line.text))).toEqual(lines);
});

it("keeps locally reviewed speech pending for the next successful Pi review", async () => {
  const review = vi.fn<() => Response>()
    .mockImplementationOnce(() => Response.json({ ...piOutput, source: "local-fallback" }))
    .mockImplementationOnce(() => Response.json(piOutput));
  const { requests } = await startMeeting({
    decide: () => Response.json({ cue: null, review: "run" }),
    review
  });
  const first = "Noor will send the customer notice.";
  const second = "The notice is due by 4 PM.";
  await addLine(first);
  await tick();
  expect(requests(heartbeatPath)).toHaveLength(1);
  await addLine(second);
  await click("Run heartbeat now");

  const [local, pi] = requests(heartbeatPath);
  expect(pi.lastHeartbeatAt).toBe(local.lastHeartbeatAt);
  expect(pi.transcript.map((line) => line.text)).toEqual([first, second]);
  expect(screen.getByRole("heading", { name: "Review updated by Pi" })).toBeVisible();
});

it("saves all pending speech at the end when Pi falls back on the first batch", async () => {
  const { requests } = await startMeeting({
    review: () => Response.json({ ...piOutput, source: "local-fallback" })
  });
  const lines = Array.from({ length: MAX_JEV_REVIEW_TRANSCRIPT_LINES + 3 }, (_, index) =>
    `Transcript sentence ${index + 1}.`
  );
  for (const line of lines) await addLine(line);
  await click("End & review");

  expect(requests(heartbeatPath)).toHaveLength(1);
  const saved = requests<{
    status: string;
    state: { transcript: { text: string }[]; reviewMarkdown: string };
  }>("/api/meetings/jev-gate-session", "PATCH").at(-1);
  expect(saved?.status).toBe("ended");
  expect(saved?.state.transcript.map((line) => line.text)).toEqual(lines);
  expect(saved?.state.reviewMarkdown).toContain(lines.at(-1));
  const localReviews = requests<{ type: string; payload: { reviewedThrough?: number } }>(
    "/api/meetings/jev-gate-session/events"
  ).filter((event) => event.type === "heartbeat_output");
  expect(localReviews).toHaveLength(2);
  expect(localReviews.every((event) => event.payload.reviewedThrough === undefined)).toBe(true);
});

it("restores the covered timestamp from a saved partial Pi review", async () => {
  const now = Date.now();
  const meeting = {
    title: "Saved meeting",
    goal: "Review the launch",
    context: "",
    agenda: [],
    expectedParticipants: 2,
    participants: [],
    heartbeatIntervalSeconds: 15
  };
  const savedMeeting: MeetingLogSnapshot = {
    metadata: {
      id: "saved-jev-gate",
      title: meeting.title,
      goal: meeting.goal,
      startedAt: now - 30_000,
      updatedAt: now - 2_000,
      endedAt: null,
      status: "active",
      isPaused: false,
      eventCount: 2,
      meeting,
      state: null,
      latestReviewMarkdown: "# Saved review",
      latestReviewVersionId: "review-2"
    },
    events: [
      {
        id: "reviewed-batch",
        type: "heartbeat_output",
        timestamp: now - 3_000,
        payload: { output: piOutput, reviewVersionId: "review-1", reviewedThrough: now - 20_000 }
      },
      {
        id: "local-batch",
        type: "heartbeat_output",
        timestamp: now - 2_000,
        payload: { output: { ...piOutput, source: "local-fallback" }, reviewVersionId: "review-2" }
      }
    ],
    transcript: ["Already reviewed by Pi.", "Still waiting for Pi."].map((text, index) => ({
      id: `saved-line-${index}`,
      speakerId: "speaker-1",
      speakerLabel: "Speaker 1",
      text,
      timestamp: now - (20_000 - 10_000 * index),
      source: "speech",
      confidence: 1
    })),
    reviewVersions: []
  };
  const { requests } = await startMeeting({ savedMeeting });
  await click("Run heartbeat now");
  const [request] = requests(heartbeatPath);
  expect(request.lastHeartbeatAt).toBe(now - 20_000);
  expect(request.transcript.filter((line) => (line.timestamp ?? 0) > (request.lastHeartbeatAt ?? 0)))
    .toEqual([expect.objectContaining({ text: "Still waiting for Pi." })]);
});

it.each([
  { gateEnabled: false },
  { scripted: true }
])("preserves the automatic review cadence when %j", async (options) => {
  const { requests } = await startMeeting(options);
  await tick();
  expect(requests(heartbeatPath)).toHaveLength(1);
  expect(requests(decisionPath).some((request) => request.reviewGate)).toBe(false);
});
