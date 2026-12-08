import { describe, expect, it } from "vitest";
import { getHeartbeatReviewPolicy, MAX_UNREVIEWED_SPEECH_MS } from "./heartbeat-review-policy";

const automaticHeartbeat = {
  enabled: true,
  automatic: true,
  demo: false,
  hasFreshSpeech: false,
  oldestUnreviewedAt: null,
  now: 120_000
};

describe("heartbeat review policy", () => {
  it.each([
    { enabled: false },
    { automatic: false },
    { demo: true }
  ])("runs the review with %j even when the room is silent", (override) => {
    expect(getHeartbeatReviewPolicy({ ...automaticHeartbeat, ...override })).toBe("run");
  });

  it("skips a quiet beat with no pending speech", () => {
    expect(getHeartbeatReviewPolicy(automaticHeartbeat)).toBe("skip");
  });

  it("does not check the same speech again before the backstop", () => {
    expect(getHeartbeatReviewPolicy({
      ...automaticHeartbeat,
      oldestUnreviewedAt: automaticHeartbeat.now - MAX_UNREVIEWED_SPEECH_MS + 1
    })).toBe("skip");
  });

  it("checks fresh speech before the backstop", () => {
    expect(getHeartbeatReviewPolicy({
      ...automaticHeartbeat,
      hasFreshSpeech: true,
      oldestUnreviewedAt: automaticHeartbeat.now - MAX_UNREVIEWED_SPEECH_MS + 1
    })).toBe("check");
  });

  it.each([false, true])("runs at the backstop when fresh speech is %s", (hasFreshSpeech) => {
    expect(getHeartbeatReviewPolicy({
      ...automaticHeartbeat,
      hasFreshSpeech,
      oldestUnreviewedAt: automaticHeartbeat.now - MAX_UNREVIEWED_SPEECH_MS
    })).toBe("run");
  });

  it("treats timestamp zero as pending speech", () => {
    expect(getHeartbeatReviewPolicy({
      ...automaticHeartbeat,
      oldestUnreviewedAt: 0
    })).toBe("run");
  });
});
