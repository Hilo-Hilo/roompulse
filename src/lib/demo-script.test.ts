import { describe, expect, it } from "vitest";
import {
  DEMO_DURATION_MS,
  DEMO_EXPECTED_PARTICIPANTS,
  DEMO_HEARTBEAT_INTERVAL_SECONDS,
  DEMO_LAUNCH_BLOCKER_LINE,
  DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE,
  DEMO_SCRIPT,
  matchesDemoBeat
} from "./demo-script";

describe("scripted demo", () => {
  it("stages an ordered launch discussion with four simulated speakers", () => {
    const delays = DEMO_SCRIPT.map((beat) => beat.delayMs);

    expect(DEMO_HEARTBEAT_INTERVAL_SECONDS).toBe(15);
    expect(delays[0]).toBe(800);
    expect(delays).toEqual([...new Set(delays)].sort((a, b) => a - b));
    expect(delays.at(-1)).toBeLessThan(DEMO_DURATION_MS);
    expect(new Set(DEMO_SCRIPT.map((beat) => beat.speaker)).size).toBe(
      DEMO_EXPECTED_PARTICIPANTS
    );
  });

  it("moves from launch risks to decisions and owners", () => {
    const scriptText = DEMO_SCRIPT.map((beat) => beat.text).join("\n");

    expect(DEMO_SCRIPT).toHaveLength(100);
    expect(scriptText).toContain("weekend support coverage");
    expect(scriptText).toContain("rollback plan");
    expect(scriptText).toContain("Speaker 3 owns mitigation, Speaker 4 owns comms");
    expect(DEMO_SCRIPT.at(-1)?.text).toContain("launch decision");
  });

  it("stages the fourth speaker's first turn after the participation reminder", () => {
    const reminderIndex = DEMO_SCRIPT.findIndex((beat) => beat.waitForParticipationReminder);
    const speakingBeforeReminder = new Set(DEMO_SCRIPT.slice(0, reminderIndex).map((beat) => beat.speaker));

    expect(DEMO_SCRIPT.filter((beat) => beat.waitForParticipationReminder)).toHaveLength(1);
    expect(DEMO_SCRIPT[reminderIndex]?.speaker).toBe("Speaker 4");
    expect([...speakingBeforeReminder]).toEqual(["Speaker 1", "Speaker 2", "Speaker 3"]);
  });

  it("paces text at a regular conversational speed", () => {
    const wordCount = DEMO_SCRIPT.map((line) => line.text).join(" ").match(/\b\w+(?:['-]\w+)*\b/g)?.length ?? 0;
    const effectiveWordsPerMinute = wordCount * 60_000 / DEMO_DURATION_MS;

    expect(effectiveWordsPerMinute).toBeGreaterThan(140);
    expect(effectiveWordsPerMinute).toBeLessThan(165);
  });

  it("resolves the access blocker without closing the launch decision", () => {
    const blockerIndex = DEMO_SCRIPT.findIndex((beat) => beat.text === DEMO_LAUNCH_BLOCKER_LINE);
    const resolutionIndex = DEMO_SCRIPT.findIndex((beat) => beat.text === DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE);

    expect(blockerIndex).toBeGreaterThan(0);
    expect(resolutionIndex).toBeGreaterThan(blockerIndex + 1);
    expect(DEMO_SCRIPT.at(-2)?.text).toContain("Keep the rollback rehearsal and the backup confirmation open");
  });

  it("recognizes saved scripted lines that preceded the new blocker dialogue", () => {
    const savedLines = [
      { index: 50, speakerLabel: "Speaker 1", text: "That is a launch blocker. We need one successful rehearsal before we send the first batch." },
      { index: 51, speakerLabel: "Speaker 3", text: "I'll run it tomorrow at two Pacific using internal accounts only." },
      { index: 55, speakerLabel: "Speaker 3", text: "The on-call engineer can do it. I'll confirm their access during the rehearsal." }
    ];

    for (const { index, ...line } of savedLines) {
      expect(matchesDemoBeat(DEMO_SCRIPT[index], line)).toBe(true);
      expect(matchesDemoBeat(DEMO_SCRIPT[index], { ...line, speakerLabel: "Speaker 4" })).toBe(false);
    }
  });
});
