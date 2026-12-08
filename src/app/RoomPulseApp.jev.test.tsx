import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEMO_BLOCKER_LINE } from "@/lib/jev-demo";
import RoomPulseApp from "./RoomPulseApp";

const piOutput = {
  source: "pi",
  cards: [],
  summary: "Pi finished the review.",
  reviewMarkdown: "# Review updated by Pi",
  agendaActions: [],
  uiActions: [],
  ephemeralReminder: "Pi room reminder.",
  nextHeartbeatHint: "Continue with the next heartbeat."
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

it.each(["Jev first", "Pi first", "paused"])(
  "keeps the scripted blocker check independent of the review when %s",
  async (order) => {
    const pi = deferredResponse();
    const decision = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/heartbeat") return pi.promise;
      if (url === "/api/heartbeat/decision") return decision.promise;
      if (url === "/api/review-document/init") {
        return Response.json({ source: "pi", markdown: "# Starting review", summary: "Ready." });
      }
      if (url === "/api/meetings") {
        return init?.method === "POST"
          ? Response.json({ id: "jev-demo" }, { status: 201 })
          : Response.json({ meetings: [] });
      }
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<RoomPulseApp jevMode={order === "Pi first" ? "live" : "demo"} />);
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "New meeting" })[0]);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start meeting" }));
    });
    const transcript = screen.getByRole("region", { name: "Live raw transcript" });
    await act(async () => {
      fireEvent.click(within(transcript).getByRole("button", { name: "Demo" }));
    });
    const runExample = await screen.findByRole("button", { name: "Run blocker example" });
    await act(async () => {
      fireEvent.click(runExample);
    });

    expect(screen.getByText("Reviewing latest heartbeat")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/heartbeat", expect.anything());
    const decisionRequest = fetchMock.mock.calls.find(([url]) => url === "/api/heartbeat/decision")?.[1];
    const decisionInput = JSON.parse(String(decisionRequest?.body));
    expect(decisionInput).toEqual({
      goal: expect.any(String),
      agendaItem: expect.any(String),
      transcript: [{ id: expect.any(String), text: DEMO_BLOCKER_LINE }]
    });
    const cue = Response.json({ cue: { lineId: decisionInput.transcript[0].id } });

    if (order === "paused") {
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      expect(decisionRequest?.signal?.aborted).toBe(true);
      await act(async () => {
        decision.resolve(cue);
        pi.resolve(Response.json(piOutput));
      });
      expect(screen.queryByText("Possible blocker")).toBeNull();
      expect(screen.queryByText("Pi room reminder.")).toBeNull();
      return;
    }

    if (order === "Jev first") {
      decision.resolve(cue);
      await screen.findByText("Possible blocker");
      expect(screen.getByText("Simulated Jev cue")).toBeInTheDocument();
      expect(screen.getByText("Reviewing latest heartbeat")).toBeInTheDocument();
      pi.resolve(Response.json(piOutput));
    } else {
      pi.resolve(Response.json(piOutput));
      await screen.findByText("Review updated by Pi");
      expect(decisionRequest?.signal?.aborted).toBe(false);
      decision.resolve(cue);
      await screen.findByText("Possible blocker");
    }

    expect(await screen.findByText("Review updated by Pi")).toBeInTheDocument();
    expect(screen.getByText("Pi room reminder.")).toBeInTheDocument();
    const cues = screen.getByRole("region", { name: "Current facilitator cues" });
    expect(within(cues).getByText(`“${DEMO_BLOCKER_LINE}”`)).toBeInTheDocument();
  }
);
