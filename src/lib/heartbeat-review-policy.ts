export const MAX_UNREVIEWED_SPEECH_MS = 60_000;

type ReviewPolicy = "run" | "skip" | "check";

interface HeartbeatReviewInput {
  enabled: boolean;
  automatic: boolean;
  demo: boolean;
  hasFreshSpeech: boolean;
  oldestUnreviewedAt: number | null;
  now: number;
}

export function getHeartbeatReviewPolicy({
  enabled,
  automatic,
  demo,
  hasFreshSpeech,
  oldestUnreviewedAt,
  now
}: HeartbeatReviewInput): ReviewPolicy {
  if (!enabled || !automatic || demo) return "run";
  if (oldestUnreviewedAt !== null && now - oldestUnreviewedAt >= MAX_UNREVIEWED_SPEECH_MS) {
    return "run";
  }
  return hasFreshSpeech ? "check" : "skip";
}
