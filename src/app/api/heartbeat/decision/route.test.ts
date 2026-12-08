// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_LAUNCH_BLOCKER_LINE, DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE } from "@/lib/demo-script";
import { DEMO_BLOCKER_LINE, MAX_JEV_REVIEW_TRANSCRIPT_LINES } from "@/lib/jev-demo";
import { POST } from "./route";

const meeting = {
  goal: "Approve the rollout date",
  agendaItem: "Vendor approval",
  transcript: [
    { id: "internal-id-1", text: "Could we roll out on Thursday?" },
    { id: "internal-id-2", text: "We cannot roll out until the vendor signs off." }
  ]
};

const fetchProvider = vi.fn<typeof fetch>();

describe("POST /api/heartbeat/decision", () => {
  beforeEach(() => {
    vi.stubEnv("ROOMPULSE_ENABLE_JEV", "1");
    vi.stubEnv("ROOMPULSE_PI_MODE", undefined);
    vi.stubEnv("ROOMPULSE_JEV_DEMO", undefined);
    vi.stubEnv("ROOMPULSE_OPENROUTER_API_KEY", undefined);
    vi.stubEnv("OPENROUTER_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetchProvider);
    fetchProvider.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns the cited transcript ID for a high-scoring blocker", async () => {
    vi.stubEnv("ROOMPULSE_OPENROUTER_API_KEY", "roompulse-test-key");
    fetchProvider.mockResolvedValue(decision("line_2", 0.93));

    const response = await POST(jsonRequest(meeting));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ cue: { lineId: "internal-id-2" } });
    expect(fetchProvider).toHaveBeenCalledOnce();
    const [url, request] = fetchProvider.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(request?.headers).toMatchObject({ Authorization: "Bearer roompulse-test-key" });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: "typesafe/jev-1.14",
      state: {
        goal: meeting.goal,
        agendaItem: meeting.agendaItem,
        transcript: [
          { line: "line_1", text: meeting.transcript[0].text },
          { line: "line_2", text: meeting.transcript[1].text }
        ]
      },
      questions: {
        blocker: {
          type: "choice",
          criteria: {
            stay_quiet: expect.any(String),
            line_1: expect.any(String),
            line_2: expect.any(String)
          }
        }
      }
    });
    expect(request?.body).not.toContain("internal-id");
  });

  it.each([
    { choice: "line_2", probability: 0.79 },
    { choice: "stay_quiet", probability: 0.98 },
    { choice: "line_9", probability: 0.98 },
    { choice: "line_2", probability: 1.2 }
  ])("does not return a cue on choice $choice with score $probability", async ({
    choice,
    probability
  }) => {
    fetchProvider.mockResolvedValue(decision(choice, probability));
    await expect((await POST(jsonRequest(meeting))).json()).resolves.toEqual({ cue: null });
  });

  it.each([
    ["ROOMPULSE_ENABLE_JEV", undefined],
    ["ROOMPULSE_PI_MODE", "local"],
    ["OPENROUTER_API_KEY", undefined]
  ])("does not call the provider with %s set to %s", async (name, value) => {
    vi.stubEnv(name, value);
    await expect((await POST(jsonRequest(meeting))).json()).resolves.toEqual({ cue: null });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("does not call the provider when no new lines arrived", async () => {
    const response = await POST(jsonRequest({ ...meeting, transcript: [] }));
    await expect(response.json()).resolves.toEqual({ cue: null });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("returns the offline demo cue without calling OpenRouter even with live credentials", async () => {
    vi.stubEnv("ROOMPULSE_PI_MODE", "local");
    vi.stubEnv("ROOMPULSE_JEV_DEMO", "1");

    const response = await POST(jsonRequest({
      ...meeting,
      transcript: [{ id: "demo-blocker", text: DEMO_BLOCKER_LINE }]
    }));

    await expect(response.json()).resolves.toEqual({ cue: { lineId: "demo-blocker" } });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("stays quiet in demo mode if a newer line follows the fixture", async () => {
    vi.stubEnv("ROOMPULSE_PI_MODE", "local");
    vi.stubEnv("ROOMPULSE_JEV_DEMO", "1");

    const response = await POST(jsonRequest({
      ...meeting,
      transcript: [
        { id: "demo-blocker", text: DEMO_BLOCKER_LINE },
        { id: "resolution", text: "The Chrome permission prompt now works." }
      ]
    }));

    await expect(response.json()).resolves.toEqual({ cue: null });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("cites the scripted launch blocker until the room resolves it", async () => {
    vi.stubEnv("ROOMPULSE_PI_MODE", "local");
    vi.stubEnv("ROOMPULSE_JEV_DEMO", "1");
    const blocker = { id: "launch-blocker", text: DEMO_LAUNCH_BLOCKER_LINE };
    const response = await POST(jsonRequest({ ...meeting, transcript: [blocker] }));
    await expect(response.json()).resolves.toEqual({ cue: { lineId: blocker.id } });

    const resolved = await POST(jsonRequest({
      ...meeting,
      transcript: [blocker, { id: "resolved", text: DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE }]
    }));
    await expect(resolved.json()).resolves.toEqual({ cue: null });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("leaves the offline cue disabled outside local mode", async () => {
    vi.stubEnv("ROOMPULSE_ENABLE_JEV", undefined);
    vi.stubEnv("ROOMPULSE_JEV_DEMO", "1");

    const response = await POST(jsonRequest({
      ...meeting,
      transcript: [{ id: "demo-blocker", text: DEMO_BLOCKER_LINE }]
    }));

    await expect(response.json()).resolves.toEqual({ cue: null });
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it.each([
    { ...meeting, transcript: [meeting.transcript[0], meeting.transcript[0]] },
    { ...meeting, transcript: Array.from({ length: 9 }, (_, i) => ({ id: `${i}`, text: "Line" })) },
    { ...meeting, goal: "a".repeat(1_001) }
  ])("rejects out-of-bounds input before any provider call", async (payload) => {
    const response = await POST(jsonRequest(payload));
    expect(response.status).toBe(400);
    expect(fetchProvider).not.toHaveBeenCalled();
  });

  it("returns a quiet result when OpenRouter fails or refuses the request", async () => {
    fetchProvider
      .mockResolvedValueOnce(Response.json({}, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ answers: { blocker: { type: "refusal" } } }));

    await expect((await POST(jsonRequest(meeting))).json()).resolves.toEqual({ cue: null });
    await expect((await POST(jsonRequest(meeting))).json()).resolves.toEqual({ cue: null });
  });

  it("aborts the provider request after the decision budget", async () => {
    vi.useFakeTimers();
    let providerSignal: AbortSignal | undefined;
    fetchProvider.mockImplementation((_url, request) => {
      providerSignal = request?.signal ?? undefined;
      return new Promise((_, reject) => {
        providerSignal?.addEventListener("abort", () => reject(providerSignal?.reason));
      });
    });

    const response = POST(jsonRequest(meeting));
    await vi.advanceTimersByTimeAsync(0);
    expect(providerSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);

    expect(providerSignal?.aborted).toBe(true);
    await expect((await response).json()).resolves.toEqual({ cue: null });
  });

  it("cancels an active provider request when the client aborts", async () => {
    const controller = new AbortController();
    fetchProvider.mockImplementation((_url, request) => {
      return new Promise((_, reject) => {
        request?.signal?.addEventListener("abort", () => reject(request.signal?.reason));
      });
    });

    const response = POST(jsonRequest(meeting, controller.signal));
    await vi.waitFor(() => expect(fetchProvider).toHaveBeenCalledOnce());
    controller.abort();

    await expect((await response).json()).resolves.toEqual({ cue: null });
  });

  describe("review gate", () => {
    const gateInput = { ...meeting, reviewGate: true };
    const quietBlocker = {
      type: "choice", choice: "stay_quiet",
      probabilities: { stay_quiet: 0.98, line_1: 0.01, line_2: 0.01 }
    };
    const quietReview = {
      type: "choice", choice: "skip_review", probabilities: { run_review: 0.03, skip_review: 0.97 }
    };

    it("skips the review only for a confident, valid quiet result from both questions", async () => {
      fetchProvider.mockResolvedValue(Response.json({
        answers: { blocker: quietBlocker, review: quietReview }
      }));

      const response = await POST(jsonRequest(gateInput));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ cue: null, review: "skip" });
      expect(fetchProvider).toHaveBeenCalledOnce();
      const request = fetchProvider.mock.calls[0][1];
      expect(JSON.parse(String(request?.body))).toMatchObject({
        questions: {
          blocker: expect.any(Object),
          review: {
            type: "choice", criteria: { run_review: expect.any(String), skip_review: expect.any(String) }
          }
        }
      });
    });

    it("wakes Pi for a substantive update with no live blocker", async () => {
      fetchProvider.mockResolvedValue(Response.json({
        answers: {
          blocker: quietBlocker,
          review: {
            type: "choice", choice: "run_review", probabilities: { run_review: 0.94, skip_review: 0.06 }
          }
        }
      }));
      await expect((await POST(jsonRequest(gateInput))).json())
        .resolves.toEqual({ cue: null, review: "run" });
    });

    it("wakes Pi and returns evidence when a blocker conflicts with a quiet review answer", async () => {
      fetchProvider.mockResolvedValue(Response.json({
        answers: {
          blocker: {
            type: "choice", choice: "line_2",
            probabilities: { stay_quiet: 0.04, line_1: 0.01, line_2: 0.95 }
          },
          review: quietReview
        }
      }));
      await expect((await POST(jsonRequest(gateInput))).json())
        .resolves.toEqual({ cue: { lineId: "internal-id-2" }, review: "run" });
    });

    it.each([
      ["low review confidence", quietBlocker, { ...quietReview, probabilities: { run_review: 0.11, skip_review: 0.89 } }],
      ["refusal", quietBlocker, { type: "refusal" }],
      ["unknown choice", quietBlocker, { ...quietReview, choice: "unknown" }],
      ["missing review answer", quietBlocker, undefined],
      ["incomplete distribution", quietBlocker, { ...quietReview, probabilities: { skip_review: 0.97 } }],
      ["wrong sum", quietBlocker, { ...quietReview, probabilities: { run_review: 0.22, skip_review: 0.97 } }],
      ["disagreement", quietBlocker, { ...quietReview, probabilities: { run_review: 0.97, skip_review: 0.03 } }],
      ["missing blocker answer", undefined, quietReview],
      ["low blocker confidence", { ...quietBlocker, probabilities: { stay_quiet: 0.79, line_1: 0.1, line_2: 0.11 } }, quietReview]
    ])("defers to Pi on %s", async (_reason, blocker, review) => {
      fetchProvider.mockResolvedValue(Response.json({ answers: { blocker, review } }));
      await expect((await POST(jsonRequest(gateInput))).json())
        .resolves.toEqual({ cue: null, review: "unavailable" });
    });

    it("deems Jev unavailable on HTTP errors and invalid JSON", async () => {
      fetchProvider
        .mockResolvedValueOnce(Response.json({}, { status: 429 }))
        .mockResolvedValueOnce(new Response("invalid body"));
      for (let index = 0; index < 2; index++) {
        await expect((await POST(jsonRequest(gateInput))).json())
          .resolves.toEqual({ cue: null, review: "unavailable" });
      }
    });

    it("deems Jev unavailable at the deadline even after response headers", async () => {
      vi.useFakeTimers();
      fetchProvider.mockImplementation(async (_url, request) => {
        const signal = request?.signal;
        return new Response(new ReadableStream({
          start(controller) {
            signal?.addEventListener("abort", () => controller.error(signal.reason));
          }
        }));
      });
      const response = POST(jsonRequest(gateInput));
      await vi.advanceTimersByTimeAsync(1_500);
      await expect((await response).json()).resolves.toEqual({ cue: null, review: "unavailable" });
    });

    it("does not contact Jev in local mode or for an empty window", async () => {
      await expect((await POST(jsonRequest({ ...gateInput, transcript: [] }))).json())
        .resolves.toEqual({ cue: null, review: "unavailable" });
      vi.stubEnv("ROOMPULSE_PI_MODE", "local");
      vi.stubEnv("ROOMPULSE_JEV_DEMO", "1");
      await expect((await POST(jsonRequest(gateInput))).json())
        .resolves.toEqual({ cue: null, review: "unavailable" });
      expect(fetchProvider).not.toHaveBeenCalled();
    });

    it("checks the entire bounded transcript and only accepts recent blocker evidence", async () => {
      const transcript = Array.from({ length: MAX_JEV_REVIEW_TRANSCRIPT_LINES }, (_, index) => ({
        id: `private-id-${index}`,
        text: `Target line ${index}`
      }));
      fetchProvider.mockResolvedValue(Response.json({
        answers: {
          blocker: { type: "choice", choice: "line_1", probabilities: { line_1: 1 } },
          review: quietReview
        }
      }));
      await expect((await POST(jsonRequest({ ...gateInput, transcript }))).json())
        .resolves.toEqual({ cue: null, review: "unavailable" });
      const request = fetchProvider.mock.calls[0][1];
      const { state, questions } = JSON.parse(String(request?.body));
      expect(state.transcript).toHaveLength(MAX_JEV_REVIEW_TRANSCRIPT_LINES);
      expect(Object.keys(questions.blocker.criteria)).toEqual([
        "stay_quiet", "line_17", "line_18", "line_19", "line_20", "line_21", "line_22", "line_23", "line_24"
      ]);
      expect(request?.body).not.toContain("private-id");

      const oversized = [...transcript, { id: "extra", text: "Spillover" }];
      expect((await POST(jsonRequest({ ...gateInput, transcript: oversized }))).status).toBe(400);
      expect((await POST(jsonRequest({ ...gateInput, reviewGate: "true" }))).status).toBe(400);
      expect(fetchProvider).toHaveBeenCalledOnce();
    });
  });
});

function jsonRequest(payload: unknown, signal?: AbortSignal): Request {
  return new Request("http://localhost/api/heartbeat/decision", {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "Content-Type": "application/json" },
    signal
  });
}

function decision(choice: string, probability: number): Response {
  return Response.json({
    answers: { blocker: { type: "choice", choice, probabilities: { [choice]: probability } } }
  });
}
