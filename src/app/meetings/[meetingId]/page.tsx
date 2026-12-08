import { notFound } from "next/navigation";
import { readMeetingLog } from "@/lib/meeting-log-store";
import MeetingReviewClient from "./review-client";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{
    meetingId: string;
  }>;
}

export default async function MeetingReviewPage({ params }: PageProps) {
  const { meetingId } = await params;

  let snapshot;
  try {
    snapshot = await readMeetingLog(meetingId);
  } catch (error) {
    // Only a missing log is a 404; database failures should surface as server errors.
    if (error instanceof Error && error.message === "Meeting log not found") notFound();
    throw error;
  }
  return <MeetingReviewClient snapshot={snapshot} />;
}
