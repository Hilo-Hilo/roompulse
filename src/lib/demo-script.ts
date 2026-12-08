/**
 * Scripted demo arc for RoomPulse.
 *
 * Timed playback uses a conversational pace. Presenter mode can advance each
 * line on demand or use that pace as the basis for automatic playback.
 */

export interface DemoBeat {
  /** Milliseconds from the start of the demo at 1×. */
  delayMs: number;
  speaker: string;
  text: string;
  waitForParticipationReminder?: true;
}

export const DEMO_HEARTBEAT_INTERVAL_SECONDS = 15;
export const DEMO_EXPECTED_PARTICIPANTS = 4;

export const DEMO_AGENDA = [
  "Confirm the meeting goal",
  "Surface launch risks and blockers",
  "Assign owners and next steps"
];

export const DEMO_PARTICIPANTS = [
  { name: "Mina", role: "PM" },
  { name: "Jules", role: "Support" },
  { name: "Ari", role: "Engineering" },
  { name: "Noor", role: "Design" }
];

export const DEMO_LAUNCH_BLOCKER_LINE =
  "Neither weekend engineer can switch the production activation flag. We cannot send the first batch until an on-call engineer has access.";
export const DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE =
  "I watched the weekend on-call engineer open the flag controls in production. The access blocker is resolved.";
const rollbackRehearsalLine =
  "I'll run the rollback rehearsal tomorrow at two Pacific with internal accounts only.";

type DemoLine = [speaker: number, text: string, waitForParticipationReminder?: true];

const dialogue: DemoLine[] = [
  // The goal, initial risks, and a contribution from the quiet participant.
  [1, "Let's kick off the launch readiness review. Goal today is owners for every open risk."],
  [1, "That covers confirming the meeting goal."],
  [1, "We still have an unresolved risk around weekend support coverage if traffic spikes."],
  [2, "And the campaign date is fixed. Timeline is tight on our side too."],
  [2, "Maybe we put the support gap in the parking lot for now and focus on marketing?"],
  [1, "No, we need to decide who owns the mitigation today before we move on."],
  [3, "I can take the support coverage piece if we can scope it tight."],
  [1, "Great. What's the rollback plan if we hit issues at peak?"],
  [3, "We don't have one yet. That's another open risk we should track."],
  [1, "We've covered the launch risks and blockers."],
  [4, "Quick one — do we have a comms message ready for the support team?", true],
  [1, "Action: Speaker 3 owns mitigation, Speaker 4 owns comms by EOD tomorrow. That covers owners and next steps."],
  [1, "Anything else before we close? Otherwise we're done."],

  // Weekend support and the first hour.
  [2, "One more thing. The coverage sheet still has a blank row for Saturday morning."],
  [1, "Which hours are uncovered?"],
  [2, "Nine to eleven Pacific. That is when the first campaign email goes out."],
  [3, "I can watch the launch dashboard from nine. I can't work the inbox at the same time."],
  [4, "How many people do we expect in that first batch?"],
  [2, "Two thousand invites. The second batch is still on the schedule for noon."],
  [1, "Let's keep the first batch at two thousand and hold the noon batch until Support checks in."],
  [2, "I can take the inbox if someone else watches for failed sign-ins."],
  [3, "I'll watch sign-ins, activation errors, and the queue that sends welcome emails."],
  [4, "What should we tell someone whose invite works but whose account is still waiting?"],
  [2, "Tell them we received the request and they can keep the same invite link."],
  [3, "Good. Clicking the link again won't move them ahead in the queue."],
  [4, "I'll put that answer near the top of the support notes."],
  [1, "Who covers the inbox if you need to step away?"],
  [2, "Priya offered to cover the inbox, but she hasn't confirmed the time."],
  [1, "Can you ask Priya to confirm by four today?"],
  [2, "Yes. If she can't do it, I'll ask the weekday on-call lead for a backup."],
  [3, "Please put the person's name in the rota. I'll need to know who to page."],
  [4, "Should we also change the hero image before the email goes out?"],
  [1, "Let's put the hero image in the parking lot. We need to settle the weekend handoff first."],
  [4, "Fine. The current image already passed review."],
  [2, "At eleven I'll post a handoff with ticket count, open cases, and who has the inbox."],
  [3, "I'll add the sign-in error rate and how long the oldest welcome email has been waiting."],
  [1, "Good. If the handoff is missing, the noon batch stays on hold."],

  // Rollback decision and rehearsal.
  [1, "Back to rollback. Which part of the release can we turn off without a deploy?"],
  [3, "There's a flag for new activations. We can close it while existing accounts keep working."],
  [2, "Does closing the flag break an invite someone already received?"],
  [3, "The link will still open. It shows the waiting page instead of starting activation."],
  [4, "I can make the waiting page explain that we'll email them when activation reopens."],
  [2, "Please leave out a time estimate. We won't know how long recovery will take."],
  [1, "What number tells us it's time to close the flag?"],
  [3, "I propose five percent activation failures for five consecutive minutes."],
  [2, "What if the failure rate is low but the oldest request has been waiting a long time?"],
  [3, "Pause invites if the oldest activation is more than ten minutes old."],
  [1, "Agreed. Then Engineering checks the queue and decides whether to close the flag."],
  [4, "If the flag closes, does the waiting page appear automatically?"],
  [3, "Yes. We saw it in staging. Nobody has tried the switch with production access yet."],
  [3, DEMO_LAUNCH_BLOCKER_LINE],
  [3, rollbackRehearsalLine],
  [2, "I'll join and check what the customer sees before and after you close the flag."],
  [4, "I'll check the waiting page on mobile and save a screenshot in the runbook."],
  [1, "Who is allowed to close the flag on Saturday if you're away?"],
  [3, DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE],
  [2, "Can Support pause the noon batch without an engineer?"],
  [1, "Yes. Jules can hold the batch. Engineering owns the activation flag."],
  [4, "I'll put those two controls on separate lines in the runbook."],
  [3, "After reopening the flag, we'll send a test invite and watch the queue for ten minutes."],
  [1, "Let Support know when that check passes. We shouldn't announce recovery before then."],

  // Customer messages and the handoff.
  [4, "I have two messages to draft. One for the waiting page and one for the Support inbox."],
  [2, "Can the inbox reply ask people to keep their original invite email?"],
  [4, "Yes. I'll also add the link that Support can send if the original email is missing."],
  [3, "Use the account portal link. A copied invite link could belong to somebody else."],
  [4, "Got it. The draft will point people to the account portal."],
  [2, "Let's test the reply on a support ticket before we share it with the weekend team."],
  [4, "I'll send you the draft by noon tomorrow so we can do that after lunch."],
  [1, "The approved versions still need to be in the support folder by end of day tomorrow."],
  [4, "I'll own that. I'll pin the final links in the launch channel too."],
  [3, "Should we also update the status page when we pause invites?"],
  [2, "Only if customers are affected. We can hold a scheduled email without posting an incident."],
  [1, "Agreed. For an activation outage, post the first status update within fifteen minutes."],
  [4, "I'll include a short template with a field for the time of the next update."],
  [2, "Who posts it if you are offline?"],
  [4, "Support can post from the template. I'll make sure Jules has edit access."],
  [3, "The engineer on call can give you the facts. The public message can stay simple."],
  [2, "Can we use one channel to track all this? Yesterday we had three different threads."],
  [1, "Use the launch channel. Put ticket numbers in one thread and keep customer details in the ticketing system."],
  [3, "I'll pin the dashboard and the rollback instructions there."],
  [4, "I'll put the status page template in the same pinned message as the support replies."],
  [2, "And I'll add the weekend rota once the backup confirms."],
  [1, "Is anything still missing from the handoff?"],
  [2, "The backup confirmation and a record of who holds the noon batch."],
  [3, "Plus the result from the rollback rehearsal. That's still open."],

  // Final owners and go/no-go criteria.
  [1, "Let's read back the launch conditions before we finish."],
  [3, "Engineering runs the rollback rehearsal tomorrow at two. I'll log the result and check on-call access."],
  [2, "Support confirms a backup for Saturday nine to eleven. I'll update the rota by four today."],
  [4, "Design drafts the waiting page and inbox reply by noon tomorrow. Approved versions go in the support folder by end of day."],
  [1, "I'll make the decision on the first batch after the rehearsal and the coverage check."],
  [2, "If the backup doesn't confirm, will you cut the batch size or hold it?"],
  [1, "Hold it. A smaller batch still needs someone to cover the inbox."],
  [3, "If the rehearsal fails, no invites go out until we fix it and run it again."],
  [4, "The same waiting page can go live before that. It doesn't send or activate any invites."],
  [1, "Yes. The page can ship on its own."],
  [2, "For Saturday, I'll post the handoff at eleven and keep the noon batch on hold until we review it."],
  [3, "I'll check that Support has the numbers and that the welcome email queue is clear."],
  [4, "I'll be reachable in the launch channel if the customer wording needs a quick update."],
  [1, "We have owners and next steps. Keep the rollback rehearsal and the backup confirmation open until we have results."],
  [1, "Thanks, everyone. I'll post the launch decision in the channel after both checks."]
];

const WORDS_PER_MINUTE = 155;
const TURN_PAUSE_MS = 250;

function scheduleDemo(lines: DemoLine[]) {
  let delayMs = 800;
  const beats: DemoBeat[] = lines.map(([speaker, text, waitForParticipationReminder]) => {
    const beat = { delayMs, speaker: `Speaker ${speaker}`, text, waitForParticipationReminder };
    const words = text.split(/\s+/).filter((word) => /\w/.test(word)).length;
    delayMs += Math.round((words / WORDS_PER_MINUTE) * 60_000) + TURN_PAUSE_MS;
    return beat;
  });

  return { beats, durationMs: delayMs };
}

export const { beats: DEMO_SCRIPT, durationMs: DEMO_DURATION_MS } = scheduleDemo(dialogue);

type DemoTranscriptLine = { speakerLabel: string; text: string };

const previousDemoLines = new Map<string, DemoTranscriptLine>([
  [DEMO_LAUNCH_BLOCKER_LINE, {
    speakerLabel: "Speaker 1",
    text: "That is a launch blocker. We need one successful rehearsal before we send the first batch."
  }],
  [rollbackRehearsalLine, {
    speakerLabel: "Speaker 3",
    text: "I'll run it tomorrow at two Pacific using internal accounts only."
  }],
  [DEMO_LAUNCH_BLOCKER_RESOLUTION_LINE, {
    speakerLabel: "Speaker 3",
    text: "The on-call engineer can do it. I'll confirm their access during the rehearsal."
  }]
]);

export function matchesDemoBeat(beat: DemoBeat, line: DemoTranscriptLine): boolean {
  if (line.speakerLabel === beat.speaker && line.text === beat.text) return true;
  const previous = previousDemoLines.get(beat.text);
  return previous?.speakerLabel === line.speakerLabel && previous.text === line.text;
}
