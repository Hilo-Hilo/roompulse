import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEMO_SCRIPT } from "@/lib/demo-script";
import type { MeetingLogSnapshot } from "@/lib/meeting-log-store";
import RoomPulseApp from "./RoomPulseApp";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const quietTurnIndex = DEMO_SCRIPT.findIndex((beat) => beat.waitForParticipationReminder);

function renderRoomPulse({
  savedMeeting,
  heartbeatReview,
  heartbeatResponse
}: {
  savedMeeting?: MeetingLogSnapshot;
  heartbeatReview?: string;
  heartbeatResponse?: Promise<Response>;
} = {}) {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/heartbeat" && heartbeatResponse) return heartbeatResponse;
    if (url === "/api/heartbeat" && heartbeatReview) {
      return Response.json({
        source: "pi",
        cards: [],
        summary: heartbeatReview,
        nextHeartbeatHint: "Continue the launch review.",
        reviewMarkdown: `# Launch risks\n\n${heartbeatReview}`,
        agendaActions: [],
        uiActions: [],
        ephemeralReminder: null
      });
    }
    if (url === "/api/review-document/init" || url === "/api/heartbeat") {
      return new Promise<Response>(() => undefined);
    }
    if (url === "/api/meetings" && init?.method === "POST") {
      return Response.json({ id: "display-check" }, { status: 201 });
    }
    if (savedMeeting && url === `/api/meetings/${savedMeeting.metadata.id}`) {
      return Response.json(savedMeeting);
    }
    return Response.json({ meetings: savedMeeting ? [savedMeeting.metadata] : [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<RoomPulseApp jevMode="demo" />);
  return fetchMock;
}

async function launchDemo(heartbeatReview?: string) {
  const fetchMock = renderRoomPulse({ heartbeatReview });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Launch demo" }));
  });
  return { panel: screen.getByRole("region", { name: "Live raw transcript" }), fetchMock };
}

function demoControls() {
  return within(screen.getByRole("region", { name: "Demo controls" }));
}

async function advanceDemoLine() {
  await act(async () => {
    fireEvent.click(demoControls().getByRole("button", { name: "Next line" }));
  });
}

async function runHeartbeat() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Run heartbeat now" }));
  });
}

it("starts a fixed 15-second heartbeat from the setup demo option", async () => {
  const fetchMock = renderRoomPulse();
  await act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "New meeting" })[0]);
  });

  const launch = screen.getByRole("button", { name: "Launch demo" });
  expect(launch.closest("form")).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(launch);
  });

  fireEvent.click(screen.getByRole("button", { name: "Meeting settings" }));
  const settings = screen.getByRole("complementary", { name: "Meeting settings" });
  const interval = within(settings).getByRole("spinbutton", { name: /heartbeat interval/i });
  expect(interval).toHaveValue(15);
  expect(interval).toBeDisabled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(14_999);
  });
  expect(fetchMock).not.toHaveBeenCalledWith("/api/heartbeat", expect.anything());

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const heartbeatCalls = fetchMock.mock.calls.filter(([url]) => url === "/api/heartbeat");
  expect(heartbeatCalls).toHaveLength(1);
  const payload = JSON.parse(String(heartbeatCalls[0][1]?.body));
  expect(payload.meeting.heartbeatIntervalSeconds).toBe(15);
  expect(payload.transcript).toEqual([]);
});

it("resumes an older scripted demo at the next unplayed line", async () => {
  const now = Date.now();
  const meeting = {
    title: "Saved demo",
    goal: "Show the facilitator",
    context: "",
    agenda: [],
    expectedParticipants: 4,
    participants: [],
    heartbeatIntervalSeconds: 30
  };
  await act(async () => {
    renderRoomPulse({
      savedMeeting: {
        metadata: {
          id: "saved-demo",
          title: meeting.title,
          goal: meeting.goal,
          startedAt: now,
          updatedAt: now,
          endedAt: null,
          status: "active",
          isPaused: false,
          eventCount: 1,
          meeting,
          state: null,
          latestReviewMarkdown: "",
          latestReviewVersionId: null
        },
        events: [{
          id: "meeting-started",
          type: "meeting_started",
          timestamp: now,
          payload: { meeting, mode: "scripted-demo" }
        }],
        transcript: [{
          id: "saved-first-line",
          timestamp: now,
          speakerId: "speaker-1",
          speakerLabel: DEMO_SCRIPT[0].speaker,
          text: DEMO_SCRIPT[0].text,
          source: "simulated",
          confidence: 1
        }],
        reviewVersions: []
      }
    });
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^resume$/i }));
  });

  expect(screen.getByText("15s")).toBeInTheDocument();
  const transcript = screen.getByRole("region", { name: "Live raw transcript" });
  expect(within(transcript).getByText("Scripted transcript")).toBeVisible();
  expect(within(transcript).queryByText(/Browser mic:/)).not.toBeInTheDocument();
  expect(demoControls().getByText(`1 of ${DEMO_SCRIPT.length} lines`)).toBeInTheDocument();
  await advanceDemoLine();
  expect(within(transcript).getAllByText(DEMO_SCRIPT[0].text)).toHaveLength(1);
  expect(within(transcript).getByText(DEMO_SCRIPT[1].text)).toBeVisible();
});

it("updates the launch review from only the scripted lines the presenter adds", async () => {
  const summary = "Weekend support coverage is still open, and the campaign date is fixed.";
  const { panel, fetchMock } = await launchDemo(summary);
  const review = within(screen.getByRole("region", { name: "AI reviews" }));
  expect(review.getByRole("heading", { name: "Launch readiness review" })).toBeVisible();
  expect(review.getByText(/the product, support, engineering, and design leads are meeting/i)).toBeVisible();
  expect(review.getByText(/Mina - PM/i)).toBeVisible();
  expect(within(panel).getByText("Scripted transcript")).toBeVisible();
  expect(within(panel).getByText("Use Demo controls to add the first line.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^(Mic|Mic on|Mic off|Cancel mic)$/i })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Add line" })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Run blocker example" })).toBeNull();
  expect(within(panel).queryByText(/Browser mic:/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop demo" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Script demo" })).toBeNull();

  for (let index = 0; index <= 3; index += 1) {
    await advanceDemoLine();
  }

  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  const request = fetchMock.mock.calls.find(([url]) => url === "/api/heartbeat")?.[1];
  const payload = JSON.parse(String(request?.body));
  expect(payload.transcript).toEqual(DEMO_SCRIPT.slice(0, 4).map(({ speaker, text }) =>
    expect.objectContaining({ speakerLabel: speaker, text, source: "simulated" })
  ));
  const updatedReview = review.getByRole("heading", { name: "Launch risks" });
  expect(updatedReview).toBeVisible();
  expect(updatedReview.closest("article")).toHaveTextContent(summary);
});

it("reviews the final scripted lines before saving the session", async () => {
  const summary = "Speaker 3 owns mitigation and Speaker 4 owns support comms.";
  const { panel, fetchMock } = await launchDemo(summary);
  const midpoint = Math.floor(DEMO_SCRIPT.length / 2);
  for (const [index, beat] of DEMO_SCRIPT.entries()) {
    await advanceDemoLine();
    expect(within(panel).getByText(beat.text)).toBeVisible();
    if (index + 1 === quietTurnIndex || index + 1 === midpoint) {
      await runHeartbeat();
    }
  }
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "End & review" }));
  });

  const heartbeats = fetchMock.mock.calls.filter(([url]) => url === "/api/heartbeat");
  const expectedDeltaCounts = [quietTurnIndex, midpoint - quietTurnIndex, DEMO_SCRIPT.length - midpoint];
  expect(heartbeats).toHaveLength(expectedDeltaCounts.length);
  const reviewedText = heartbeats.flatMap(([, init], index) => {
    const { transcript, lastHeartbeatAt, now } = JSON.parse(String(init?.body)) as {
      transcript: { text: string; timestamp: number }[];
      lastHeartbeatAt: number;
      now: number;
    };
    const delta = transcript.filter((line) => line.timestamp > lastHeartbeatAt);
    expect(delta).toHaveLength(expectedDeltaCounts[index]);
    expect(delta.every((line) => line.timestamp <= now)).toBe(true);
    return delta.map((line) => line.text);
  });
  expect(reviewedText).toEqual(DEMO_SCRIPT.map((beat) => beat.text));
  const events = fetchMock.mock.calls
    .filter(([url]) => url === "/api/meetings/display-check/events")
    .map(([, init]) => JSON.parse(String(init?.body)).type);
  expect(events.slice(-2)).toEqual(["heartbeat_output", "meeting_ended"]);
  const saved = fetchMock.mock.calls.find(
    ([url, init]) => url === "/api/meetings/display-check" && init?.method === "PATCH"
  );
  const state = JSON.parse(String(saved?.[1]?.body)).state;
  expect(state.transcript.map((line: { text: string }) => line.text)).toEqual(reviewedText);
  expect(state.reviewMarkdown).toContain(summary);
  expect(state.timeline[0].summary).toBe(summary);
});

it("waits for manual advancement and moves through each line and speaker once", async () => {
  const { panel } = await launchDemo("Readiness review updated.");
  const transcript = within(panel);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000);
  });
  expect(transcript.queryByRole("article")).toBeNull();
  expect(demoControls().getByText(`0 of ${DEMO_SCRIPT.length} lines`)).toBeInTheDocument();

  for (const [index, beat] of DEMO_SCRIPT.entries()) {
    if (index === quietTurnIndex) {
      expect(demoControls().getByText("Waiting for a participation reminder")).toBeVisible();
      await advanceDemoLine();
      expect(transcript.getAllByRole("article")).toHaveLength(quietTurnIndex);
      await runHeartbeat();
    }
    expect(demoControls().getByText(/Next speaker/i).parentElement)
      .toHaveTextContent(beat.speaker);
    await advanceDemoLine();
    const lines = transcript.getAllByRole("article");
    expect(lines).toHaveLength(index + 1);
    expect(within(lines[index]).getByText(beat.speaker)).toBeVisible();
    expect(within(lines[index]).getByText(beat.text)).toBeVisible();
    expect(demoControls().getByText(`${index + 1} of ${DEMO_SCRIPT.length} lines`)).toBeInTheDocument();
  }

  expect(demoControls().getByText("Script complete")).toBeInTheDocument();
  expect(demoControls().getByRole("button", { name: "Next line" })).toHaveAttribute("aria-disabled", "true");
  await advanceDemoLine();
  expect(transcript.getAllByRole("article")).toHaveLength(DEMO_SCRIPT.length);
});

it("holds fast autoplay until the heartbeat shows a participation invitation", async () => {
  let completeHeartbeat!: (response: Response) => void;
  const heartbeatResponse = new Promise<Response>((resolve) => {
    completeHeartbeat = resolve;
  });
  const fetchMock = renderRoomPulse({ heartbeatResponse });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Launch demo" }));
  });
  const panel = within(screen.getByRole("region", { name: "Live raw transcript" }));
  const speed = demoControls().getByRole("combobox", { name: "Playback speed" });
  expect(speed).toHaveValue("1");
  expect(demoControls().getAllByRole("option").map((option) => option.textContent))
    .toEqual(["1×", "1.5×", "2×", "3×", "5×", "10×"]);
  act(() => {
    fireEvent.change(speed, { target: { value: "10" } });
    fireEvent.click(demoControls().getByRole("button", { name: "Auto" }));
  });
  for (let index = 0; index < quietTurnIndex; index += 1) {
    const gap = DEMO_SCRIPT[index].delayMs - (DEMO_SCRIPT[index - 1]?.delayMs ?? 0);
    await act(async () => vi.advanceTimersByTimeAsync(Math.ceil(gap / 10)));
  }
  expect(panel.getAllByRole("article")).toHaveLength(quietTurnIndex);
  expect(demoControls().getByText("Waiting for a participation reminder")).toBeVisible();

  await act(async () => vi.advanceTimersByTimeAsync(16_000));
  const request = fetchMock.mock.calls.find(([url]) => url === "/api/heartbeat");
  expect(JSON.parse(String(request?.[1]?.body)).observedSpeakerLabels)
    .toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);
  expect(panel.getAllByRole("article")).toHaveLength(quietTurnIndex);
  await act(async () => {
    completeHeartbeat(Response.json({
      source: "pi",
      cards: [],
      summary: "Launch risk review updated.",
      nextHeartbeatHint: "Keep the launch review moving.",
      reviewMarkdown: "# Launch risks",
      agendaActions: [],
      uiActions: [{
        tool: "send_room_reminder",
        parameters: { message: "Confirm the launch plan." },
        reason: "The room is reviewing launch risk."
      }],
      ephemeralReminder: null
    }));
  });
  expect(screen.getByText(/1 person has not been heard yet/i)).toBeVisible();
  expect(panel.getAllByRole("article")).toHaveLength(quietTurnIndex);
  await act(async () => vi.advanceTimersByTimeAsync(2_499));
  expect(panel.queryByText(DEMO_SCRIPT[quietTurnIndex].text)).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(panel.getByText(DEMO_SCRIPT[quietTurnIndex].text)).toBeVisible();
  expect(screen.getByText("4 of 4 heard")).toBeVisible();

  fireEvent.click(demoControls().getByRole("button", { name: "Pause auto" }));
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(panel.getAllByRole("article")).toHaveLength(quietTurnIndex + 1);
  await act(async () => {
    fireEvent.change(speed, { target: { value: "1.5" } });
    fireEvent.click(demoControls().getByRole("button", { name: "Auto" }));
  });
  const resumeGap = DEMO_SCRIPT[quietTurnIndex + 1].delayMs - DEMO_SCRIPT[quietTurnIndex].delayMs;
  await act(async () => vi.advanceTimersByTimeAsync(Math.floor(resumeGap / 1.5) - 1));
  expect(panel.getAllByRole("article")).toHaveLength(quietTurnIndex + 1);
  await act(async () => vi.advanceTimersByTimeAsync(2));
  expect(panel.getByText(DEMO_SCRIPT[quietTurnIndex + 1].text)).toBeVisible();
});

it("keeps heartbeat progress out of the transcript", async () => {
  const { panel } = await launchDemo();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Run heartbeat now" }));
  });
  expect(within(panel).queryByText("Reviewing latest heartbeat")).toBeNull();
  const review = screen.getByRole("region", { name: "AI reviews" });
  expect(within(review).getByRole("status")).toHaveTextContent("Reviewing latest heartbeat");
});

it("times out a heartbeat when the response body stalls after the headers", async () => {
  vi.stubEnv("NEXT_PUBLIC_ROOMPULSE_REQUIRE_PI", "1");
  vi.stubEnv("NEXT_PUBLIC_ROOMPULSE_PI_TIMEOUT_MS", "1000");
  const { fetchMock } = await launchDemo();
  const readBody = vi.fn();
  fetchMock.mockImplementationOnce(async (_url, init) => {
    const response = new Response(null, { status: 200 });
    response.json = readBody.mockImplementation(() => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Request aborted", "AbortError"));
      }, { once: true });
    }));
    return response;
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Run heartbeat now" }));
  });
  expect(readBody).toHaveBeenCalledOnce();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByText(/Pi heartbeat timed out after 1000ms/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Run heartbeat now" })).toBeEnabled();
});

it("preserves the reading position until the reader returns to the bottom", async () => {
  const { panel } = await launchDemo();
  const feed = panel.querySelector<HTMLDivElement>(".transcript-feed")!;
  let scrollHeight = 1000;
  Object.defineProperties(feed, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => scrollHeight }
  });

  feed.scrollTop = 100;
  fireEvent.scroll(feed);
  scrollHeight += 100;
  await advanceDemoLine();
  expect(feed.scrollTop).toBe(100);

  feed.scrollTop = scrollHeight - feed.clientHeight;
  fireEvent.scroll(feed);
  scrollHeight += 100;
  await advanceDemoLine();
  expect(feed.scrollTop).toBe(scrollHeight);
});

it("moves the floating demo controls by keyboard and keeps them inside the viewport", async () => {
  await launchDemo();
  const panel = screen.getByRole("region", { name: "Demo controls" });
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
    new DOMRect(window.innerWidth - 210, 80, 200, 150)
  );
  const move = demoControls().getByRole("button", { name: "Move demo controls" });

  fireEvent.keyDown(move, { key: "ArrowRight" });
  expect(panel.style.left).toBe(`${window.innerWidth - 212}px`);
  expect(panel.style.top).toBe("80px");
  expect(demoControls().getByRole("button", { name: "Next line" })).toBeVisible();

  fireEvent.keyDown(move, { key: "Home" });
  expect(panel.style.left).toBe("");
  expect(panel.style.top).toBe("");
});
