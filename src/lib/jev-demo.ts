export type JevMode = "off" | "demo" | "live";
export type JevReviewDecision = "run" | "skip" | "unavailable";

export const MAX_JEV_REVIEW_TRANSCRIPT_LINES = 24;

export const DEMO_BLOCKER_LINE =
  "The microphone permission prompt is failing in Chrome. We cannot run the live demo until the prompt works.";
