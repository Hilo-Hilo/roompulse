import {
  MAX_BLOCKER_TRANSCRIPT_LINES,
  MAX_FACILITATOR_OUTPUT_TEXT_LENGTH,
  MAX_HEARTBEAT_INPUT_TEXT_LENGTH
} from "@/lib/facilitator";
import { getJevBlockerCue, getJevReviewDecision, type JevDecisionInput } from "@/lib/jev-adapter";
import { MAX_JEV_REVIEW_TRANSCRIPT_LINES } from "@/lib/jev-demo";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  if (!isDecisionInput(payload)) {
    return Response.json({ error: "Invalid decision payload" }, { status: 400 });
  }

  if (payload.reviewGate) {
    return Response.json(await getJevReviewDecision(payload, request.signal));
  }
  const cue = await getJevBlockerCue(payload, request.signal);
  return Response.json({ cue });
}

function isDecisionInput(value: unknown): value is JevDecisionInput & { reviewGate?: boolean } {
  if (!isRecord(value)) return false;

  const { goal, agendaItem, transcript, reviewGate } = value;
  const maxLines = reviewGate === true ? MAX_JEV_REVIEW_TRANSCRIPT_LINES : MAX_BLOCKER_TRANSCRIPT_LINES;
  return (
    (reviewGate === undefined || typeof reviewGate === "boolean") &&
    isBoundedText(goal) &&
    (agendaItem === null || isBoundedText(agendaItem)) &&
    Array.isArray(transcript) &&
    transcript.length <= maxLines &&
    transcript.every(isTranscriptLine) &&
    new Set(transcript.map((line) => line.id)).size === transcript.length
  );
}

function isTranscriptLine(
  value: unknown
): value is JevDecisionInput["transcript"][number] {
  return (
    isRecord(value) &&
    isBoundedText(value.id, MAX_FACILITATOR_OUTPUT_TEXT_LENGTH) &&
    isBoundedText(value.text)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedText(
  value: unknown,
  limit = MAX_HEARTBEAT_INPUT_TEXT_LENGTH
): value is string {
  return (
    typeof value === "string" && value.length <= limit && value.trim().length > 0
  );
}
