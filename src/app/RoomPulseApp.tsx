"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import FloatingDemoControls from "./FloatingDemoControls";
import MarkdownDocument from "./MarkdownDocument";
import MaterialIcon from "./MaterialIcon";
import {
  MAX_AGENDA_ITEMS,
  MAX_BLOCKER_TRANSCRIPT_LINES,
  MAX_EXPECTED_PARTICIPANTS,
  MAX_FACILITATOR_OUTPUT_TEXT_LENGTH,
  MAX_HEARTBEAT_TRANSCRIPT_DELTA_LINES,
  MAX_HEARTBEAT_INTERVAL_SECONDS,
  MAX_HEARTBEAT_INPUT_TEXT_LENGTH,
  MAX_HEARTBEAT_REVIEW_MARKDOWN_LENGTH,
  MAX_PARTICIPANT_ENTRIES,
  MIN_HEARTBEAT_INTERVAL_SECONDS,
  capFacilitatorOutput,
  compareTranscriptLines,
  compactReviewMarkdownForHeartbeat,
  createHeartbeatInput,
  createInitialReviewMarkdown,
  facilitatorSourceLabel,
  getAgendaProgress,
  normalizeFacilitatorModel,
  reviewMarkdownForDisplay,
  type AgendaItem,
  type FacilitatorOutput,
  type MeetingConfig,
  type ReviewVersion,
  type TimelineEntry,
  type TranscriptLine,
  type UiAction
} from "@/lib/facilitator";
import {
  createParticipationStatus,
  normalizeObservedSpeakerLabels,
  normalizeSpeakerLabel,
  speakerBadgeClass,
  speakerBadgeLabel
} from "@/lib/speaker-tracker";
import { LocalTranscriptionClient } from "@/lib/local-transcription-client";
import { TranscriptStore } from "@/lib/transcript-store";
import { getHeartbeatReviewPolicy, MAX_UNREVIEWED_SPEECH_MS } from "@/lib/heartbeat-review-policy";
import {
  DEMO_BLOCKER_LINE, MAX_JEV_REVIEW_TRANSCRIPT_LINES, type JevMode, type JevReviewDecision
} from "@/lib/jev-demo";
import {
  DEMO_AGENDA,
  DEMO_DURATION_MS,
  DEMO_EXPECTED_PARTICIPANTS,
  DEMO_HEARTBEAT_INTERVAL_SECONDS,
  DEMO_LAUNCH_BLOCKER_LINE,
  DEMO_PARTICIPANTS,
  DEMO_SCRIPT,
  matchesDemoBeat
} from "@/lib/demo-script";

type Phase = "dashboard" | "setup" | "meeting";
type TranscriptMode = "demo" | "mic";
type MeetingStatus = "active" | "paused" | "ended";
type HeartbeatIntent = "automatic" | "manual" | "final";

interface AppliedHeartbeat {
  output: FacilitatorOutput;
  reviewVersion: ReviewVersion;
  timelineEntry: TimelineEntry;
}

type HeartbeatReview = AppliedHeartbeat & { reviewedThrough: number };

interface ClientMeetingLogMetadata {
  id: string;
  title: string;
  goal: string;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  status: MeetingStatus;
  isPaused: boolean;
  eventCount: number;
  meeting: MeetingConfig;
  state: PersistedMeetingState | null;
  latestReviewMarkdown: string;
  latestReviewVersionId: string | null;
}

// GET /api/meetings omits the heavy per-meeting payloads; fetch one meeting for those.
type ClientMeetingLogSummary = Omit<ClientMeetingLogMetadata, "state" | "latestReviewMarkdown">;

interface ClientMeetingLogEvent {
  id: string;
  type: string;
  timestamp: number;
  payload: unknown;
}

interface ClientMeetingLogSnapshot {
  metadata: ClientMeetingLogMetadata;
  events: ClientMeetingLogEvent[];
  transcript: TranscriptLine[];
  reviewVersions: ReviewVersion[];
}

interface PersistedMeetingState {
  status: MeetingStatus;
  meeting: MeetingConfig;
  transcript: TranscriptLine[];
  reviewMarkdown: string;
  reviewVersions: ReviewVersion[];
  currentReviewVersionId: string;
  timeline: TimelineEntry[];
  lastHeartbeatAt: number;
  nextHeartbeatAt: number;
  meetingStartedAt: number;
  heartbeatCount: number;
  isPaused: boolean;
  currentOutput: FacilitatorOutput | null;
  activeAgendaItemId: string | null;
  updatedAt: number;
  endedAt?: number | null;
}

interface InitialReviewDocument {
  source: FacilitatorOutput["source"];
  model?: string;
  markdown: string;
  summary: string;
  adapterNotice?: string;
}

interface PendingMeetingLogEvent {
  type: string;
  timestamp: number;
  payload: unknown;
}

const defaultMeeting: MeetingConfig = {
  title: "Product readiness review",
  goal: "Leave with owners for the open launch risks.",
  context:
    "The room needs visible reminders, concise risk surfacing, and a participation check every heartbeat.",
  agenda: [
    { id: "agenda-1", title: "Confirm the meeting goal", done: false },
    { id: "agenda-2", title: "List open risks and blockers", done: false },
    { id: "agenda-3", title: "Assign owners and next steps", done: false }
  ],
  expectedParticipants: 4,
  participants: [
    { name: "Mina", role: "PM" },
    { name: "Jules", role: "Support" },
    { name: "Ari", role: "Engineering" },
    { name: "Noor", role: "Design" }
  ],
  heartbeatIntervalSeconds: 45
};

const demoSnippets = [
  "We have not made a decision yet.",
  "There is still an unresolved risk around support coverage.",
  "Can someone own the mitigation before we move on?",
  "This feels like a side topic for the parking lot."
];

const DEFAULT_CLIENT_PI_TIMEOUT_MS = 25_000;
const BLOCKER_REQUEST_TIMEOUT_MS = 2_500;
const TRANSCRIPT_FOLLOW_DISTANCE_PX = 32;
const SCRIPTED_DEMO_MODE = "scripted-demo";
const DEMO_PLAYBACK_SPEEDS = [1, 1.5, 2, 3, 5, 10];
const DEMO_CUE_READ_MS = 2_500;
const DEMO_PARTICIPATION_REMINDER = createParticipationStatus(
  DEMO_EXPECTED_PARTICIPANTS,
  DEMO_SCRIPT.slice(0, DEMO_SCRIPT.findIndex((beat) => beat.waitForParticipationReminder))
    .map((beat) => beat.speaker)
).reminder;
const MAX_HEARTBEAT_OUTPUT_CARDS = 5;
const MIC_RECONNECT_BASE_DELAY_MS = 100;
const MIC_RECONNECT_MAX_DELAY_MS = 10_000;

export function micReconnectDelayMs(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt <= 0) {
    return MIC_RECONNECT_BASE_DELAY_MS;
  }

  return Math.min(
    MIC_RECONNECT_MAX_DELAY_MS,
    MIC_RECONNECT_BASE_DELAY_MS * 2.5 * 2 ** Math.max(0, Math.floor(attempt) - 1)
  );
}

export default function RoomPulseApp({
  jevMode = "off",
  jevReviewGateEnabled = true
}: { jevMode?: JevMode; jevReviewGateEnabled?: boolean }) {
  const [phase, setPhase] = useState<Phase>("dashboard");
  const [meetingDraft, setMeetingDraft] = useState(defaultMeeting);
  const [agendaText, setAgendaText] = useState(
    defaultMeeting.agenda.map((item) => item.title).join("\n")
  );
  const [participantsText, setParticipantsText] = useState(
    defaultMeeting.participants
      .map((participant) =>
        participant.role
          ? `${participant.name} - ${participant.role}`
          : participant.name
      )
      .join("\n")
  );
  const [isInitializingReview, setIsInitializingReview] = useState(false);
  const [meeting, setMeeting] = useState(defaultMeeting);
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("mic");
  const [demoLine, setDemoLine] = useState("");
  const [demoSpeaker, setDemoSpeaker] = useState("Speaker 1");
  const [currentOutput, setCurrentOutput] = useState<FacilitatorOutput | null>(
    null
  );
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [lastHeartbeatAt, setLastHeartbeatAt] = useState(0);
  const [nextHeartbeatAt, setNextHeartbeatAt] = useState(0);
  const [now, setNow] = useState(0);
  const [isHeartbeatRunning, setIsHeartbeatRunning] = useState(false);
  const [heartbeatError, setHeartbeatError] = useState<string | null>(null);
  const [micStatus, setMicStatus] = useState("Local transcription idle");
  const [micError, setMicError] = useState("");
  const [micFallback, setMicFallback] = useState("");
  const [partialTranscript, setPartialTranscript] = useState("");
  const [micPermissionStatus, setMicPermissionStatus] =
    useState("permission unknown");
  const [currentMicSpeaker, setCurrentMicSpeaker] = useState("Speaker 1");
  const [isMicRunning, setIsMicRunning] = useState(false);
  const [isMicRequested, setIsMicRequested] = useState(false);
  const [isDemoMeeting, setIsDemoMeeting] = useState(false);
  const [isDemoRunning, setIsDemoRunning] = useState(false);
  const [demoAutoPlaying, setDemoAutoPlaying] = useState(false);
  const [demoPlaybackSpeed, setDemoPlaybackSpeed] = useState(1);
  const [isPaused, setIsPaused] = useState(false);
  const [isEndingSession, setIsEndingSession] = useState(false);
  const [reviewHandoffUrl, setReviewHandoffUrl] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isPastMeetingsOpen, setIsPastMeetingsOpen] = useState(false);
  const [activeAgendaItemId, setActiveAgendaItemId] = useState<string | null>(
    defaultMeeting.agenda.find((item) => !item.done)?.id ??
      defaultMeeting.agenda[0]?.id ??
      null
  );
  const [meetingStartedAt, setMeetingStartedAt] = useState(0);
  const [heartbeatCount, setHeartbeatCount] = useState(0);
  const [reviewMarkdown, setReviewMarkdown] = useState(
    createInitialReviewMarkdown(defaultMeeting)
  );
  const [reviewVersions, setReviewVersions] = useState<ReviewVersion[]>([
    {
      id: "initial-review",
      timestamp: 0,
      source: "initial",
      markdown: createInitialReviewMarkdown(defaultMeeting),
      summary: "Initial meeting review document."
    }
  ]);
  const [currentReviewVersionId, setCurrentReviewVersionId] =
    useState("initial-review");
  const [ephemeralReminder, setEphemeralReminder] = useState<string | null>(null);
  const [blockerCue, setBlockerCue] = useState<string | null>(null);
  const [isBlockerCheckRunning, setIsBlockerCheckRunning] = useState(false);
  const [meetingLogId, setMeetingLogId] = useState<string | null>(null);
  const [logStatus, setLogStatus] = useState("Logs idle");
  const [pastMeetings, setPastMeetings] = useState<ClientMeetingLogSummary[]>([]);
  const [selectedMeetingLog, setSelectedMeetingLog] =
    useState<ClientMeetingLogSnapshot | null>(null);

  const transcriptStoreRef = useRef(new TranscriptStore());
  const transcriptionClientRef = useRef<LocalTranscriptionClient | null>(null);
  const micFlushRef = useRef<Promise<void> | null>(null);
  const transcriptModeRef = useRef<TranscriptMode>("mic");
  const isDemoMeetingRef = useRef(false);
  const phaseRef = useRef<Phase>("dashboard");
  const currentMicSpeakerRef = useRef("Speaker 1");
  const micStartTokenRef = useRef(0);
  const micStopRequestedRef = useRef(false);
  const micReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const micReconnectAttemptRef = useRef(0);
  const isHeartbeatRunningRef = useRef(false);
  const heartbeatRunTokenRef = useRef(0);
  const lastReviewedAtRef = useRef(0);
  const lastPiReviewedAtRef = useRef(0);
  const lastJevCheckedAtRef = useRef(0);
  const heartbeatSnapshotAtRef = useRef(0);
  const heartbeatAbortControllerRef = useRef<AbortController | null>(null);
  const blockerAbortControllerRef = useRef<AbortController | null>(null);
  const lastBlockerCueRef = useRef<{ meetingStartedAt: number; lineId: string } | null>(null);
  const isPausedRef = useRef(false);
  const transcriptFeedRef = useRef<HTMLDivElement | null>(null);
  const followTranscriptRef = useRef(true);
  const demoTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const meetingLogIdRef = useRef<string | null>(null);
  const pendingLogEventsRef = useRef<PendingMeetingLogEvent[]>([]);
  const isFlushingLogEventsRef = useRef(false);
  const flushLogEventsPromiseRef = useRef<Promise<void> | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endingSessionRef = useRef(false);
  const meetingStartInFlightRef = useRef(false);
  const meetingStartAttemptRef = useRef(0);
  const agendaItemSequenceRef = useRef(0);
  const agendaCountRef = useRef(defaultMeeting.agenda.length);
  const heartbeatReviewSequenceRef = useRef(0);
  const reviewRestoreSequenceRef = useRef(0);
  const reviewLastUpdatedAtRef = useRef(0);
  const heartbeatIntervalSecondsRef = useRef(
    defaultMeeting.heartbeatIntervalSeconds
  );
  const expectedParticipantsRef = useRef(defaultMeeting.expectedParticipants);
  const meetingStartedAtRef = useRef(0);

  const observedSpeakerLabels = useMemo(
    () =>
      normalizeObservedSpeakerLabels(transcript.map((line) => line.speakerLabel)),
    [transcript]
  );
  const demoLineIndex = useMemo(() => {
    if (!isDemoMeeting) return 0;

    let index = 0;
    for (const line of transcript) {
      const beat = DEMO_SCRIPT[index];
      if (!beat) break;
      if (line.source === "simulated" && matchesDemoBeat(beat, line)) {
        index += 1;
      }
    }
    return index;
  }, [isDemoMeeting, transcript]);
  const nextDemoLine = DEMO_SCRIPT[demoLineIndex];
  const showScriptedTranscript = isDemoMeeting && transcriptMode === "demo";
  const participation = useMemo(
    () =>
      createParticipationStatus(
        meeting.expectedParticipants,
        observedSpeakerLabels
      ),
    [meeting.expectedParticipants, observedSpeakerLabels]
  );
  const demoWaitingForParticipation =
    nextDemoLine?.waitForParticipationReminder === true &&
    participation.reminder === DEMO_PARTICIPATION_REMINDER &&
    !timeline.some((entry) => entry.reminder === DEMO_PARTICIPATION_REMINDER);
  const previousDemoLine = DEMO_SCRIPT[demoLineIndex - 1];
  const demoBlockerLine = jevMode !== "off" && previousDemoLine?.text === DEMO_LAUNCH_BLOCKER_LINE
    ? transcript.find((line) => line.source === "simulated" && matchesDemoBeat(previousDemoLine, line))
    : undefined;
  const demoWaitingForBlocker =
    demoBlockerLine !== undefined &&
    (lastHeartbeatAt < demoBlockerLine.timestamp || isBlockerCheckRunning);
  const agendaProgress = useMemo(
    () => getAgendaProgress(meeting.agenda),
    [meeting.agenda]
  );
  // Resuming restarts a full interval, so a paused room shows that instead of draining to 0.
  const countdownSeconds = isPaused
    ? meeting.heartbeatIntervalSeconds
    : Math.min(
        meeting.heartbeatIntervalSeconds,
        Math.max(0, Math.ceil((nextHeartbeatAt - now) / 1000))
      );
  const meetingElapsedSeconds = Math.max(
    0,
    Math.floor((now - (meetingStartedAt || now)) / 1000)
  );
  const progressPercent =
    agendaProgress.total === 0
      ? 0
      : Math.round((agendaProgress.completed / agendaProgress.total) * 100);
  const activeAgendaItem =
    meeting.agenda.find(
      (item) => item.id === activeAgendaItemId && !item.done
    ) ??
    agendaProgress.active ??
    meeting.agenda[0] ??
    null;
  const dashboardStats = useMemo(
    () => ({
      total: pastMeetings.length,
      live: pastMeetings.filter((item) => item.status !== "ended").length,
      ended: pastMeetings.filter((item) => item.status === "ended").length
    }),
    [pastMeetings]
  );

  const configuredDraftMeeting = useMemo(
    () =>
      normalizeMeetingDraft(meetingDraft, agendaText, participantsText),
    [agendaText, meetingDraft, participantsText]
  );

  const buildPersistedMeetingState = useCallback(
    (overrides: Partial<PersistedMeetingState> = {}): PersistedMeetingState => {
      const updatedAt = Date.now();
      const transcriptSnapshot = transcriptStoreRef.current.getLines();
      return {
        status: isPaused ? "paused" : "active",
        meeting,
        transcript: transcriptSnapshot,
        reviewMarkdown,
        reviewVersions,
        currentReviewVersionId,
        timeline,
        lastHeartbeatAt,
        nextHeartbeatAt,
        meetingStartedAt,
        heartbeatCount,
        isPaused,
        currentOutput,
        activeAgendaItemId,
        updatedAt,
        ...overrides
      };
    },
    [
      activeAgendaItemId,
      currentOutput,
      currentReviewVersionId,
      heartbeatCount,
      isPaused,
      lastHeartbeatAt,
      meeting,
      meetingStartedAt,
      nextHeartbeatAt,
      reviewMarkdown,
      reviewVersions,
      timeline,
      transcript
    ]
  );

  useEffect(() => {
    agendaCountRef.current = meeting.agenda.length;
  }, [meeting.agenda.length]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    transcriptModeRef.current = transcriptMode;
  }, [transcriptMode]);

  useEffect(() => {
    heartbeatIntervalSecondsRef.current = meeting.heartbeatIntervalSeconds;
  }, [meeting.heartbeatIntervalSeconds]);

  useEffect(() => {
    expectedParticipantsRef.current = meeting.expectedParticipants;
  }, [meeting.expectedParticipants]);

  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    meetingStartedAtRef.current = meetingStartedAt;
  }, [meetingStartedAt]);

  function setPhaseState(nextPhase: Phase) {
    phaseRef.current = nextPhase;
    setPhase(nextPhase);
  }

  function setDemoMeetingMode(scripted: boolean) {
    isDemoMeetingRef.current = scripted;
    setIsDemoMeeting(scripted);
  }

  function setTranscriptModeState(nextMode: TranscriptMode) {
    transcriptModeRef.current = nextMode;
    setTranscriptMode(nextMode);
  }

  useEffect(() => {
    if (
      activeAgendaItemId &&
      meeting.agenda.some((item) => item.id === activeAgendaItemId && !item.done)
    ) {
      return;
    }
    setActiveAgendaItemId(
      agendaProgress.active?.id ?? meeting.agenda[0]?.id ?? null
    );
  }, [activeAgendaItemId, agendaProgress.active, meeting.agenda]);

  const flushPendingLogEvents = useCallback((meetingId: string) => {
    if (flushLogEventsPromiseRef.current) {
      return flushLogEventsPromiseRef.current;
    }

    const flushPromise = (async () => {
      isFlushingLogEventsRef.current = true;
      while (
        pendingLogEventsRef.current.length > 0 &&
        meetingLogIdRef.current === meetingId
      ) {
        const queued = pendingLogEventsRef.current.splice(0);
        const failed: PendingMeetingLogEvent[] = [];

        for (const event of queued) {
          try {
            await sendMeetingLogEvent(meetingId, event);
          } catch (error) {
            failed.push(event);
            pendingLogEventsRef.current = [
              ...failed,
              ...queued.slice(queued.indexOf(event) + 1),
              ...pendingLogEventsRef.current
            ];
            throw error;
          }
        }
      }
    })();

    flushLogEventsPromiseRef.current = flushPromise;
    return flushPromise.finally(() => {
      if (flushLogEventsPromiseRef.current === flushPromise) {
        flushLogEventsPromiseRef.current = null;
      }
      isFlushingLogEventsRef.current = false;
    });
  }, []);

  const logMeetingEvent = useCallback(
    (type: string, payload: unknown, timestamp = Date.now()) => {
      const event = { type, timestamp, payload };
      pendingLogEventsRef.current.push(event);
      const currentMeetingLogId = meetingLogIdRef.current;

      if (!currentMeetingLogId) {
        return;
      }

      void flushPendingLogEvents(currentMeetingLogId)
        .then(() => {
          setLogStatus(`Logging locally: ${currentMeetingLogId}`);
        })
        .catch((error) => {
          setLogStatus(cappedStatusText("Log write failed: ", error));
        });
    },
    [flushPendingLogEvents]
  );

  const refreshPastMeetings = useCallback(async () => {
    try {
      const response = await fetch("/api/meetings");
      if (!response.ok) {
        throw new Error(`Meeting list returned ${response.status}`);
      }
      const payload = (await response.json()) as {
        meetings?: ClientMeetingLogSummary[];
      };
      setPastMeetings(payload.meetings ?? []);
    } catch {
      setPastMeetings([]);
    }
  }, []);

  const loadPastMeetingLog = useCallback(async (id: string) => {
    try {
      const response = await fetch(`/api/meetings/${encodeURIComponent(id)}`);
      if (!response.ok) {
        throw new Error(`Meeting log returned ${response.status}`);
      }
      setSelectedMeetingLog((await response.json()) as ClientMeetingLogSnapshot);
    } catch (error) {
      setSelectedMeetingLog({
        metadata: {
          id,
          title: "Unable to load meeting",
          goal: cappedErrorText(error),
          startedAt: Date.now(),
          updatedAt: Date.now(),
          endedAt: null,
          status: "active",
          isPaused: false,
          eventCount: 0,
          meeting: defaultMeeting,
          state: null,
          latestReviewMarkdown: "",
          latestReviewVersionId: null
        },
        events: [],
        transcript: [],
        reviewVersions: []
      });
    }
  }, []);

  const createMeetingLogFor = useCallback(
    async (
      configuredMeeting: MeetingConfig,
      startedAt: number,
      initialEvents: PendingMeetingLogEvent[]
    ) => {
      meetingLogIdRef.current = null;
      pendingLogEventsRef.current = [...initialEvents];
      setMeetingLogId(null);
      setLogStatus("Creating local meeting log...");

      try {
        const response = await fetch("/api/meetings", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            meeting: configuredMeeting,
            startedAt
          })
        });

        if (!response.ok) {
          throw new Error(`Meeting log route returned ${response.status}`);
        }

        const metadata = (await response.json()) as ClientMeetingLogMetadata;
        meetingLogIdRef.current = metadata.id;
        setMeetingLogId(metadata.id);
        setLogStatus(`Logging locally: ${metadata.id}`);

        await flushPendingLogEvents(metadata.id);
        void refreshPastMeetings();
      } catch (error) {
        setLogStatus(cappedStatusText("Meeting logging unavailable: ", error));
      }
    },
    [flushPendingLogEvents, refreshPastMeetings]
  );

  const addTranscriptLine = useCallback(
    (
      text: string,
      speakerLabel: string,
      source: TranscriptLine["source"],
      confidence = 1
    ) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }

      const safeSpeakerLabel = normalizeSpeakerLabel(speakerLabel) ?? "Speaker 1";
      const speakerId = safeSpeakerLabel.toLowerCase().replace(/\s+/g, "-");
      const previousLineAt = transcriptStoreRef.current.getLines().at(-1)?.timestamp ?? 0;
      const line = transcriptStoreRef.current.addLine({
        speakerId,
        speakerLabel: safeSpeakerLabel,
        text: trimmed,
        source,
        confidence,
        timestamp: Math.max(
          Date.now(), previousLineAt + 1, heartbeatSnapshotAtRef.current + 1
        )
      });
      setTranscript(transcriptStoreRef.current.getLines());
      logMeetingEvent("transcript_line", { line }, line.timestamp);
    },
    [logMeetingEvent]
  );

  const advanceDemoLine = useCallback(() => {
    if (!nextDemoLine || demoWaitingForParticipation || endingSessionRef.current ||
        transcriptModeRef.current !== "demo" || phaseRef.current !== "meeting") {
      return;
    }
    const lastLine = transcriptStoreRef.current.getLines().at(-1);
    if (lastLine?.source === "simulated" && matchesDemoBeat(nextDemoLine, lastLine)) return;
    addTranscriptLine(nextDemoLine.text, nextDemoLine.speaker, "simulated");
  }, [addTranscriptLine, demoWaitingForParticipation, nextDemoLine]);

  useEffect(() => {
    if (phase !== "meeting" || !showScriptedTranscript || !demoAutoPlaying || !nextDemoLine ||
        isPaused || isEndingSession || demoWaitingForParticipation || demoWaitingForBlocker) {
      return;
    }
    const lineDelay = (nextDemoLine.delayMs - (previousDemoLine?.delayMs ?? 0)) / demoPlaybackSpeed;
    const cueDelay = nextDemoLine.waitForParticipationReminder || demoBlockerLine ? DEMO_CUE_READ_MS : 0;
    const timer = window.setTimeout(() => {
      if (!isPausedRef.current) advanceDemoLine();
    }, Math.max(lineDelay, cueDelay));
    return () => window.clearTimeout(timer);
  }, [
    advanceDemoLine, demoAutoPlaying, demoBlockerLine, demoPlaybackSpeed, demoWaitingForBlocker,
    demoWaitingForParticipation, isEndingSession, isPaused, nextDemoLine, phase, previousDemoLine,
    showScriptedTranscript
  ]);

  const applyHeartbeatOutput = useCallback(
    (
      output: FacilitatorOutput,
      heartbeatNow: number,
      localReminder?: string,
      reviewedThrough?: number
    ): AppliedHeartbeat => {
      heartbeatReviewSequenceRef.current += 1;
      const reviewVersionId = `${heartbeatNow}-review-r${heartbeatReviewSequenceRef.current}`;
      const finalReviewMarkdown = reviewMarkdownFromOutput(output);
      const finalEphemeralReminder =
        localReminder ?? output.ephemeralReminder ?? reminderFromOutput(output);
      const finalOutput =
        finalReviewMarkdown === output.reviewMarkdown &&
        finalEphemeralReminder === output.ephemeralReminder
          ? output
          : {
              ...output,
              reviewMarkdown: finalReviewMarkdown,
              ephemeralReminder: finalEphemeralReminder
            };
      const reviewVersion: ReviewVersion = {
        id: reviewVersionId,
        timestamp: heartbeatNow,
        source: finalOutput.source,
        model: finalOutput.model,
        markdown: finalReviewMarkdown,
        summary: finalOutput.summary
      };
      const timelineEntry: TimelineEntry = {
        id: reviewVersionId,
        timestamp: heartbeatNow,
        source: finalOutput.source,
        cards: finalOutput.cards,
        summary: finalOutput.summary,
        reviewMarkdown: finalReviewMarkdown,
        reminder: finalOutput.ephemeralReminder
      };

      setCurrentOutput(finalOutput);
      reviewLastUpdatedAtRef.current = heartbeatNow;
      setReviewMarkdown(finalReviewMarkdown);
      setCurrentReviewVersionId(reviewVersionId);
      setReviewVersions((versions) => [reviewVersion, ...versions]);
      if (!localReminder) setEphemeralReminder(finalOutput.ephemeralReminder);
      if (finalOutput.agendaActions.length > 0) {
        applyAgendaActions(finalOutput.agendaActions);
      }
      if (finalOutput.uiActions?.length > 0) {
        applyUiActions(finalOutput.uiActions);
      }
      if (localReminder) setEphemeralReminder(localReminder);
      setTimeline((entries) => [timelineEntry, ...entries]);
      logMeetingEvent(
        "heartbeat_output",
        {
          output: finalOutput,
          reviewVersionId,
          ...(reviewedThrough !== undefined ? { reviewedThrough } : {})
        },
        heartbeatNow
      );
      return { output: finalOutput, reviewVersion, timelineEntry };
    },
    [logMeetingEvent]
  );

  const useJevReviewGate = jevMode === "live" && jevReviewGateEnabled && !isDemoMeeting && !isDemoRunning;
  const runHeartbeat = useCallback(async (
    intent: HeartbeatIntent = "manual",
    precedingFinalReviews: HeartbeatReview[] = []
  ): Promise<HeartbeatReview | undefined> => {
    const finalReview = intent === "final";
    if (
      isHeartbeatRunningRef.current ||
      phase !== "meeting" ||
      (finalReview ? !endingSessionRef.current : endingSessionRef.current || isPausedRef.current)
    ) {
      return;
    }

    const transcriptSnapshot = transcriptStoreRef.current.getLines();
    const mostRecentFinal = precedingFinalReviews.at(-1);
    const previousHeartbeatAt = mostRecentFinal?.reviewedThrough ?? (useJevReviewGate
      ? lastPiReviewedAtRef.current
      : lastReviewedAtRef.current);
    const latestLineAt = transcriptSnapshot.at(-1)?.timestamp ?? 0;
    if (finalReview && !useJevReviewGate && latestLineAt <= previousHeartbeatAt) return;

    const fresh = transcriptSnapshot.filter((line) => line.timestamp > previousHeartbeatAt);
    const pending = useJevReviewGate ? fresh : [];
    // Each review can only see so many new lines; past that, review a prefix and catch up
    // with a quick follow-up instead of silently marking the rest as reviewed.
    const reviewLineLimit = useJevReviewGate
      ? MAX_JEV_REVIEW_TRANSCRIPT_LINES
      : MAX_HEARTBEAT_TRANSCRIPT_DELTA_LINES;
    const nowMs = Date.now();
    const overflowing = fresh.length > reviewLineLimit;
    const policy = pending.length >= MAX_JEV_REVIEW_TRANSCRIPT_LINES
      ? "run"
      : getHeartbeatReviewPolicy({
          enabled: useJevReviewGate,
          automatic: intent === "automatic",
          demo: isDemoMeeting,
          hasFreshSpeech: latestLineAt > Math.max(lastJevCheckedAtRef.current, previousHeartbeatAt),
          oldestUnreviewedAt: pending[0]?.timestamp ?? null,
          now: nowMs
        });

    const runToken = heartbeatRunTokenRef.current + 1;
    heartbeatRunTokenRef.current = runToken;
    const heartbeatSessionStartedAt = meetingStartedAtRef.current;
    const shouldApplyHeartbeatResult = () =>
      heartbeatRunTokenRef.current === runToken &&
      meetingStartedAtRef.current === heartbeatSessionStartedAt;
    const heartbeatNow = Math.max(nowMs, latestLineAt, previousHeartbeatAt + 1, lastReviewedAtRef.current + 1);
    const reviewedThrough = overflowing
      ? fresh[reviewLineLimit - 1].timestamp
      : heartbeatNow;
    heartbeatSnapshotAtRef.current = heartbeatNow;
    const speakerSnapshot = Array.from(
      new Set(transcriptSnapshot.map((line) => line.speakerLabel))
    );
    const heartbeatMeeting = precedingFinalReviews.reduce((config, entry) => ({
      ...config,
      agenda: applyLoggedAgendaActions(config.agenda, entry.output.agendaActions)
    }), meeting);
    const input = createHeartbeatInput({
      meeting: heartbeatMeeting,
      transcript: overflowing
        ? transcriptSnapshot.filter((line) => line.timestamp <= reviewedThrough)
        : transcriptSnapshot,
      observedSpeakerLabels: speakerSnapshot,
      lastHeartbeatAt: previousHeartbeatAt,
      now: heartbeatNow,
      priorInterventions: [...precedingFinalReviews.map((entry) => entry.timelineEntry).reverse(), ...timeline],
      currentReviewMarkdown: mostRecentFinal?.reviewVersion.markdown ?? reviewMarkdown,
      reviewVersions: [...precedingFinalReviews.map((entry) => entry.reviewVersion).reverse(), ...reviewVersions],
      meetingStartedAt,
      isPaused,
      heartbeatCount: heartbeatCount + precedingFinalReviews.length
    });

    setIsHeartbeatRunning(true);
    isHeartbeatRunningRef.current = true;
    setHeartbeatError(null);
    setBlockerCue(null);
    blockerAbortControllerRef.current?.abort();
    blockerAbortControllerRef.current = null;
    setIsBlockerCheckRunning(false);
    if (useJevReviewGate && intent === "automatic") {
      setEphemeralReminder(input.participation.reminder);
    }

    const scheduleHeartbeat = (pendingSince?: number) => {
      const nextAt = Date.now() + heartbeatIntervalSecondsRef.current * 1000;
      setNextHeartbeatAt(pendingSince === undefined ? nextAt : Math.min(
        nextAt, Math.max(Date.now() + 1_000, pendingSince + MAX_UNREVIEWED_SPEECH_MS)
      ));
    };
    const finishQuietHeartbeat = () => {
      setHeartbeatCount((count) => count + 1);
      scheduleHeartbeat(pending[0]?.timestamp);
    };
    const finishHeartbeat = (output: FacilitatorOutput) => {
      const demoReminder = !finalReview && transcriptModeRef.current === "demo" &&
        demoWaitingForParticipation && input.participation.reminder === DEMO_PARTICIPATION_REMINDER
        ? DEMO_PARTICIPATION_REMINDER ?? undefined
        : undefined;
      const localReminder = demoReminder ?? (
        useJevReviewGate && !output.ephemeralReminder && !reminderFromOutput(output)
          ? input.participation.reminder ?? undefined
          : undefined
      );
      const covered = output.source !== "local-fallback" ? reviewedThrough : undefined;
      const applied = applyHeartbeatOutput(
        output,
        heartbeatNow,
        localReminder,
        useJevReviewGate ? covered : overflowing ? reviewedThrough : undefined
      );
      if (covered !== undefined) lastPiReviewedAtRef.current = covered;
      lastReviewedAtRef.current = !useJevReviewGate && overflowing ? reviewedThrough : heartbeatNow;
      setHeartbeatCount((count) => count + 1);
      setLastHeartbeatAt(heartbeatNow);
      if (!finalReview && overflowing && (covered !== undefined || !useJevReviewGate)) {
        setNextHeartbeatAt(Date.now() + 1_000);
      } else if (!finalReview) {
        scheduleHeartbeat();
      }
      return { ...applied, reviewedThrough };
    };

    const checkJev = async (reviewGate = false): Promise<JevReviewDecision> => {
      const blockerController = new AbortController();
      blockerAbortControllerRef.current = blockerController;
      setIsBlockerCheckRunning(true);
      const { signal } = blockerController;
      const blockerTimeout = window.setTimeout(
        () => blockerController.abort(),
        BLOCKER_REQUEST_TIMEOUT_MS
      );
      const agendaItem = input.meeting.agenda.find(
        (item) => item.id === activeAgendaItemId && !item.done
      ) ?? input.agendaProgress.active;
      try {
        const decision = await requestJevDecision(
          input.meeting.goal,
          agendaItem?.title ?? null,
          reviewGate ? input.transcriptDelta : input.transcriptDelta.slice(-MAX_BLOCKER_TRANSCRIPT_LINES),
          signal,
          reviewGate
        );
        if (
          signal.aborted ||
          !shouldApplyHeartbeatResult() ||
          endingSessionRef.current ||
          isPausedRef.current
        ) {
          return "unavailable";
        }
        const line = decision.line;
        if (line) {
          const previous = lastBlockerCueRef.current;
          if (previous?.meetingStartedAt !== heartbeatSessionStartedAt || previous.lineId !== line.id) {
            lastBlockerCueRef.current = {
              meetingStartedAt: heartbeatSessionStartedAt,
              lineId: line.id
            };
            const quote = line.text.length > 200 ? `${line.text.slice(0, 199)}…` : line.text;
            setBlockerCue(quote);
          }
        }
        return decision.review;
      } finally {
        window.clearTimeout(blockerTimeout);
        if (blockerAbortControllerRef.current === blockerController) {
          blockerAbortControllerRef.current = null;
          setIsBlockerCheckRunning(false);
        }
      }
    };

    let controller: AbortController | null = null;
    let timeout: number | undefined;
    try {
      if (mostRecentFinal?.output.source === "local-fallback") {
        const output = await runLocalHeartbeatInBrowser({
          ...input,
          currentReviewMarkdown: mostRecentFinal.reviewVersion.markdown
        });
        if (!shouldApplyHeartbeatResult()) return;
        return finishHeartbeat({ ...output, adapterNotice: mostRecentFinal.output.adapterNotice });
      }
      if (policy === "skip") {
        finishQuietHeartbeat();
        return;
      }
      if (policy === "check") {
        const decision = await checkJev(true);
        if (!shouldApplyHeartbeatResult() || endingSessionRef.current || isPausedRef.current) return;
        if (decision === "skip") {
          lastJevCheckedAtRef.current = latestLineAt;
          finishQuietHeartbeat();
          return;
        }
      }

      const activeController = new AbortController();
      controller = activeController;
      heartbeatAbortControllerRef.current = activeController;
      timeout = window.setTimeout(() => {
        activeController.abort();
      }, getClientPiTimeoutMs());
      const heartbeatResponse = fetch("/api/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: activeController.signal,
        body: JSON.stringify({
          meeting: input.meeting,
          transcript: input.transcript,
          observedSpeakerLabels: input.participation.observedLabels,
          lastHeartbeatAt: previousHeartbeatAt,
          now: heartbeatNow,
          priorInterventions: input.priorInterventions,
          currentReviewMarkdown: input.currentReviewMarkdown,
          reviewVersions: input.reviewVersions,
          meetingStartedAt,
          isPaused,
          heartbeatCount: input.runtime.heartbeatCount
        })
      });
      if (policy === "run" && !finalReview && jevMode !== "off" && input.transcriptDelta.length > 0) {
        void checkJev();
      }
      const response = await heartbeatResponse;
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          error?: string;
          piRequired?: boolean;
        } | null;
        const heartbeatError = new Error(
          errorBody?.error ?? `Heartbeat route returned ${response.status}`
        );
        (heartbeatError as Error & { piRequired?: boolean }).piRequired =
          errorBody?.piRequired === true;
        throw heartbeatError;
      }

      const routeOutput = normalizeHeartbeatRouteOutput(await response.json());
      if (!routeOutput) {
        throw new Error("Heartbeat route returned invalid facilitator output");
      }
      if (isClientStrictPiRequired() && routeOutput.source === "local-fallback") {
        throw new Error(
          strictPiFallbackMessage("Pi heartbeat", routeOutput.adapterNotice)
        );
      }
      const output =
        routeOutput.source === "local-fallback"
          ? {
              ...(await runLocalHeartbeatInBrowser({
                ...input,
                currentReviewMarkdown: mostRecentFinal?.reviewVersion.markdown ?? reviewMarkdown
              })),
              adapterNotice: routeOutput.adapterNotice
            }
          : routeOutput;
      if (!shouldApplyHeartbeatResult()) {
        return;
      }
      return finishHeartbeat(output);
    } catch (error) {
      if (!shouldApplyHeartbeatResult()) {
        return;
      }
      const message = capText(
        error instanceof Error ? error.message : String(error),
        MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
      );
      setHeartbeatError(
        isAbortError(error)
          ? `Pi heartbeat timed out after ${getClientPiTimeoutMs()}ms`
          : message
      );
      if (
        isClientStrictPiRequired() ||
        (error as Error & { piRequired?: boolean })?.piRequired === true
      ) {
        setNextHeartbeatAt(
          Date.now() + heartbeatIntervalSecondsRef.current * 1000
        );
        return;
      }

      const fallbackOutput = await runLocalHeartbeatInBrowser({
        ...input,
        currentReviewMarkdown: mostRecentFinal?.reviewVersion.markdown ?? reviewMarkdown
      });
      if (!shouldApplyHeartbeatResult()) {
        return;
      }
      return finishHeartbeat(fallbackOutput);
    } finally {
      window.clearTimeout(timeout);
      if (
        controller &&
        heartbeatAbortControllerRef.current?.signal === controller.signal
      ) {
        heartbeatAbortControllerRef.current = null;
      }
      if (heartbeatRunTokenRef.current === runToken) {
        setIsHeartbeatRunning(false);
        isHeartbeatRunningRef.current = false;
      }
    }
  }, [
    activeAgendaItemId,
    applyHeartbeatOutput,
    demoWaitingForParticipation,
    isDemoMeeting,
    jevMode,
    meeting,
    meetingStartedAt,
    observedSpeakerLabels,
    phase,
    isPaused,
    timeline,
    transcript,
    reviewMarkdown,
    reviewVersions,
    heartbeatCount,
    useJevReviewGate
  ]);

  async function initializeReviewDocument(
    configuredMeeting: MeetingConfig
  ): Promise<InitialReviewDocument> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
    }, getClientPiTimeoutMs());
    try {
      const response = await fetch("/api/review-document/init", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        signal: controller.signal,
        body: JSON.stringify({ meeting: configuredMeeting })
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          error?: string;
          piRequired?: boolean;
        } | null;
        const initError = new Error(
          payload?.error ?? `Review initialization returned ${response.status}`
        );
        (initError as Error & { piRequired?: boolean }).piRequired =
          payload?.piRequired === true;
        throw initError;
      }

      const document = normalizeInitialReviewDocument(
        await response.json(),
        configuredMeeting
      );
      if (isClientStrictPiRequired() && document.source === "local-fallback") {
        throw new Error(
          strictPiFallbackMessage("Pi initial review", document.adapterNotice)
        );
      }

      return document;
    } catch (error) {
      const message = capText(
        error instanceof Error ? error.message : String(error),
        MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
      );
      if (
        isClientStrictPiRequired() ||
        (error as Error & { piRequired?: boolean })?.piRequired === true
      ) {
        throw new Error(
          isAbortError(error)
            ? `Pi initial review timed out after ${getClientPiTimeoutMs()}ms`
            : message
        );
      }

      return {
        source: "local-fallback",
        markdown: createInitialReviewMarkdown(configuredMeeting),
        summary: "Local fallback initialized the meeting review document.",
        adapterNotice: message
      };
    } finally {
      window.clearTimeout(timeout);
    }
  }

  const stopScriptedDemo = useCallback(() => {
    for (const timer of demoTimeoutsRef.current) {
      clearTimeout(timer);
    }
    demoTimeoutsRef.current = [];
    setIsDemoRunning(false);
    setDemoAutoPlaying(false);
  }, []);

  function invalidatePendingHeartbeat() {
    heartbeatRunTokenRef.current += 1;
    heartbeatAbortControllerRef.current?.abort();
    heartbeatAbortControllerRef.current = null;
    blockerAbortControllerRef.current?.abort();
    blockerAbortControllerRef.current = null;
    isHeartbeatRunningRef.current = false;
    setIsHeartbeatRunning(false);
    setBlockerCue(null);
    setIsBlockerCheckRunning(false);
  }

  async function openMeetingLog(id: string) {
    // "End & review" owns the session until it navigates; switching now would let it end
    // the old meeting and then yank the user out of the one they just opened.
    if (endingSessionRef.current) return;
    try {
      if (phase === "meeting" && meetingLogIdRef.current !== id) {
        const checkpointed = await checkpointCurrentMeetingBeforeLeaving();
        if (!checkpointed) {
          return;
        }
      }
      const response = await fetch(`/api/meetings/${encodeURIComponent(id)}`);
      if (!response.ok) {
        throw new Error(`Meeting log returned ${response.status}`);
      }
      const snapshot = (await response.json()) as ClientMeetingLogSnapshot;
      setSelectedMeetingLog(snapshot);

      if (snapshot.metadata.status === "ended") {
        invalidatePendingHeartbeat();
        navigateToMeetingReview(id);
        return;
      }

      restoreMeetingFromSnapshot(snapshot);
    } catch (error) {
      setLogStatus(cappedStatusText("Meeting restore failed: ", error));
    }
  }

  function restoreMeetingFromSnapshot(snapshot: ClientMeetingLogSnapshot) {
    invalidatePendingHeartbeat();
    meetingStartInFlightRef.current = false;
    meetingStartAttemptRef.current += 1;
    endingSessionRef.current = false;
    setIsEndingSession(false);
    setReviewHandoffUrl(null);
    const restoredState = snapshot.metadata.state ?? fallbackStateFromSnapshot(snapshot);
    const restoredDemo = snapshot.events.some(
      (event) => event.type === "meeting_started" &&
        isRecord(event.payload) && event.payload.mode === SCRIPTED_DEMO_MODE
    );
    const restoredMeeting = meetingWithLoggedAgendaState(
      restoredDemo
        ? { ...restoredState.meeting, heartbeatIntervalSeconds: DEMO_HEARTBEAT_INTERVAL_SECONDS }
        : restoredState.meeting,
      snapshot.events
    );
    const restoredTranscript = mergeTranscriptLines(
      restoredState.transcript,
      snapshot.transcript
    );
    const materializedVersions =
      mergeReviewVersions(restoredState.reviewVersions, snapshot.reviewVersions);
    const loggedReviewVersions = heartbeatReviewVersionsFromEvents(
      snapshot.events
    ).filter(
      (loggedVersion) =>
        !materializedVersions.some((version) =>
          isSameMaterializedReviewVersion(version, loggedVersion)
        )
    );
    const restoredVersions = mergeReviewVersions(
      materializedVersions,
      loggedReviewVersions
    );
    const restoredTimeline = mergeTimelineEntriesWithEvents(
      restoredState.timeline,
      snapshot.events
    );
    const restoredCurrentOutput = mergeCurrentOutputWithHeartbeatEvents(
      restoredState.currentOutput,
      restoredState.timeline,
      snapshot.events
    );
    const latestRestoredVersion = restoredVersions[0] ?? null;
    const restoredReviewMarkdown =
      latestRestoredVersion?.markdown ||
      snapshot.metadata.latestReviewMarkdown ||
      restoredState.reviewMarkdown ||
      createInitialReviewMarkdown(restoredMeeting);
    const fallbackReviewVersion: ReviewVersion = {
      id: `${snapshot.metadata.startedAt}-initial-review`,
      timestamp: snapshot.metadata.startedAt,
      source: "initial",
      markdown: restoredReviewMarkdown,
      summary: "Initial meeting review document."
    };
    const effectiveReviewVersions =
      restoredVersions.length > 0 ? restoredVersions : [fallbackReviewVersion];
    const effectiveReviewVersionId =
      latestRestoredVersion?.id ??
      (effectiveReviewVersions.some(
        (version) => version.id === restoredState.currentReviewVersionId
      )
        ? restoredState.currentReviewVersionId
        : effectiveReviewVersions[0]?.id ?? fallbackReviewVersion.id);
    const paused =
      snapshot.metadata.status === "paused" || snapshot.metadata.isPaused;
    const nowMs = Date.now();
    const lastBeat = Math.max(
      restoredState.lastHeartbeatAt || snapshot.metadata.startedAt,
      latestHeartbeatTimestamp(snapshot)
    );
    const nextBeat = paused
      ? restoredState.nextHeartbeatAt
      : nowMs +
        Math.max(
          0,
          restoredMeeting.heartbeatIntervalSeconds * 1000 -
            Math.max(0, nowMs - lastBeat)
        );

    stopMic();
    stopScriptedDemo();
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    transcriptStoreRef.current.replace(restoredTranscript);
    reviewLastUpdatedAtRef.current = latestRestoredVersion?.timestamp ?? nowMs;
    meetingLogIdRef.current = snapshot.metadata.id;
    setMeetingLogId(snapshot.metadata.id);
    setDemoMeetingMode(restoredDemo);
    setMeeting(restoredMeeting);
    setMeetingDraft(restoredMeeting);
    setAgendaText(restoredMeeting.agenda.map((item) => item.title).join("\n"));
    setParticipantsText(
      restoredMeeting.participants
        .map((participant) =>
          participant.role
            ? `${participant.name} - ${participant.role}`
            : participant.name
        )
        .join("\n")
    );
    setTranscript(restoredTranscript);
    setTranscriptModeState(restoredDemo ? "demo" : "mic");
    setCurrentOutput(restoredCurrentOutput);
    setTimeline(restoredTimeline);
    lastReviewedAtRef.current = lastBeat;
    lastPiReviewedAtRef.current = latestPiReviewThrough(snapshot);
    lastJevCheckedAtRef.current = lastPiReviewedAtRef.current;
    heartbeatSnapshotAtRef.current = lastBeat;
    setLastHeartbeatAt(lastBeat);
    setNextHeartbeatAt(nextBeat);
    const restoredStartedAt =
      restoredState.meetingStartedAt || snapshot.metadata.startedAt;
    meetingStartedAtRef.current = restoredStartedAt;
    setMeetingStartedAt(restoredStartedAt);
    setHeartbeatCount(
      Math.max(
        restoredState.heartbeatCount,
        heartbeatEventCount(snapshot.events),
        restoredTimeline.length
      )
    );
    isPausedRef.current = paused;
    setIsPaused(paused);
    setReviewMarkdown(restoredReviewMarkdown);
    setReviewVersions(effectiveReviewVersions);
    setCurrentReviewVersionId(effectiveReviewVersionId);
    setActiveAgendaItemId(
      restoredMeeting.agenda.some(
        (item) => item.id === restoredState.activeAgendaItemId && !item.done
      )
        ? restoredState.activeAgendaItemId
        : restoredMeeting.agenda.find((item) => !item.done)?.id ??
          restoredMeeting.agenda[0]?.id ??
          null
    );
    setEphemeralReminder(null);
    setHeartbeatError(null);
    setSelectedMeetingLog(snapshot);
    setIsPastMeetingsOpen(false);
    setLogStatus(`Resumed session: ${snapshot.metadata.id}`);
    setPhaseState("meeting");

    if (!paused && !restoredDemo) {
      void startMic(restoredMeeting.expectedParticipants);
    }
  }

  async function endMeetingSession() {
    if (isEndingSession || endingSessionRef.current) {
      return;
    }
    endingSessionRef.current = true;
    setIsEndingSession(true);
    blockerAbortControllerRef.current?.abort();
    setBlockerCue(null);

    const id = await waitForMeetingLogId(meetingLogIdRef, 2500);
    if (!id) {
      endingSessionRef.current = false;
      setIsEndingSession(false);
      setLogStatus("End session blocked: local session log is not ready yet.");
      return;
    }

    if (isHeartbeatRunningRef.current) {
      setLogStatus("Cancelling current heartbeat before ending session...");
      invalidatePendingHeartbeat();
    }

    setLogStatus("Ending session...");
    let meetingEndLogged = false;
    try {
      await stopMicAndFlushFinalSegment();
      stopScriptedDemo();
      const finalReviews: HeartbeatReview[] = [];
      const finalLineAt = transcriptStoreRef.current.getLines().at(-1)?.timestamp ?? 0;
      let applied = await runHeartbeat("final");
      while (applied) {
        finalReviews.push(applied);
        if (finalLineAt <= applied.reviewedThrough) break;
        applied = await runHeartbeat("final", finalReviews);
      }
      const finalReview = finalReviews.at(-1);
      const endedAt = Math.max(
        Date.now(), transcriptStoreRef.current.getLines().at(-1)?.timestamp ?? 0,
        finalReview?.reviewVersion.timestamp ?? 0
      );
      isPausedRef.current = true;
      setIsPaused(true);
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      await flushPendingLogEvents(id);
      const state = buildPersistedMeetingState({
        status: "ended",
        isPaused: true,
        endedAt,
        updatedAt: endedAt,
        ...(finalReview ? {
          currentOutput: finalReview.output,
          reviewMarkdown: finalReview.reviewVersion.markdown,
          currentReviewVersionId: finalReview.reviewVersion.id,
          reviewVersions: [...finalReviews.map((entry) => entry.reviewVersion).reverse(), ...reviewVersions],
          timeline: [...finalReviews.map((entry) => entry.timelineEntry).reverse(), ...timeline],
          lastHeartbeatAt: finalReview.reviewVersion.timestamp,
          heartbeatCount: heartbeatCount + finalReviews.length,
          meeting: {
            ...meeting,
            agenda: finalReviews.reduce(
              (agenda, entry) => applyLoggedAgendaActions(agenda, entry.output.agendaActions),
              meeting.agenda
            )
          }
        } : {})
      });
      await sendMeetingLogEvent(id, {
        type: "meeting_ended",
        timestamp: endedAt,
        payload: { endedAt }
      });
      meetingEndLogged = true;
      await sendMeetingState(id, {
        status: "ended",
        isPaused: true,
        endedAt,
        updatedAt: endedAt,
        state
      });
      await refreshPastMeetings();
      setReviewHandoffUrl(`/meetings/${encodeURIComponent(id)}`);
      navigateToMeetingReview(id);
    } catch (error) {
      if (meetingEndLogged) {
        const handoffUrl = `/meetings/${encodeURIComponent(id)}`;
        endingSessionRef.current = false;
        setIsEndingSession(false);
        setReviewHandoffUrl(handoffUrl);
        setLogStatus(
          cappedStatusText("Meeting ended; final state save failed: ", error)
        );
        return;
      }
      endingSessionRef.current = false;
      setIsEndingSession(false);
      setLogStatus(cappedStatusText("End session failed: ", error));
    }
  }

  const startScriptedDemo = useCallback((
    heartbeatIntervalSeconds = meeting.heartbeatIntervalSeconds
  ) => {
    stopScriptedDemo();
    stopMic();
    setTranscriptModeState("demo");
    setIsDemoRunning(true);
    logMeetingEvent("scripted_demo_started", {
      durationMs: DEMO_DURATION_MS,
      beats: DEMO_SCRIPT.length
    });

    for (const beat of DEMO_SCRIPT) {
      const timer = setTimeout(() => {
        addTranscriptLine(beat.text, beat.speaker, "simulated");
      }, beat.delayMs);
      demoTimeoutsRef.current.push(timer);
    }

    const finalTimer = setTimeout(() => {
      setIsDemoRunning(false);
      demoTimeoutsRef.current = [];
    }, DEMO_DURATION_MS + heartbeatIntervalSeconds * 1000);
    demoTimeoutsRef.current.push(finalTimer);
  }, [
    addTranscriptLine,
    logMeetingEvent,
    meeting.heartbeatIntervalSeconds,
    stopScriptedDemo
  ]);

  const launchDemo = useCallback(async () => {
    if (meetingStartInFlightRef.current) {
      return;
    }
    meetingStartInFlightRef.current = true;
    invalidatePendingHeartbeat();
    const initialHeartbeatToken = heartbeatRunTokenRef.current;
    const attemptId = meetingStartAttemptRef.current + 1;
    meetingStartAttemptRef.current = attemptId;
    endingSessionRef.current = false;
    setIsInitializingReview(true);
    setHeartbeatError(null);
    const demoMeeting: MeetingConfig = {
      title: "Launch readiness review",
      goal: "Leave with owners for every open launch risk.",
      context:
        "The product, support, engineering, and design leads are meeting before a product launch. Track the open risks, decisions, and owners as they talk.",
      agenda: DEMO_AGENDA.map((title, index) => ({
        id: `agenda-${index + 1}`,
        title,
        done: false
      })),
      expectedParticipants: DEMO_EXPECTED_PARTICIPANTS,
      participants: [...DEMO_PARTICIPANTS],
      heartbeatIntervalSeconds: DEMO_HEARTBEAT_INTERVAL_SECONDS
    };
    const startedAt = Date.now();
    const initialReview = createInitialReviewMarkdown(demoMeeting);
    const initialVersion: ReviewVersion = {
      id: `${startedAt}-pending-review`,
      timestamp: startedAt,
      source: "initial",
      markdown: initialReview,
      summary: "Prepared demo review."
    };

    stopScriptedDemo();
    stopMic();
    setDemoPlaybackSpeed(1);
    setTranscriptModeState("demo");
    setDemoMeetingMode(true);
    setMeeting(demoMeeting);
    setActiveAgendaItemId(
      demoMeeting.agenda.find((item) => !item.done)?.id ??
        demoMeeting.agenda[0]?.id ??
        null
    );
    setPhaseState("meeting");
    meetingStartedAtRef.current = startedAt;
    setMeetingStartedAt(startedAt);
    setHeartbeatCount(0);
    isPausedRef.current = false;
    setIsPaused(false);
    reviewLastUpdatedAtRef.current = startedAt;
    setReviewMarkdown(initialReview);
    setReviewVersions([initialVersion]);
    setCurrentReviewVersionId(initialVersion.id);
    setEphemeralReminder(null);
    setCurrentOutput({
      source: "local-fallback",
      cards: [
        {
          id: "demo-armed",
          kind: "heartbeat",
          title: "Scripted meeting started",
          body: "The review updates as the meeting transcript comes in.",
          priority: "medium"
        }
      ],
      summary: initialVersion.summary,
      nextHeartbeatHint: `First pulse will arrive at ${demoMeeting.heartbeatIntervalSeconds} seconds.`,
      reviewMarkdown: initialReview,
      agendaActions: [],
      uiActions: [],
      ephemeralReminder: null
    });
    transcriptStoreRef.current.clear();
    setTranscript([]);
    setTimeline([]);
    lastReviewedAtRef.current = startedAt;
    lastPiReviewedAtRef.current = startedAt;
    lastJevCheckedAtRef.current = startedAt;
    heartbeatSnapshotAtRef.current = startedAt;
    setLastHeartbeatAt(startedAt);
    setNextHeartbeatAt(startedAt + demoMeeting.heartbeatIntervalSeconds * 1000);
    void createMeetingLogFor(demoMeeting, startedAt, [
      {
        type: "meeting_started",
        timestamp: startedAt,
        payload: { meeting: demoMeeting, mode: SCRIPTED_DEMO_MODE }
      }
    ]);
    setIsInitializingReview(false);

    void initializeReviewDocument(demoMeeting)
      .then((initialDocument) => {
        if (
          meetingStartAttemptRef.current !== attemptId ||
          meetingStartedAtRef.current !== startedAt ||
          heartbeatRunTokenRef.current !== initialHeartbeatToken ||
          endingSessionRef.current
        ) {
          return;
        }
        const initializedAt = Date.now();
        if (reviewLastUpdatedAtRef.current > startedAt) {
          return;
        }
        const initializedVersion: ReviewVersion = {
          id: `${initializedAt}-initial-review`,
          timestamp: initializedAt,
          source: initialDocument.source,
          model: initialDocument.model,
          markdown: initialDocument.markdown,
          summary: initialDocument.summary
        };
        reviewLastUpdatedAtRef.current = initializedAt;
        setReviewMarkdown(initialDocument.markdown);
        setReviewVersions((versions) => [initializedVersion, ...versions]);
        setCurrentReviewVersionId(initializedVersion.id);
        setCurrentOutput((current) => ({
          source: initialDocument.source,
          model: initialDocument.model,
          cards:
            current?.cards.length
              ? current.cards
              : [
                  {
                    id: "demo-armed",
                    kind: "heartbeat",
                    title: "Scripted meeting started",
                    body: "The review updates as the meeting transcript comes in.",
                    priority: "medium"
                  }
                ],
          summary: initialDocument.summary,
          nextHeartbeatHint:
            current?.nextHeartbeatHint ??
            `First pulse will arrive at ${demoMeeting.heartbeatIntervalSeconds} seconds.`,
          reviewMarkdown: initialDocument.markdown,
          agendaActions: current?.agendaActions ?? [],
          uiActions: current?.uiActions ?? [],
          ephemeralReminder: current?.ephemeralReminder ?? null,
          adapterNotice: initialDocument.adapterNotice
        }));
        logMeetingEvent(
          "review_initialized",
          { reviewVersion: initializedVersion },
          initializedAt
        );
      })
      .catch((error) => {
        if (
          meetingStartAttemptRef.current !== attemptId ||
          heartbeatRunTokenRef.current !== initialHeartbeatToken ||
          endingSessionRef.current ||
          reviewLastUpdatedAtRef.current > startedAt
        ) {
          return;
        }
        const message = cappedErrorText(error);
        setHeartbeatError(message);
        setLogStatus(
          capText(
            `Demo review setup failed: ${message}`,
            MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
          )
        );
        logMeetingEvent(
          "review_initialization_failed",
          { message },
          Date.now()
        );
      });
  }, [createMeetingLogFor, logMeetingEvent, stopScriptedDemo]);

  useEffect(() => {
    const refreshClock = () => {
      setNow(Date.now());
    };
    refreshClock();
    const timer = setInterval(refreshClock, 1000);
    document.addEventListener("visibilitychange", refreshClock);
    window.addEventListener("focus", refreshClock);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshClock);
      window.removeEventListener("focus", refreshClock);
    };
  }, []);

  useEffect(() => {
    if (
      phase === "meeting" &&
      !isPaused &&
      nextHeartbeatAt > 0 &&
      now >= nextHeartbeatAt &&
      !isHeartbeatRunningRef.current
    ) {
      void runHeartbeat("automatic");
    }
  }, [isPaused, nextHeartbeatAt, now, phase, runHeartbeat]);

  useEffect(() => {
    if (!useJevReviewGate || phase !== "meeting" || isPaused) return;
    const oldestPending = transcript.find((line) => line.timestamp > lastPiReviewedAtRef.current);
    if (oldestPending) {
      const deadline = oldestPending.timestamp + MAX_UNREVIEWED_SPEECH_MS;
      setNextHeartbeatAt((scheduled) => Math.min(scheduled, deadline));
    }
  }, [isPaused, phase, transcript, useJevReviewGate]);

  useEffect(() => {
    return () => {
      heartbeatRunTokenRef.current += 1;
      heartbeatAbortControllerRef.current?.abort();
      blockerAbortControllerRef.current?.abort();
      blockerAbortControllerRef.current = null;
      micStopRequestedRef.current = true;
      clearMicReconnectTimer();
      void cleanupMicResources();
    };
  }, []);

  useEffect(() => {
    const mediaDevices = navigator.mediaDevices;
    if (
      !mediaDevices?.addEventListener ||
      !mediaDevices.removeEventListener
    ) {
      return;
    }

    const handleDeviceChange = () => {
      void restartMicAfterDeviceChange();
    };
    mediaDevices.addEventListener("devicechange", handleDeviceChange);

    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, []);

  useEffect(() => {
    if (!isMicRunning) {
      return;
    }
    const client = transcriptionClientRef.current;
    if (typeof client?.configureExpectedParticipants !== "function") {
      return;
    }
    client.configureExpectedParticipants(meeting.expectedParticipants);
  }, [isMicRunning, meeting.expectedParticipants]);

  useEffect(() => {
    return () => {
      stopScriptedDemo();
    };
  }, [stopScriptedDemo]);

  useEffect(() => {
    let active = true;
    let permissionStatus: PermissionStatus | null = null;

    async function readMicPermission() {
      if (!navigator.permissions?.query) {
        if (active) {
          setMicPermissionStatus("permission API unavailable");
        }
        return;
      }

      try {
        const queriedPermissionStatus = await navigator.permissions.query({
          name: "microphone" as PermissionName
        });
        if (!active) {
          return;
        }
        permissionStatus = queriedPermissionStatus;
        const update = () => {
          setMicPermissionStatus(permissionStatus?.state ?? "permission unknown");
        };
        update();
        permissionStatus.onchange = update;
      } catch {
        if (active) {
          setMicPermissionStatus("permission API unavailable");
        }
      }
    }

    void readMicPermission();

    return () => {
      active = false;
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    followTranscriptRef.current = true;
  }, [meetingStartedAt, phase]);

  useLayoutEffect(() => {
    const feed = transcriptFeedRef.current;
    if (feed && followTranscriptRef.current) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [meetingStartedAt, partialTranscript, phase, transcript.length]);

  useEffect(() => {
    if (phase === "dashboard" || phase === "setup") {
      void refreshPastMeetings();
    }
  }, [phase, refreshPastMeetings]);

  useEffect(() => {
    if (phase !== "meeting" || !meetingLogId || endingSessionRef.current) {
      return;
    }

    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }

    const state = buildPersistedMeetingState();
    autosaveTimerRef.current = setTimeout(() => {
      void sendMeetingState(meetingLogId, {
        status: state.status,
        isPaused: state.isPaused,
        updatedAt: state.updatedAt,
        state
      }).catch((error) => {
        setLogStatus(cappedStatusText("Session save failed: ", error));
      });
    }, 350);

    return () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [buildPersistedMeetingState, meetingLogId, phase]);

  async function startMeeting() {
    if (meetingStartInFlightRef.current) {
      return;
    }
    meetingStartInFlightRef.current = true;
    invalidatePendingHeartbeat();
    endingSessionRef.current = false;
    const attemptId = meetingStartAttemptRef.current + 1;
    meetingStartAttemptRef.current = attemptId;
    const configuredMeeting = configuredDraftMeeting;
    setIsInitializingReview(true);
    setHeartbeatError(null);
    let initialDocument: InitialReviewDocument;
    try {
      initialDocument = await initializeReviewDocument(configuredMeeting);
    } catch (error) {
      if (meetingStartAttemptRef.current !== attemptId) {
        meetingStartInFlightRef.current = false;
        return;
      }
      const message = cappedErrorText(error);
      setHeartbeatError(message);
      setLogStatus(
        capText(
          `Meeting start blocked: ${message}`,
          MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
        )
      );
      setIsInitializingReview(false);
      meetingStartInFlightRef.current = false;
      return;
    }
    if (meetingStartAttemptRef.current !== attemptId) {
      meetingStartInFlightRef.current = false;
      return;
    }
    setIsInitializingReview(false);
    meetingStartInFlightRef.current = false;

    setDemoMeetingMode(false);
    setMeeting(configuredMeeting);
    setActiveAgendaItemId(
      configuredMeeting.agenda.find((item) => !item.done)?.id ??
        configuredMeeting.agenda[0]?.id ??
        null
    );
    setPhaseState("meeting");
    const startedAt = Date.now();
    const initialReview = initialDocument.markdown;
    const initialVersion: ReviewVersion = {
      id: `${startedAt}-initial-review`,
      timestamp: startedAt,
      source: initialDocument.source,
      model: initialDocument.model,
      markdown: initialReview,
      summary: initialDocument.summary
    };
    meetingStartedAtRef.current = startedAt;
    setMeetingStartedAt(startedAt);
    setHeartbeatCount(0);
    isPausedRef.current = false;
    setIsPaused(false);
    reviewLastUpdatedAtRef.current = startedAt;
    setReviewMarkdown(initialReview);
    setReviewVersions([initialVersion]);
    setCurrentReviewVersionId(initialVersion.id);
    setEphemeralReminder(null);
    setCurrentOutput({
      source: initialDocument.source,
      model: initialDocument.model,
      cards: [
        {
          id: "initial-heartbeat",
          kind: "heartbeat",
          title: "Document ready",
          body:
            "The initialized review document is ready; the next heartbeat will revise it from the full file.",
          priority: "medium"
        }
      ],
      summary: initialDocument.summary,
      nextHeartbeatHint: "Use Run heartbeat now for a live check.",
      reviewMarkdown: initialReview,
      agendaActions: [],
      uiActions: [],
      ephemeralReminder: null
    });
    lastReviewedAtRef.current = startedAt;
    lastPiReviewedAtRef.current = startedAt;
    lastJevCheckedAtRef.current = startedAt;
    heartbeatSnapshotAtRef.current = startedAt;
    setLastHeartbeatAt(startedAt);
    setNextHeartbeatAt(
      startedAt + configuredMeeting.heartbeatIntervalSeconds * 1000
    );
    setTranscriptModeState("mic");
    void startMic(configuredMeeting.expectedParticipants);
    void createMeetingLogFor(configuredMeeting, startedAt, [
      {
        type: "meeting_started",
        timestamp: startedAt,
        payload: { meeting: configuredMeeting, mode: "manual" }
      },
      {
        type: "review_initialized",
        timestamp: startedAt,
        payload: { reviewVersion: initialVersion }
      }
    ]);
  }

  function addDemoLine() {
    const text = demoLine || demoSnippets[transcript.length % demoSnippets.length];
    addTranscriptLine(text, demoSpeaker, "simulated");
    setDemoLine("");
  }

  function clearMicReconnectTimer() {
    if (micReconnectTimerRef.current) {
      clearTimeout(micReconnectTimerRef.current);
      micReconnectTimerRef.current = null;
    }
  }

  function scheduleMicReconnect(expectedParticipants: number) {
    if (
      micStopRequestedRef.current ||
      transcriptModeRef.current !== "mic" ||
      phaseRef.current !== "meeting" ||
      endingSessionRef.current ||
      micReconnectTimerRef.current
    ) {
      return;
    }

    setMicStatus("Reconnecting local transcription stream");
    const delayMs = micReconnectDelayMs(micReconnectAttemptRef.current);
    micReconnectAttemptRef.current += 1;
    micReconnectTimerRef.current = setTimeout(() => {
      micReconnectTimerRef.current = null;
      if (
        micStopRequestedRef.current ||
        transcriptModeRef.current !== "mic" ||
        phaseRef.current !== "meeting" ||
        endingSessionRef.current
      ) {
        return;
      }
      void startMic(expectedParticipants, true);
    }, delayMs);
  }

  async function startMic(
    expectedParticipants = meeting.expectedParticipants,
    reconnecting = false
  ) {
    if (isDemoMeetingRef.current) return;
    if (transcriptModeRef.current === "demo") {
      stopScriptedDemo();
    }
    setTranscriptModeState("mic");

    if (transcriptionClientRef.current || micFlushRef.current) {
      return;
    }

    setPartialTranscript("");
    setMicFallback("");
    if (!reconnecting) {
      setMicError("");
    }
    clearMicReconnectTimer();
    micStopRequestedRef.current = false;
    setIsMicRequested(true);
    const startToken = micStartTokenRef.current + 1;
    micStartTokenRef.current = startToken;
    let client: LocalTranscriptionClient | null = null;
    try {
      setMicStatus("Requesting browser microphone permission");
      client = new LocalTranscriptionClient({
        expectedParticipants,
        speakerLabelOffset: highestSpeakerNumber(
          transcriptStoreRef.current
            .getLines()
            .map((line) => line.speakerLabel)
        ),
        onPartial: (text) => {
          if (micStartTokenRef.current === startToken) setPartialTranscript(text);
        },
        onSpeakerMerge: (merge) => {
          if (micStartTokenRef.current !== startToken ||
              !transcriptStoreRef.current.mergeSpeakers(merge)) return;
          if (currentMicSpeakerRef.current === merge.fromLabel) {
            currentMicSpeakerRef.current = merge.toLabel;
            setCurrentMicSpeaker(merge.toLabel);
          }
          setTranscript(transcriptStoreRef.current.getLines());
          logMeetingEvent("speaker_merge", merge);
        },
        onSegment: (segment) => {
          if (micStartTokenRef.current !== startToken) {
            return;
          }
          setMicError("");
          micReconnectAttemptRef.current = 0;
          const safeSpeakerLabel =
            normalizeSpeakerLabel(segment.speakerLabel) ?? "Speaker 1";
          currentMicSpeakerRef.current = safeSpeakerLabel;
          setCurrentMicSpeaker(safeSpeakerLabel);
          addTranscriptLine(
            segment.text,
            safeSpeakerLabel,
            "speech",
            segment.confidence
          );
        },
        onStatus: (status) => {
          if (micStartTokenRef.current !== startToken) {
            return;
          }
          if (status.status === "fallback") setMicFallback(status.message);
          // The socket opening proves nothing: an engine that fails to load accepts and then
          // closes. Only a ready engine resets the reconnect backoff.
          if (status.status === "ready") micReconnectAttemptRef.current = 0;
          const observed = status.observedSpeakerLabels;
          if (observed && observed.length > 0) {
            const latest = latestNormalizedSpeakerLabel(observed);
            if (latest) {
              currentMicSpeakerRef.current = latest;
              setCurrentMicSpeaker(latest);
            }
          }
          if (status.status === "closed") {
            setPartialTranscript("");
            setIsMicRunning(false);
            transcriptionClientRef.current = null;
            scheduleMicReconnect(expectedParticipants);
            if (!micStopRequestedRef.current) {
              return;
            }
          }
          setMicStatus(status.message);
        },
        onError: (message) => {
          if (micStartTokenRef.current !== startToken) {
            return;
          }
          setMicError(
            capText(
              `Transcription error: ${message}`,
              MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
            )
          );
        }
      });
      transcriptionClientRef.current = client;
      await client.start();
      if (
        micStartTokenRef.current !== startToken ||
        transcriptionClientRef.current !== client
      ) {
        await client.stop();
        return;
      }
      setIsMicRunning(true);
    } catch (error) {
      if (micStartTokenRef.current !== startToken) {
        void client?.stop();
        return;
      }
      const shouldRetry = isRetryableMicStartError(error);
      micStopRequestedRef.current = !shouldRetry;
      if (transcriptionClientRef.current === client) {
        void cleanupMicResources();
      } else {
        void client?.stop();
      }
      setIsMicRunning(false);
      setIsMicRequested(shouldRetry);
      setMicError(cappedErrorText(error));
      setMicStatus("Microphone is unavailable");
      if (shouldRetry) {
        scheduleMicReconnect(expectedParticipants);
      }
    }
  }

  function stopMic() {
    micStopRequestedRef.current = true;
    clearMicReconnectTimer();
    micReconnectAttemptRef.current = 0;
    micStartTokenRef.current += 1;
    void cleanupMicResources();
    setPartialTranscript("");
    setMicFallback("");
    currentMicSpeakerRef.current = "Speaker 1";
    setCurrentMicSpeaker("Speaker 1");
    setIsMicRunning(false);
    setIsMicRequested(false);
    setMicStatus("Local transcription idle");
  }

  async function restartMicAfterDeviceChange() {
    if (
      micStopRequestedRef.current ||
      transcriptModeRef.current !== "mic" ||
      phaseRef.current !== "meeting" ||
      endingSessionRef.current ||
      !transcriptionClientRef.current
    ) {
      return;
    }

    const restartToken = micStartTokenRef.current + 1;
    setMicStatus("Audio input devices changed; reconnecting local transcription");
    await stopMicAndFlushFinalSegment();

    if (
      micStartTokenRef.current !== restartToken ||
      transcriptModeRef.current !== "mic" ||
      phaseRef.current !== "meeting" ||
      endingSessionRef.current
    ) {
      return;
    }

    void startMic(expectedParticipantsRef.current, true);
  }

  function stopMicAndFlushFinalSegment() {
    if (micFlushRef.current) return micFlushRef.current;
    micStopRequestedRef.current = true;
    clearMicReconnectTimer();
    micReconnectAttemptRef.current = 0;
    const stopToken = micStartTokenRef.current;
    const flush = cleanupMicResources().finally(() => {
      micFlushRef.current = null;
      if (micStartTokenRef.current !== stopToken) return;
      micStartTokenRef.current += 1;
      currentMicSpeakerRef.current = "Speaker 1";
      setCurrentMicSpeaker("Speaker 1");
      setPartialTranscript("");
      setMicFallback("");
      setIsMicRunning(false);
      setIsMicRequested(false);
      setMicStatus("Local transcription idle");
    });
    micFlushRef.current = flush;
    return flush;
  }

  async function cleanupMicResources() {
    const client = transcriptionClientRef.current;
    transcriptionClientRef.current = null;
    await client?.stop();
  }

  // React may invoke a state updater more than once (StrictMode, rebasing). Callers run their
  // side effects through the returned guard so each logical update logs exactly once.
  function once(): (effect: () => void) => void {
    let done = false;
    return (effect) => {
      if (done) return;
      done = true;
      effect();
    };
  }

  function updateAgendaItem(id: string, done: boolean) {
    const sideEffect = once();
    setMeeting((current) => {
      const target = current.agenda.find((item) => item.id === id);
      if (!target || target.done === done) return current;
      sideEffect(() => logMeetingEvent("agenda_manual_update", { itemId: id, done }));
      return {
        ...current,
        agenda: current.agenda.map((item) => (item.id === id ? { ...item, done } : item))
      };
    });
  }

  function addAgendaItem(title: string, reason: string) {
    const trimmed = title.trim();
    if (!trimmed) return;
    if (agendaCountRef.current >= MAX_AGENDA_ITEMS) {
      setLogStatus(`Agenda limit reached (${MAX_AGENDA_ITEMS} items).`);
      return;
    }
    agendaItemSequenceRef.current += 1;
    agendaCountRef.current += 1;

    const item: AgendaItem = {
      id: `agenda-${Date.now()}-${agendaItemSequenceRef.current}`,
      title: trimmed,
      done: false
    };
    setMeeting((current) => {
      if (current.agenda.length >= MAX_AGENDA_ITEMS) {
        agendaCountRef.current = current.agenda.length;
        return current;
      }
      return {
        ...current,
        agenda: [...current.agenda, item]
      };
    });
    setActiveAgendaItemId((current) => current ?? item.id);
    logMeetingEvent("agenda_item_added", { item, reason });
  }

  function deleteAgendaItem(id: string, reason: string) {
    const sideEffect = once();
    setMeeting((current) => {
      const deleted = current.agenda.find((item) => item.id === id);
      if (!deleted) return current;
      const agenda = current.agenda.filter((item) => item.id !== id);
      agendaCountRef.current = agenda.length;
      sideEffect(() => {
        logMeetingEvent("agenda_item_deleted", { item: deleted, reason });
        setActiveAgendaItemId((activeId) =>
          activeId === id
            ? agenda.find((item) => !item.done)?.id ?? agenda[0]?.id ?? null
            : activeId
        );
      });
      return { ...current, agenda };
    });
  }

  function setRuntimeHeartbeatInterval(value: number) {
    if (isDemoMeeting) return;

    const seconds = clampFiniteNumber(
      value,
      meeting.heartbeatIntervalSeconds,
      MIN_HEARTBEAT_INTERVAL_SECONDS,
      MAX_HEARTBEAT_INTERVAL_SECONDS
    );
    if (seconds === meeting.heartbeatIntervalSeconds) return;
    const nowMs = Date.now();

    setMeeting((current) => ({
      ...current,
      heartbeatIntervalSeconds: seconds
    }));

    // Shift the pending heartbeat by the interval delta. Quiet (skipped) heartbeats reschedule
    // without touching lastHeartbeatAt, so nextHeartbeatAt is the reliable anchor.
    if (phase === "meeting" && nextHeartbeatAt > 0 && !isPaused) {
      const deltaMs = (seconds - meeting.heartbeatIntervalSeconds) * 1000;
      setNextHeartbeatAt(Math.max(nowMs, nextHeartbeatAt + deltaMs));
    }

    logMeetingEvent("heartbeat_interval_changed", { seconds });
  }

  function applyAgendaActions(actions: FacilitatorOutput["agendaActions"]) {
    setMeeting((current) => ({
      ...current,
      agenda: current.agenda.map((item) => {
        const action = actions.find((candidate) => candidate.itemId === item.id);
        return action ? { ...item, done: action.done } : item;
      })
    }));
  }

  function applyUiActions(actions: UiAction[]) {
    for (const action of actions) {
      const params = action.parameters;

      if (action.tool === "add_agenda_item") {
        const title = stringParam(params.title);
        if (title) {
          addAgendaItem(title, action.reason);
        }
      }

      if (action.tool === "set_agenda_item") {
        const itemId = stringParam(params.itemId);
        const done = booleanParam(params.done);
        if (itemId && done !== null) {
          updateAgendaItem(itemId, done);
        }
      }

      if (action.tool === "delete_agenda_item") {
        const itemId = stringParam(params.itemId);
        if (itemId) {
          deleteAgendaItem(itemId, action.reason);
        }
      }

      if (action.tool === "send_room_reminder") {
        const message = stringParam(params.message);
        if (message) {
          setEphemeralReminder(message);
        }
      }

      if (action.tool === "update_review_document") {
        const markdown = stringParam(params.markdown);
        if (markdown) {
          setReviewMarkdown(markdown);
        }
      }
    }
  }

  function restoreReviewVersion(version: ReviewVersion) {
    const restoredAt = Date.now();
    reviewRestoreSequenceRef.current += 1;
    const restoredVersion: ReviewVersion = {
      id: `${restoredAt}-restored-r${reviewRestoreSequenceRef.current}-${version.id}`,
      timestamp: restoredAt,
      source: "restored",
      model: normalizeFacilitatorModel(version.model),
      markdown: version.markdown,
      summary: `Restored review from ${formatClock(version.timestamp)}.`
    };
    reviewLastUpdatedAtRef.current = restoredAt;
    setReviewMarkdown(version.markdown);
    setCurrentReviewVersionId(restoredVersion.id);
    setReviewVersions((versions) => [restoredVersion, ...versions]);
    logMeetingEvent("review_restored", {
      restoredVersion,
      sourceVersionId: version.id
    }, restoredAt);
  }

  function togglePause() {
    const nextPaused = !isPaused;
    isPausedRef.current = nextPaused;
    setIsPaused(nextPaused);
    if (nextPaused) {
      invalidatePendingHeartbeat();
    }
    logMeetingEvent("meeting_pause_toggled", { paused: nextPaused });
    if (!nextPaused) {
      setNextHeartbeatAt(Date.now() + meeting.heartbeatIntervalSeconds * 1000);
    }
  }

  async function checkpointCurrentMeetingBeforeLeaving(): Promise<boolean> {
    if (phase !== "meeting" || endingSessionRef.current) {
      return true;
    }

    const id = await waitForMeetingLogId(meetingLogIdRef, 2500);
    if (!id) {
      setLogStatus("Session checkpoint blocked: local session log is not ready yet.");
      return false;
    }

    const updatedAt = Date.now();
    const state = buildPersistedMeetingState({
      status: "paused",
      isPaused: true,
      updatedAt
    });
    try {
      await flushPendingLogEvents(id);
      await sendMeetingState(id, {
        status: "paused",
        isPaused: true,
        updatedAt,
        state
      });
      return true;
    } catch (error) {
      setLogStatus(cappedStatusText("Session checkpoint failed: ", error));
      return false;
    }
  }

  async function startNewMeetingSetup() {
    if (endingSessionRef.current) return;
    if (phase === "meeting") {
      const checkpointed = await checkpointCurrentMeetingBeforeLeaving();
      if (!checkpointed) {
        return;
      }
    }
    invalidatePendingHeartbeat();
    meetingStartInFlightRef.current = false;
    meetingStartAttemptRef.current += 1;
    endingSessionRef.current = false;
    stopMic();
    stopScriptedDemo();
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    transcriptStoreRef.current.clear();
    meetingLogIdRef.current = null;
    pendingLogEventsRef.current = [];
    setMeetingLogId(null);
    setReviewHandoffUrl(null);
    setHeartbeatError(null);
    setEphemeralReminder(null);
    setSelectedMeetingLog(null);
    setIsPastMeetingsOpen(false);
    setShowSettings(false);
    setTranscript([]);
    setTimeline([]);
    setCurrentOutput(null);
    setHeartbeatCount(0);
    setLastHeartbeatAt(0);
    setNextHeartbeatAt(0);
    meetingStartedAtRef.current = 0;
    setMeetingStartedAt(0);
    isPausedRef.current = false;
    setIsPaused(false);
    setDemoMeetingMode(false);
    setMeeting(defaultMeeting);
    setMeetingDraft(defaultMeeting);
    setAgendaText(defaultMeeting.agenda.map((item) => item.title).join("\n"));
    setParticipantsText(
      defaultMeeting.participants
        .map((participant) =>
          participant.role
            ? `${participant.name} - ${participant.role}`
            : participant.name
        )
        .join("\n")
    );
    const initialReview = createInitialReviewMarkdown(defaultMeeting);
    reviewLastUpdatedAtRef.current = Date.now();
    setReviewMarkdown(initialReview);
    setReviewVersions([
      {
        id: "initial-review",
        timestamp: Date.now(),
        source: "initial",
        markdown: initialReview,
        summary: "Initial meeting review document."
      }
    ]);
    setCurrentReviewVersionId("initial-review");
    setActiveAgendaItemId(
      defaultMeeting.agenda.find((item) => !item.done)?.id ??
        defaultMeeting.agenda[0]?.id ??
        null
    );
    setLogStatus("Preparing new meeting.");
    setPhaseState("setup");
  }

  function returnToDashboard() {
    invalidatePendingHeartbeat();
    meetingStartInFlightRef.current = false;
    meetingStartAttemptRef.current += 1;
    stopMic();
    stopScriptedDemo();
    setShowSettings(false);
    setIsPastMeetingsOpen(false);
    setSelectedMeetingLog(null);
    setReviewHandoffUrl(null);
    setPhaseState("dashboard");
    void refreshPastMeetings();
  }

  if (phase === "dashboard") {
    return (
      <main className="app-shell dashboard-shell">
        <header className="app-topbar dashboard-topbar">
          <BrandMark />
        </header>

        <section className="dashboard-workspace" aria-labelledby="dashboard-title">
          <section className="dashboard-main">
            <div className="section-kicker">Dashboard</div>
            <h1 id="dashboard-title">RoomPulse sessions</h1>
            <p>
              Start a meeting or step through a scripted product launch.
            </p>
            <div className="dashboard-actions">
              <button
                className="primary-action dashboard-primary-action"
                type="button"
                onClick={() => void startNewMeetingSetup()}
              >
                <MaterialIcon name="add_circle" filled />
                New meeting
              </button>
              <button
                className="btn outlined dashboard-demo-action"
                disabled={isInitializingReview}
                type="button"
                onClick={() => void launchDemo()}
              >
                <MaterialIcon name="movie" />
                {isInitializingReview ? "Starting demo..." : "Launch demo"}
              </button>
            </div>
            <div className="dashboard-stat-grid" aria-label="Meeting log summary">
              <div>
                <strong>{dashboardStats.total}</strong>
                <span>sessions</span>
              </div>
              <div>
                <strong>{dashboardStats.live}</strong>
                <span>resumable</span>
              </div>
              <div>
                <strong>{dashboardStats.ended}</strong>
                <span>ended</span>
              </div>
            </div>
          </section>

          <PastMeetingPanel
            meetings={pastMeetings}
            selectedMeetingLog={selectedMeetingLog}
            title="Past meetings"
            emptyLabel="No local meeting logs yet."
            onOpen={(id) => void openMeetingLog(id)}
            onRefresh={() => void refreshPastMeetings()}
            onSelect={(id) => void loadPastMeetingLog(id)}
          />
        </section>
      </main>
    );
  }

  if (phase === "setup") {
    return (
      <main className="app-shell setup-shell">
        <header className="app-topbar setup-topbar">
          <button
            aria-label="Back to dashboard"
            className="icon-button"
            type="button"
            disabled={isInitializingReview}
            onClick={returnToDashboard}
          >
            <MaterialIcon name="arrow_back" />
          </button>
          <BrandMark />
          <div className="topbar-title">
            <span>Prepare the shared display</span>
            <h1 id="setup-title">RoomPulse setup</h1>
          </div>
          <div className="topbar-pills" aria-label="Setup readiness">
            <StatusPill tone="good">Local-first</StatusPill>
            <StatusPill>{meetingDraft.heartbeatIntervalSeconds}s pulse</StatusPill>
          </div>
        </header>

        <section className="setup-workspace" aria-labelledby="setup-title">
          <aside className="setup-brief" aria-label="RoomPulse brief">
            <div className="setup-brief-copy">
              <div className="section-kicker">Mode 2 shared room display</div>
              <h2>Initialize the room before anyone starts talking.</h2>
              <p>
                RoomPulse needs the meeting goal, agenda, expected voices, and
                participant context up front so each heartbeat can nudge the
                room instead of writing private notes.
              </p>
            </div>
            <div className="setup-flow">
              <div>
                <span>1</span>
                <strong>Context</strong>
                <p>Goal, stakes, and background the facilitator should remember.</p>
              </div>
              <div>
                <span>2</span>
                <strong>Room shape</strong>
                <p>Expected voices and optional names for participation nudges.</p>
              </div>
              <div>
                <span>3</span>
                <strong>Heartbeat</strong>
                <p>How often the Pi adapter reviews transcript deltas.</p>
              </div>
            </div>
          </aside>

          <form
            className="setup-panel"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void startMeeting();
            }}
          >
            <div className="section-kicker">Context feeder</div>
            <section className="setup-demo-option" aria-labelledby="setup-demo-title">
              <div>
                <h2 id="setup-demo-title">Demo mode</h2>
                <p>
                  A scripted product launch with prepared context and a {DEMO_HEARTBEAT_INTERVAL_SECONDS}-second heartbeat.
                </p>
              </div>
              <button
                className="btn outlined"
                disabled={isInitializingReview}
                type="button"
                onClick={() => void launchDemo()}
              >
                <MaterialIcon name="movie" />
                {isInitializingReview ? "Starting demo..." : "Launch demo"}
              </button>
            </section>
            <label>
              <span>Meeting title</span>
              <input
                value={meetingDraft.title}
                onChange={(event) =>
                  setMeetingDraft((current) => ({
                    ...current,
                    title: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>Goal</span>
              <input
                value={meetingDraft.goal}
                onChange={(event) =>
                  setMeetingDraft((current) => ({
                    ...current,
                    goal: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>Important context</span>
              <textarea
                rows={4}
                value={meetingDraft.context}
                onChange={(event) =>
                  setMeetingDraft((current) => ({
                    ...current,
                    context: event.target.value
                  }))
                }
              />
            </label>
            <label>
              <span>Agenda</span>
              <textarea
                rows={5}
                value={agendaText}
                onChange={(event) => setAgendaText(event.target.value)}
              />
            </label>
            <div className="field-row">
              <label>
                <span>Expected participants</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_EXPECTED_PARTICIPANTS}
                  value={meetingDraft.expectedParticipants}
                  onChange={(event) =>
                    setMeetingDraft((current) => ({
                      ...current,
                      expectedParticipants: Number(event.target.value)
                    }))
                  }
                />
              </label>
              <label>
                <span>Heartbeat interval</span>
                <input
                  type="number"
                  min={MIN_HEARTBEAT_INTERVAL_SECONDS}
                  max={MAX_HEARTBEAT_INTERVAL_SECONDS}
                  step={5}
                  value={meetingDraft.heartbeatIntervalSeconds}
                  onChange={(event) =>
                    setMeetingDraft((current) => ({
                      ...current,
                      heartbeatIntervalSeconds: Number(event.target.value)
                    }))
                  }
                />
              </label>
            </div>
            <label>
              <span>Optional names and roles</span>
              <textarea
                rows={4}
                value={participantsText}
                onChange={(event) => setParticipantsText(event.target.value)}
              />
            </label>
            <button
              className="primary-action"
              disabled={isInitializingReview}
              type="submit"
            >
              {isInitializingReview ? "Initializing..." : "Start meeting"}
            </button>
            {heartbeatError ? (
              <p className="setup-error" role="alert">
                {heartbeatError}
              </p>
            ) : null}
          </form>

          <aside className="preview-panel">
            <div className="section-kicker">Launch check</div>
            <div className="setup-metrics">
              <div>
                <strong>{meetingDraft.heartbeatIntervalSeconds}s</strong>
                <span>heartbeat</span>
              </div>
              <div>
                <strong>{meetingDraft.expectedParticipants}</strong>
                <span>voices</span>
              </div>
            </div>
            <section className="setup-card">
              <div className="setup-card-title">
                <span className="status-dot live" />
                <strong>Facilitator adapter</strong>
              </div>
              <p>
                Every pulse calls <code>runPiHeartbeat(input)</code>. Strict mode
                surfaces missing Pi auth; normal mode keeps a deterministic
                local fallback.
              </p>
            </section>
            <section className="setup-card">
              <div className="setup-card-title">
                <span className="status-dot" />
                <strong>Microphone path</strong>
              </div>
              <p>
                Browser audio streams to local Whisper and returns live
                transcript lines with Speaker N clustering.
              </p>
            </section>
            <section className="setup-card agenda-preview">
              <div className="setup-card-title">
                <strong>Agenda preview</strong>
                <span>{agendaText.split("\n").filter((item) => item.trim()).length} items</span>
              </div>
              <ol>
                {agendaText
                  .split("\n")
                  .map((item) => item.trim())
                  .filter(Boolean)
                  .slice(0, 4)
                  .map((item, index) => (
                    <li key={`${index}-${item}`}>{item}</li>
                  ))}
              </ol>
            </section>
            <PastMeetingPanel
              meetings={pastMeetings}
              selectedMeetingLog={selectedMeetingLog}
              title="Past meetings"
              emptyLabel="No local meeting logs yet."
              limit={5}
              onOpen={(id) => void openMeetingLog(id)}
              onRefresh={() => void refreshPastMeetings()}
              onSelect={(id) => void loadPastMeetingLog(id)}
            />
          </aside>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell room-shell">
      <header className="app-bar">
        <div className="app-bar-left">
          <button
            aria-label="Past meetings"
            className="icon-button"
            type="button"
            onClick={() => {
              setIsPastMeetingsOpen(true);
              void refreshPastMeetings();
            }}
          >
            <MaterialIcon name="menu" />
          </button>
          <BrandMark paused={isPaused} />
        </div>
        <div className="app-bar-right">
          <button
            aria-label="Meeting settings"
            className={`icon-button ${showSettings ? "active" : ""}`}
            type="button"
            onClick={() => setShowSettings((value) => !value)}
          >
            <MaterialIcon name="settings" />
          </button>
        </div>
        {showSettings ? (
          <aside className="settings-popover" aria-label="Meeting settings">
            <label>
              <span>Heartbeat interval</span>
              <div className="settings-num">
                <DraftNumberInput
                  disabled={isDemoMeeting}
                  min={MIN_HEARTBEAT_INTERVAL_SECONDS}
                  max={MAX_HEARTBEAT_INTERVAL_SECONDS}
                  step={5}
                  value={meeting.heartbeatIntervalSeconds}
                  onCommit={setRuntimeHeartbeatInterval}
                />
                <span>{isDemoMeeting ? "seconds (fixed)" : "seconds"}</span>
              </div>
            </label>
            <label>
              <span>Expected participants</span>
              <div className="settings-num">
                <DraftNumberInput
                  min={1}
                  max={MAX_EXPECTED_PARTICIPANTS}
                  value={meeting.expectedParticipants}
                  onCommit={(value) =>
                    setMeeting((current) => ({
                      ...current,
                      expectedParticipants: clampFiniteNumber(
                        value,
                        current.expectedParticipants,
                        1,
                        MAX_EXPECTED_PARTICIPANTS
                      )
                    }))
                  }
                />
                <span>voices</span>
              </div>
            </label>
            <p className="log-status">
              {logStatus}
              {meetingLogId ? ` (${meetingLogId})` : ""}
            </p>
          </aside>
        ) : null}
      </header>

      {isPastMeetingsOpen ? (
        <PastMeetingsDrawer
          meetings={pastMeetings}
          selectedMeetingLog={selectedMeetingLog}
          onClose={() => setIsPastMeetingsOpen(false)}
          onRefresh={() => void refreshPastMeetings()}
          onSelect={(id) => void loadPastMeetingLog(id)}
          onOpen={(id) => void openMeetingLog(id)}
          onNewMeeting={() => {
            void startNewMeetingSetup();
          }}
        />
      ) : null}

      <section className="meet-subheader">
        <div className="meeting-title-block">
          <div className="meeting-kicker">
            <span className={`status-dot ${isPaused ? "" : "live"}`} />
            <span>{isPaused ? "Meeting paused" : "Meeting live"}</span>
            {isDemoMeeting ? <span className="demo-pill">Scripted demo</span> : null}
            {isDemoRunning ? <span className="demo-pill">Demo running</span> : null}
            {isHeartbeatRunning ? (
              <span className="demo-pill">Reviewing in background</span>
            ) : null}
            <span>{formatElapsed(meetingElapsedSeconds)} elapsed</span>
            <span>Heartbeat {heartbeatCount}</span>
          </div>
          <h1>{meeting.title}</h1>
          <p>{meeting.goal}</p>
        </div>

        <HeartbeatRing
          running={isHeartbeatRunning}
          paused={isPaused}
          secondsLeft={countdownSeconds}
          total={meeting.heartbeatIntervalSeconds}
        />

        <div className="meeting-status">
          {!isDemoMeeting ? (
            <StatusPill tone={isMicRunning ? "good" : "neutral"}>
              <MaterialIcon name={isMicRunning ? "mic" : "mic_off"} />
              {isMicRunning ? "Mic live" : isMicRequested ? "Mic connecting" : "Mic off"}
            </StatusPill>
          ) : null}
          <StatusPill>
            <MaterialIcon name={currentOutput?.source === "local-fallback" ? "memory" : "auto_awesome"} />
            {facilitatorSourceLabel(currentOutput)}
          </StatusPill>
          <StatusPill>
            <MaterialIcon name={isPaused ? "pause" : "schedule"} />
            {isPaused ? "Paused" : `${countdownSeconds}s`}
          </StatusPill>
        </div>
      </section>

      <section className="meeting-grid">
        <section className="transcript-panel room-column" aria-label="Live raw transcript">
          <div className="panel-toolbar">
            <div>
              <div className="section-kicker">
                {showScriptedTranscript ? "Scripted transcript" : "Live raw transcript"}
              </div>
              <h2>Transcript</h2>
            </div>
            {!isDemoMeeting ? (
              <div className="mode-switch" aria-label="Transcript mode">
                <button
                  className={transcriptMode === "demo" ? "active" : ""}
                  type="button"
                  disabled={micFlushRef.current !== null || isEndingSession}
                  onClick={() => {
                    if (micFlushRef.current || endingSessionRef.current) return;
                    setMicStatus("Saving final microphone audio");
                    void stopMicAndFlushFinalSegment().then(() => {
                      if (phaseRef.current === "meeting" && !endingSessionRef.current) {
                        setTranscriptModeState("demo");
                      }
                    });
                  }}
                >
                  Demo
                </button>
                <button
                  className={transcriptMode === "mic" ? "active" : ""}
                  disabled={isMicRequested}
                  type="button"
                  onClick={() => void startMic()}
                >
                  Mic
                </button>
              </div>
            ) : null}
          </div>

          <div
            className="transcript-feed"
            ref={transcriptFeedRef}
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
              followTranscriptRef.current =
                scrollHeight - scrollTop - clientHeight <= TRANSCRIPT_FOLLOW_DISTANCE_PX;
            }}
          >
            {transcript.length === 0 && !partialTranscript ? (
              <p className="empty-state">
                {showScriptedTranscript
                  ? "Use Demo controls to add the first line."
                  : "Raw transcript will appear here as speech or simulated lines arrive."}
              </p>
            ) : (
              transcript.map((line) => (
                <article className="transcript-line" key={line.id}>
                  <div className={`speaker-badge ${speakerBadgeClass(line.speakerLabel)}`}>
                    {speakerBadgeLabel(line.speakerLabel)}
                  </div>
                  <div>
                    <span>{line.speakerLabel}</span>
                    <p>{line.text}</p>
                  </div>
                  <time>{formatClock(line.timestamp)}</time>
                </article>
              ))
            )}
            {transcriptMode === "mic" && partialTranscript ? (
              <article className="transcript-line">
                <div className="speaker-badge">…</div>
                <div>
                  <span>Transcribing</span>
                  <p>{partialTranscript}</p>
                </div>
              </article>
            ) : null}
          </div>

          {transcriptMode === "demo" && !isDemoMeeting ? (
            <div className="demo-controls">
              <label>
                <span>Demo speaker</span>
                <select
                  value={demoSpeaker}
                  onChange={(event) => setDemoSpeaker(event.target.value)}
                >
                  {Array.from(
                    {
                      length: Math.max(
                        6,
                        Math.min(
                          MAX_EXPECTED_PARTICIPANTS,
                          meeting.expectedParticipants
                        )
                      )
                    },
                    (_, index) => (
                      <option key={index + 1}>Speaker {index + 1}</option>
                    )
                  )}
                </select>
              </label>
              <label className="demo-line-field">
                <span>Demo line</span>
                <input
                  value={demoLine}
                  onChange={(event) => setDemoLine(event.target.value)}
                  placeholder={demoSnippets[transcript.length % demoSnippets.length]}
                />
              </label>
              <button type="button" onClick={addDemoLine}>
                Add line
              </button>
              {jevMode !== "off" ? (
                <button
                  type="button"
                  disabled={
                    isPaused || isEndingSession || isHeartbeatRunning || isBlockerCheckRunning
                  }
                  onClick={() => {
                    addTranscriptLine(DEMO_BLOCKER_LINE, "Speaker 2", "simulated");
                    void runHeartbeat();
                  }}
                >
                  Run blocker example
                </button>
              ) : null}
            </div>
          ) : null}
          {transcriptMode === "mic" ? (
            <p className="mic-status">
              {isMicRunning ? "Microphone active. " : ""}
              Browser mic: {micPermissionStatus}. {micStatus}. Current audio
              cluster: {currentMicSpeaker}
              {micFallback && micFallback !== micStatus ? ` ${micFallback}` : ""}
              {micError ? <span role="status"> {micError}</span> : null}
              {isMicRunning ? (
                <button type="button" onClick={() => void stopMicAndFlushFinalSegment()}>
                  Stop mic
                </button>
              ) : null}
            </p>
          ) : null}
        </section>

        <section className="review-panel room-column" aria-label="AI reviews">
          <div className="panel-toolbar">
            <div>
              <div className="section-kicker">AI reviews</div>
              <h2>Live review document</h2>
            </div>
            <span>
              {facilitatorSourceLabel(
                reviewVersions.find((version) => version.id === currentReviewVersionId) ?? currentOutput
              )}
            </span>
          </div>
          <div className="review-meta">
            <span>{reviewVersions.length} versions</span>
            <span>{formatElapsed(meetingElapsedSeconds)} elapsed</span>
            {isHeartbeatRunning ? <span role="status">Reviewing latest heartbeat</span> : null}
            {isBlockerCheckRunning ? (
              <span>
                {jevMode === "demo" ? "Checking scripted blocker" : "Jev checking for a blocker"}
              </span>
            ) : null}
            {currentOutput?.adapterNotice ? <span>{currentOutput.adapterNotice}</span> : null}
            {heartbeatError ? <span>{heartbeatError}</span> : null}
          </div>
          {blockerCue || currentOutput?.cards.length ? (
            <section className="facilitator-cues" aria-label="Current facilitator cues">
              {blockerCue ? (
                <article className="facilitator-cue medium blocker-cue" role="status">
                  <div>
                    <span>{jevMode === "demo" ? "Simulated Jev cue" : "Jev"}</span>
                    <strong>Possible blocker</strong>
                  </div>
                  <p>“{blockerCue}”</p>
                </article>
              ) : null}
              {currentOutput?.cards.map((card) => (
                <article className={`facilitator-cue ${card.priority}`} key={card.id}>
                  <span>{card.kind}</span>
                  <strong>{card.title}</strong>
                  <p>{card.body}</p>
                </article>
              ))}
            </section>
          ) : null}
          {timeline.length > 0 ? (
            <section className="intervention-timeline" aria-label="Prior heartbeat interventions">
              <div className="section-kicker">Prior interventions</div>
              {timeline.slice(0, 3).map((entry) => (
                <p key={entry.id}>
                  <time>{formatClock(entry.timestamp)}</time>
                  {entry.summary}
                </p>
              ))}
            </section>
          ) : null}
          <article className="markdown-document">
            <MarkdownDocument markdown={reviewMarkdownForDisplay(reviewMarkdown)} />
          </article>
          <div className="version-bar" aria-label="Review document version control">
            <button
              disabled={reviewVersions.length < 2}
              type="button"
              onClick={() => {
                const previous = previousReviewVersion(
                  reviewVersions,
                  currentReviewVersionId,
                  reviewMarkdown
                );
                if (previous) {
                  restoreReviewVersion(previous);
                }
              }}
            >
              Revert one version
            </button>
            <select
              aria-label="Review versions"
              value={currentReviewVersionId}
              onChange={(event) => {
                const version = reviewVersions.find(
                  (candidate) => candidate.id === event.target.value
                );
                if (version) {
                  restoreReviewVersion(version);
                }
              }}
            >
              {reviewVersions.map((version) => (
                <option key={version.id} value={version.id}>
                  {formatClock(version.timestamp)} - {version.summary}
                </option>
              ))}
            </select>
          </div>
        </section>

        <aside className="right-rail room-column">
          <section className="now-card" aria-label="Now discussing">
            <div className="section-kicker">Now discussing</div>
            <h2>{activeAgendaItem?.title ?? "Open discussion"}</h2>
            <div className="now-row">
              <span>Item</span>
              <strong>
                {activeAgendaItem
                  ? `${meeting.agenda.findIndex((item) => item.id === activeAgendaItem.id) + 1} of ${meeting.agenda.length}`
                  : "0 of 0"}
              </strong>
            </div>
            <div className="now-row">
              <span>Elapsed</span>
              <strong>{formatElapsed(meetingElapsedSeconds)}</strong>
            </div>
            <div className="now-row">
              <span>Voices heard</span>
              <strong>{participation.observed}</strong>
            </div>
          </section>

          <section className="agenda-card" aria-label="Agenda">
            <div className="rail-card-heading">
              <h2>Agenda</h2>
              <span>{progressPercent}% complete</span>
            </div>
            <div className="meter agenda-meter">
              <span style={{ width: `${progressPercent}%` }} />
            </div>
            <div className="agenda-list">
              {meeting.agenda.map((item) => (
                <label className="agenda-item" key={item.id}>
                  <input
                    checked={item.done}
                    type="checkbox"
                    onChange={(event) => {
                      setActiveAgendaItemId(item.id);
                      updateAgendaItem(item.id, event.target.checked);
                    }}
                  />
                  <span>{item.title}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="participation-card" aria-label="Participation">
            <div className="rail-card-heading">
              <h2>Participation</h2>
              <span>
                {participation.observed} of {participation.expected} heard
              </span>
            </div>
            <div className="meter">
              <span
                style={{
                  width: `${Math.min(
                    100,
                    (participation.observed / Math.max(1, participation.expected)) *
                      100
                  )}%`
                }}
              />
            </div>
            <div className="speaker-list">
              {observedSpeakerLabels.length === 0 ? (
                <span>No speakers observed yet</span>
              ) : (
                observedSpeakerLabels.map((label) => <span key={label}>{label}</span>)
              )}
            </div>
          </section>
        </aside>
      </section>

      {showScriptedTranscript ? (
        <FloatingDemoControls key={meetingStartedAt}>
          <div className="scripted-demo-status" role="status">
            {demoWaitingForParticipation ? (
              <strong>Waiting for a participation reminder</strong>
            ) : demoAutoPlaying && demoWaitingForBlocker ? (
              <strong>Waiting for the blocker check</strong>
            ) : demoAutoPlaying && isPaused ? (
              <strong>Meeting paused</strong>
            ) : nextDemoLine ? (
              <strong>Next speaker <span>{nextDemoLine.speaker}</span></strong>
            ) : (
              <strong>Script complete</strong>
            )}
            <span>{demoLineIndex} of {DEMO_SCRIPT.length} lines</span>
          </div>
          <div className="scripted-demo-actions">
            <button
              className="btn primary"
              type="button"
              aria-pressed={demoAutoPlaying && Boolean(nextDemoLine)}
              disabled={!nextDemoLine || isEndingSession}
              onClick={() => setDemoAutoPlaying((playing) => !playing)}
            >
              <MaterialIcon name={demoAutoPlaying && nextDemoLine ? "pause" : "play_arrow"} />
              {demoAutoPlaying && nextDemoLine ? "Pause auto" : "Auto"}
            </button>
            <button
              className="btn tonal"
              type="button"
              aria-disabled={!nextDemoLine || demoWaitingForParticipation || isEndingSession}
              onClick={advanceDemoLine}
            >
              Next line <MaterialIcon name="chevron_right" />
            </button>
          </div>
          <label className="scripted-demo-speed">
            <span>Playback speed</span>
            <select
              value={demoPlaybackSpeed}
              disabled={!nextDemoLine || isEndingSession}
              onChange={(event) => setDemoPlaybackSpeed(Number(event.target.value))}
            >
              {DEMO_PLAYBACK_SPEEDS.map((speed) => (
                <option key={speed} value={speed}>{speed}×</option>
              ))}
            </select>
          </label>
        </FloatingDemoControls>
      ) : null}

      <div className="bottom-bar" aria-label="Meeting controls">
        {!isDemoMeeting ? (
          <button
            className={`pill-btn ${isMicRequested ? "" : "toggled"}`}
            type="button"
            onClick={isMicRunning
              ? () => void stopMicAndFlushFinalSegment()
              : isMicRequested ? stopMic : () => void startMic()}
          >
            <MaterialIcon name={isMicRunning ? "mic" : "mic_off"} filled />
            {isMicRunning ? "Mic on" : isMicRequested ? "Cancel mic" : "Mic off"}
          </button>
        ) : null}
        <button
          className={`pill-btn ${isPaused ? "toggled" : ""}`}
          disabled={isEndingSession}
          type="button"
          onClick={togglePause}
        >
          <MaterialIcon name={isPaused ? "play_arrow" : "pause"} filled />
          {isPaused ? "Resume" : "Pause"}
        </button>
        {!isDemoMeeting ? (
          <button
            className={`pill-btn ${isDemoRunning ? "toggled" : ""}`}
            type="button"
            onClick={isDemoRunning ? stopScriptedDemo : () => startScriptedDemo()}
          >
            <MaterialIcon name={isDemoRunning ? "stop_circle" : "movie"} filled />
            {isDemoRunning ? "Stop demo" : "Script demo"}
          </button>
        ) : null}
        <span className="bottom-divider" />
        <button
          aria-label="Run heartbeat now"
          className="pill-btn primary"
          disabled={
            isHeartbeatRunning || isEndingSession || isInitializingReview || isPaused
          }
          type="button"
          onClick={() => void runHeartbeat()}
        >
          <MaterialIcon name="favorite" filled />
          {isHeartbeatRunning ? "Reviewing..." : "Run heartbeat"}
        </button>
        <span className="bottom-divider" />
        <button
          className="pill-btn danger"
          disabled={isEndingSession}
          type="button"
          onClick={() => {
            void endMeetingSession();
          }}
        >
          <MaterialIcon name="call_end" filled />
          {isEndingSession ? "Ending..." : "End & review"}
        </button>
      </div>

      {reviewHandoffUrl ? (
        <div className="review-handoff" role="status">
          <MaterialIcon name="article" filled />
          <div>
            <span>Meeting ended</span>
            <p>The review and export page is ready.</p>
          </div>
          <a href={reviewHandoffUrl}>Open review/export</a>
        </div>
      ) : null}

      {ephemeralReminder ? (
        <div className="reminder-snackbar" role="status">
          <MaterialIcon name="campaign" filled />
          <div>
            <span>Heartbeat reminder</span>
            <p>{ephemeralReminder}</p>
          </div>
          <button type="button" onClick={() => setEphemeralReminder(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
    </main>
  );
}

async function requestJevDecision(
  goal: string,
  agendaItem: string | null,
  transcript: TranscriptLine[],
  signal: AbortSignal,
  reviewGate: boolean
): Promise<{ line: TranscriptLine | null; review: JevReviewDecision }> {
  const unavailable = { line: null, review: "unavailable" } as const;
  try {
    const response = await fetch("/api/heartbeat/decision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        goal,
        agendaItem,
        transcript: transcript.map(({ id, text }) => ({ id, text })),
        ...(reviewGate ? { reviewGate: true } : {})
      }),
      signal
    });
    if (!response.ok) {
      return unavailable;
    }
    const result: unknown = await response.json();
    if (!isRecord(result)) return unavailable;
    const cue = result.cue;
    const citedId = isRecord(cue) ? cue.lineId : null;
    const line = transcript.find((entry) => entry.id === citedId) ?? null;
    const review = line || result.review === "run"
      ? "run"
      : cue === null && result.review === "skip" ? "skip" : "unavailable";
    return { line, review };
  } catch {
    return unavailable;
  }
}

function BrandMark({ paused = false }: { paused?: boolean }) {
  return (
    <div className="brand-mark" role="img" aria-label="RoomPulse">
      <span className={`wave-mark ${paused ? "paused" : ""}`} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className="wordmark" aria-hidden="true">
        <span>R</span>
        <span>o</span>
        <span>o</span>
        <span>m</span>
        <span>P</span>
        <span>u</span>
        <span>l</span>
        <span>s</span>
        <span>e</span>
      </span>
    </div>
  );
}

// Number input that commits only valid values while typing; anything else stays a draft
// until blur/Enter, so a cleared or half-typed field never clamps or reschedules mid-edit.
function DraftNumberInput({
  value,
  min,
  max,
  step,
  disabled,
  onCommit
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const inRange = (raw: string) => {
    const parsed = Number(raw);
    return raw.trim() !== "" && Number.isFinite(parsed) && parsed >= min && parsed <= max;
  };
  const finish = () => {
    if (draft !== null && draft.trim() !== "") onCommit(Number(draft));
    setDraft(null);
  };

  return (
    <input
      disabled={disabled}
      min={min}
      max={max}
      step={step}
      type="number"
      value={draft ?? String(value)}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        if (inRange(raw)) onCommit(Number(raw));
      }}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish();
      }}
    />
  );
}

function HeartbeatRing({
  running,
  paused = false,
  secondsLeft,
  total
}: {
  running: boolean;
  paused?: boolean;
  secondsLeft: number;
  total: number;
}) {
  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  const progress = Math.max(0, Math.min(1, secondsLeft / Math.max(1, total)));
  const status = running
    ? "Heartbeat review running"
    : paused
      ? "Heartbeat paused"
      : `Next heartbeat in ${secondsLeft} seconds`;

  return (
    <div className="heartbeat-ring" role="timer" aria-label={status}>
      <svg viewBox="0 0 84 84" aria-hidden="true">
        <circle className="track" cx="42" cy="42" r={radius} />
        <circle
          className="progress"
          cx="42"
          cy="42"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress)}
        />
      </svg>
      <div className="heartbeat-label">
        <strong>{running ? "..." : secondsLeft}</strong>
        <span>{running ? "reviewing" : paused ? "paused" : "seconds"}</span>
      </div>
    </div>
  );
}

function PastMeetingPanel({
  meetings,
  selectedMeetingLog,
  title,
  emptyLabel,
  limit,
  onRefresh,
  onSelect,
  onOpen
}: {
  meetings: ClientMeetingLogSummary[];
  selectedMeetingLog: ClientMeetingLogSnapshot | null;
  title: string;
  emptyLabel: string;
  limit?: number;
  onRefresh: () => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const visibleMeetings =
    typeof limit === "number" ? meetings.slice(0, limit) : meetings;

  return (
    <section className="setup-card past-meetings">
      <div className="setup-card-title">
        <strong>{title}</strong>
        <button type="button" onClick={onRefresh}>
          Refresh
        </button>
      </div>
      {visibleMeetings.length === 0 ? (
        <p>{emptyLabel}</p>
      ) : (
        <div className="past-meeting-list">
          {visibleMeetings.map((pastMeeting) => (
            <article className="past-meeting-row" key={pastMeeting.id}>
              <button
                className="past-meeting-select"
                type="button"
                onClick={() => onSelect(pastMeeting.id)}
              >
                <span className={`drawer-dot ${pastMeeting.status}`} />
                <span>
                  <strong>{pastMeeting.title}</strong>
                  <small>
                    {pastMeeting.status} - {pastMeeting.eventCount} events -{" "}
                    {formatClock(pastMeeting.startedAt)}
                  </small>
                </span>
              </button>
              <button
                className="past-meeting-open"
                type="button"
                onClick={() => onOpen(pastMeeting.id)}
              >
                {pastMeeting.status === "ended" ? "Review" : "Resume"}
              </button>
            </article>
          ))}
        </div>
      )}
      {selectedMeetingLog ? (
        <div className="meeting-log-preview">
          <div>
            <strong>{selectedMeetingLog.metadata.title}</strong>
            <span>{selectedMeetingLog.events.length} logged events</span>
          </div>
          {selectedMeetingLog.events.slice(-6).map((event) => (
            <p key={event.id}>
              <span>{formatClock(event.timestamp)}</span>
              {event.type.replaceAll("_", " ")}
            </p>
          ))}
          <button
            className="btn outlined"
            type="button"
            onClick={() => onOpen(selectedMeetingLog.metadata.id)}
          >
            <MaterialIcon
              name={
                selectedMeetingLog.metadata.status === "ended"
                  ? "article"
                  : "play_arrow"
              }
            />
            {selectedMeetingLog.metadata.status === "ended"
              ? "Open review"
              : "Resume session"}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function PastMeetingsDrawer({
  meetings,
  selectedMeetingLog,
  onClose,
  onRefresh,
  onSelect,
  onOpen,
  onNewMeeting
}: {
  meetings: ClientMeetingLogSummary[];
  selectedMeetingLog: ClientMeetingLogSnapshot | null;
  onClose: () => void;
  onRefresh: () => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onNewMeeting: () => void;
}) {
  return (
    <>
      <button
        aria-label="Close past meetings"
        className="drawer-scrim"
        type="button"
        onClick={onClose}
      />
      <aside className="meetings-drawer" aria-label="Past meetings">
        <div className="drawer-head">
          <button
            aria-label="Close past meetings"
            className="icon-button"
            type="button"
            onClick={onClose}
          >
            <MaterialIcon name="menu_open" />
          </button>
          <strong>Past meetings</strong>
          <button className="drawer-refresh" type="button" onClick={onRefresh}>
            Refresh
          </button>
        </div>
        <p>
          Saved local meeting state, including transcript events, agenda updates,
          heartbeat reminders, and review versions.
        </p>
        <div className="drawer-list">
          {meetings.length === 0 ? (
            <span className="drawer-empty">No local meeting logs yet.</span>
          ) : (
            meetings.map((meetingLog) => (
              <button
                className="drawer-row"
                key={meetingLog.id}
                type="button"
                onClick={() => onOpen(meetingLog.id)}
              >
                <span className={`drawer-dot ${meetingLog.status}`} />
                <span>
                  <strong>{meetingLog.title}</strong>
                  <small>
                    {meetingLog.status} - {formatClock(meetingLog.startedAt)} -{" "}
                    {meetingLog.eventCount} events
                  </small>
                </span>
                <MaterialIcon name="chevron_right" />
              </button>
            ))
          )}
        </div>
        {selectedMeetingLog ? (
          <div className="drawer-preview">
            <strong>{selectedMeetingLog.metadata.title}</strong>
            {selectedMeetingLog.events.slice(-5).map((event) => (
              <span key={event.id}>
                {formatClock(event.timestamp)} -{" "}
                {event.type.replaceAll("_", " ")}
              </span>
            ))}
            <button
              className="btn outlined"
              type="button"
              onClick={() => onOpen(selectedMeetingLog.metadata.id)}
            >
              <MaterialIcon
                name={
                  selectedMeetingLog.metadata.status === "ended"
                    ? "article"
                    : "play_arrow"
                }
              />
              {selectedMeetingLog.metadata.status === "ended"
                ? "Open review"
                : "Resume session"}
            </button>
          </div>
        ) : null}
        <div className="drawer-foot">
          <button className="btn outlined" type="button" onClick={onNewMeeting}>
            <MaterialIcon name="add" />
            New meeting
          </button>
        </div>
      </aside>
    </>
  );
}

function StatusPill({
  children,
  tone = "neutral"
}: {
  children: ReactNode;
  tone?: "good" | "neutral";
}) {
  return (
    <span className={`status-pill ${tone}`}>
      {tone === "good" ? <span className="status-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

async function sendMeetingLogEvent(
  meetingLogId: string,
  event: PendingMeetingLogEvent
) {
  const response = await fetch(
    `/api/meetings/${encodeURIComponent(meetingLogId)}/events`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(event)
    }
  );

  if (!response.ok) {
    throw new Error(`Meeting event log returned ${response.status}`);
  }
}

async function sendMeetingState(
  meetingLogId: string,
  payload: {
    status?: MeetingStatus;
    isPaused?: boolean;
    endedAt?: number | null;
    updatedAt?: number;
    state?: PersistedMeetingState;
  }
) {
  const response = await fetch(
    `/api/meetings/${encodeURIComponent(meetingLogId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    }
  );

  if (!response.ok) {
    throw new Error(`Meeting state save returned ${response.status}`);
  }
}

function navigateToMeetingReview(meetingLogId: string) {
  window.location.assign(`/meetings/${encodeURIComponent(meetingLogId)}`);
}

async function waitForMeetingLogId(
  ref: { current: string | null },
  timeoutMs: number
): Promise<string | null> {
  const startedAt = Date.now();
  while (!ref.current && Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => window.setTimeout(resolve, 80));
  }
  return ref.current;
}

function fallbackStateFromSnapshot(
  snapshot: ClientMeetingLogSnapshot
): PersistedMeetingState {
  const meeting = meetingWithLoggedAgendaState(
    snapshot.metadata.meeting,
    snapshot.events
  );
  const reviewMarkdown =
    snapshot.metadata.latestReviewMarkdown ||
    snapshot.reviewVersions[0]?.markdown ||
    createInitialReviewMarkdown(meeting);
  const now = Date.now();
  const lastHeartbeatAt = latestHeartbeatTimestamp(snapshot);

  return {
    status: snapshot.metadata.status,
    meeting,
    transcript: snapshot.transcript,
    reviewMarkdown,
    reviewVersions: snapshot.reviewVersions,
    currentReviewVersionId:
      snapshot.metadata.latestReviewVersionId ??
      snapshot.reviewVersions[0]?.id ??
      `${snapshot.metadata.startedAt}-initial-review`,
    timeline: [],
    lastHeartbeatAt,
    nextHeartbeatAt: lastHeartbeatAt + meeting.heartbeatIntervalSeconds * 1000,
    meetingStartedAt: snapshot.metadata.startedAt,
    heartbeatCount: snapshot.events.filter(
      (event) => event.type === "heartbeat_output"
    ).length,
    isPaused: snapshot.metadata.isPaused,
    currentOutput: null,
    activeAgendaItemId:
      meeting.agenda.find((item) => !item.done)?.id ??
      meeting.agenda[0]?.id ??
      null,
    updatedAt: now,
    endedAt: snapshot.metadata.endedAt
  };
}

function meetingWithLoggedAgendaState(
  meeting: MeetingConfig,
  events: ClientMeetingLogEvent[]
): MeetingConfig {
  let agenda = meeting.agenda;

  for (const event of [...events].sort(
    (left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id)
  )) {
    if (event.type === "heartbeat_output") {
      const output = heartbeatOutputFromEvent(event);
      if (output?.agendaActions.length) {
        agenda = applyLoggedAgendaActions(agenda, output.agendaActions);
      }
      continue;
    }

    if (!isRecord(event.payload)) {
      continue;
    }

    if (event.type === "agenda_manual_update") {
      const itemId = stringParam(event.payload.itemId);
      const done = booleanParam(event.payload.done);
      if (itemId && done !== null) {
        agenda = applyLoggedAgendaActions(agenda, [
          { itemId, done, reason: "Logged agenda update." }
        ]);
      }
    }

    if (event.type === "agenda_item_added") {
      const item = agendaItemFromEventPayload(event.payload.item);
      if (
        item &&
        agenda.length < MAX_AGENDA_ITEMS &&
        !agenda.some((candidate) => candidate.id === item.id)
      ) {
        agenda = [...agenda, item];
      }
    }

    if (event.type === "agenda_item_deleted") {
      const item = agendaItemFromEventPayload(event.payload.item);
      if (item) {
        agenda = agenda.filter((candidate) => candidate.id !== item.id);
      }
    }
  }

  return agenda === meeting.agenda ? meeting : { ...meeting, agenda };
}

function applyLoggedAgendaActions(
  agenda: AgendaItem[],
  actions: FacilitatorOutput["agendaActions"]
): AgendaItem[] {
  let changed = false;
  const nextAgenda = agenda.map((item) => {
    const action = actions.find((candidate) => candidate.itemId === item.id);
    if (!action || item.done === action.done) {
      return item;
    }

    changed = true;
    return { ...item, done: action.done };
  });

  return changed ? nextAgenda : agenda;
}

function agendaItemFromEventPayload(value: unknown): AgendaItem | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = stringParam(value.id);
  const title = stringParam(value.title);
  const done = booleanParam(value.done);
  if (!id || !title || done === null) {
    return null;
  }

  return { id, title, done };
}

export function mergeTimelineEntriesWithEvents(
  stateTimeline: TimelineEntry[],
  events: Array<Pick<ClientMeetingLogEvent, "id" | "type" | "timestamp" | "payload">>
): TimelineEntry[] {
  const byKey = new Map<string, TimelineEntry>();

  for (const entry of stateTimeline) {
    byKey.set(timelineEntryRestoreKey(entry), entry);
  }
  for (const entry of timelineEntriesFromHeartbeatEvents(events)) {
    byKey.set(timelineEntryRestoreKey(entry), entry);
  }

  return Array.from(byKey.values()).sort(
    (left, right) => right.timestamp - left.timestamp || right.id.localeCompare(left.id)
  );
}

function timelineEntriesFromHeartbeatEvents(
  events: Array<Pick<ClientMeetingLogEvent, "id" | "type" | "timestamp" | "payload">>
): TimelineEntry[] {
  const entries: TimelineEntry[] = [];

  for (const event of events) {
    const output = heartbeatOutputFromEvent(event);
    if (!output) {
      continue;
    }

    entries.push({
      id: event.id,
      timestamp: event.timestamp,
      source: output.source,
      cards: output.cards,
      summary: output.summary,
      reviewMarkdown: output.reviewMarkdown,
      reminder: output.ephemeralReminder
    });
  }

  return entries;
}

function timelineEntryRestoreKey(entry: TimelineEntry): string {
  return [
    entry.timestamp,
    entry.source,
    entry.summary,
    entry.reviewMarkdown ?? "",
    entry.reminder ?? ""
  ].join("\u0001");
}

export function latestHeartbeatTimestamp(
  snapshot: {
    events: Array<Pick<ClientMeetingLogEvent, "type" | "timestamp">>;
    metadata?: Pick<ClientMeetingLogMetadata, "startedAt">;
  },
  fallback = snapshot.metadata?.startedAt ?? 0
): number {
  return snapshot.events.reduce(
    (latest, event) =>
      event.type === "heartbeat_output"
        ? Math.max(latest, event.timestamp)
        : latest,
    fallback
  );
}

function latestPiReviewThrough(snapshot: ClientMeetingLogSnapshot): number {
  return snapshot.events.reduce((latest, event) => {
    if (event.type !== "heartbeat_output" || !isRecord(event.payload) ||
        !isRecord(event.payload.output) ||
        (event.payload.output.source !== "pi" && event.payload.output.source !== "openrouter")) {
      return latest;
    }
    const { reviewedThrough } = event.payload;
    return Math.max(latest, typeof reviewedThrough === "number" ? reviewedThrough : event.timestamp);
  }, snapshot.metadata.startedAt);
}

function heartbeatEventCount(
  events: Array<Pick<ClientMeetingLogEvent, "type">>
): number {
  return events.filter((event) => event.type === "heartbeat_output").length;
}

export function latestHeartbeatOutputFromEvents(
  events: Array<Pick<ClientMeetingLogEvent, "type" | "timestamp" | "payload">>
): FacilitatorOutput | null {
  let latest: { timestamp: number; output: FacilitatorOutput } | null = null;

  for (const event of events) {
    const output = heartbeatOutputFromEvent(event);
    if (!output) {
      continue;
    }
    if (!latest || event.timestamp >= latest.timestamp) {
      latest = { timestamp: event.timestamp, output };
    }
  }

  return latest?.output ?? null;
}

function heartbeatReviewVersionsFromEvents(
  events: Array<Pick<ClientMeetingLogEvent, "type" | "timestamp" | "payload">>
): ReviewVersion[] {
  const versions: ReviewVersion[] = [];

  for (const event of events) {
    const output = heartbeatOutputFromEvent(event);
    if (!output) {
      continue;
    }

    versions.push({
      id: heartbeatReviewVersionId(event) ?? `${event.timestamp}-heartbeat-review`,
      timestamp: event.timestamp,
      source: output.source,
      model: output.model,
      markdown: output.reviewMarkdown,
      summary: output.summary
    });
  }

  return versions;
}

function heartbeatReviewVersionId(
  event: Pick<ClientMeetingLogEvent, "payload">
): string | null {
  return isRecord(event.payload) ? stringParam(event.payload.reviewVersionId) : null;
}

function isSameMaterializedReviewVersion(
  materialized: ReviewVersion,
  logged: ReviewVersion
): boolean {
  return (
    materialized.id === logged.id ||
    (materialized.timestamp === logged.timestamp &&
      materialized.markdown === logged.markdown)
  );
}

export function mergeCurrentOutputWithHeartbeatEvents(
  stateCurrentOutput: FacilitatorOutput | null,
  stateTimeline: TimelineEntry[],
  events: Array<Pick<ClientMeetingLogEvent, "type" | "timestamp" | "payload">>
): FacilitatorOutput | null {
  const eventOutput = latestHeartbeatOutputFromEvents(events);
  const timelineOutput = latestHeartbeatOutputFromTimeline(stateTimeline);
  if (!eventOutput) {
    return stateCurrentOutput ?? timelineOutput;
  }

  const latestEventAt = latestHeartbeatTimestamp({ events }, -1);
  const latestStateAt = latestTimelineTimestamp(stateTimeline, -1);
  if (latestEventAt >= latestStateAt) {
    return eventOutput;
  }

  return stateCurrentOutput ?? timelineOutput ?? eventOutput;
}

function latestHeartbeatOutputFromTimeline(
  timeline: TimelineEntry[]
): FacilitatorOutput | null {
  const latest = timeline.reduce<TimelineEntry | null>(
    (currentLatest, entry) =>
      !currentLatest || entry.timestamp >= currentLatest.timestamp
        ? entry
        : currentLatest,
    null
  );
  if (!latest) {
    return null;
  }

  return capFacilitatorOutput({
    source: latest.source,
    cards: latest.cards.slice(0, MAX_HEARTBEAT_OUTPUT_CARDS),
    summary: latest.summary,
    nextHeartbeatHint: "Continue.",
    reviewMarkdown: latest.reviewMarkdown ?? "",
    agendaActions: [],
    uiActions: [],
    ephemeralReminder: latest.reminder ?? null
  });
}

function latestTimelineTimestamp(
  timeline: TimelineEntry[],
  fallback: number
): number {
  return timeline.reduce(
    (latest, entry) => Math.max(latest, entry.timestamp),
    fallback
  );
}

function heartbeatOutputFromEvent(
  event: Pick<ClientMeetingLogEvent, "type" | "payload">
): FacilitatorOutput | null {
  if (event.type !== "heartbeat_output" || !isRecord(event.payload)) {
    return null;
  }

  return facilitatorOutputFromValue(event.payload.output);
}

function facilitatorOutputFromValue(value: unknown): FacilitatorOutput | null {
  if (!isRecord(value)) {
    return null;
  }
  const source = facilitatorSourceFromValue(value.source);
  if (
    !source ||
    typeof value.summary !== "string" ||
    typeof value.reviewMarkdown !== "string"
  ) {
    return null;
  }

  return capFacilitatorOutput({
    source,
    model: typeof value.model === "string" ? value.model : undefined,
    cards: Array.isArray(value.cards)
      ? value.cards.filter(isFacilitatorCard).slice(0, MAX_HEARTBEAT_OUTPUT_CARDS)
      : [],
    summary: value.summary,
    nextHeartbeatHint:
      typeof value.nextHeartbeatHint === "string"
        ? value.nextHeartbeatHint
        : "Continue.",
    reviewMarkdown: value.reviewMarkdown,
    agendaActions: normalizeAgendaActions(value.agendaActions),
    uiActions: normalizeUiActions(value.uiActions),
    ephemeralReminder:
      typeof value.ephemeralReminder === "string"
        ? value.ephemeralReminder
        : null,
    adapterNotice:
      typeof value.adapterNotice === "string" ? value.adapterNotice : undefined
  });
}

function facilitatorSourceFromValue(
  value: unknown
): FacilitatorOutput["source"] | null {
  if (value === "pi" || value === "openrouter" || value === "local-fallback") {
    return value;
  }
  return null;
}

function normalizeHeartbeatRouteOutput(value: unknown): FacilitatorOutput | null {
  if (!isRecord(value)) {
    return null;
  }

  const source = facilitatorSourceFromValue(value.source);
  const reviewMarkdown = stringParam(value.reviewMarkdown);
  if (!source || !reviewMarkdown) {
    return null;
  }

  const summary =
    stringParam(value.summary) ?? "Heartbeat updated the shared review document.";
  const nextHeartbeatHint =
    stringParam(value.nextHeartbeatHint) ?? "Continue with the next heartbeat.";
  const cards = Array.isArray(value.cards)
    ? value.cards
        .map(normalizeFacilitatorCard)
        .filter((card): card is FacilitatorOutput["cards"][number] =>
          Boolean(card)
        )
        .slice(0, MAX_HEARTBEAT_OUTPUT_CARDS)
    : [];

  return capFacilitatorOutput({
    source,
    model: typeof value.model === "string" ? value.model : undefined,
    cards:
      cards.length > 0
        ? cards
        : [
            {
              id: `${Date.now()}-normalized-heartbeat`,
              kind: "heartbeat",
              title: "Heartbeat update",
              body: summary,
              priority: "medium"
            }
          ],
    summary,
    nextHeartbeatHint,
    reviewMarkdown,
    agendaActions: normalizeAgendaActions(value.agendaActions),
    uiActions: normalizeUiActions(value.uiActions),
    ephemeralReminder:
      typeof value.ephemeralReminder === "string" && value.ephemeralReminder.trim()
        ? value.ephemeralReminder.trim()
        : null,
    adapterNotice:
      typeof value.adapterNotice === "string" ? value.adapterNotice : undefined
  });
}

function normalizeFacilitatorCard(
  value: unknown
): FacilitatorOutput["cards"][number] | null {
  if (!isFacilitatorCard(value)) {
    return null;
  }

  const title = stringParam(value.title);
  const body = stringParam(value.body);
  if (!title || !body) {
    return null;
  }

  return {
    id: value.id,
    kind: value.kind,
    title,
    body,
    priority: value.priority
  };
}

function normalizeAgendaActions(value: unknown): FacilitatorOutput["agendaActions"] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isRecord)
    .map((item) => {
      const itemId = stringParam(item.itemId);
      const done = booleanParam(item.done);
      const reason = stringParam(item.reason);
      if (!itemId || done === null || !reason) {
        return null;
      }

      return { itemId, done, reason };
    })
    .filter((item): item is FacilitatorOutput["agendaActions"][number] =>
      Boolean(item)
    );
}

function normalizeUiActions(value: unknown): UiAction[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isRecord)
    .map((item) => {
      if (!isKnownUiTool(item.tool) || !isRecord(item.parameters)) {
        return null;
      }
      const reason = stringParam(item.reason) ?? "Agent proposed a UI action.";
      return {
        tool: item.tool,
        parameters: item.parameters,
        reason
      };
    })
    .filter((item): item is UiAction => Boolean(item));
}

function isKnownUiTool(value: unknown): value is UiAction["tool"] {
  return (
    value === "add_agenda_item" ||
    value === "set_agenda_item" ||
    value === "delete_agenda_item" ||
    value === "send_room_reminder" ||
    value === "update_review_document"
  );
}

function isFacilitatorCard(value: unknown): value is FacilitatorOutput["cards"][number] {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isFacilitatorCardKind(value.kind) &&
    typeof value.title === "string" &&
    typeof value.body === "string" &&
    (value.priority === "low" ||
      value.priority === "medium" ||
      value.priority === "high")
  );
}

function isFacilitatorCardKind(
  value: unknown
): value is FacilitatorOutput["cards"][number]["kind"] {
  return (
    value === "heartbeat" ||
    value === "participation" ||
    value === "risk" ||
    value === "agenda" ||
    value === "decision" ||
    value === "action" ||
    value === "drift" ||
    value === "reminder"
  );
}

function mergeTranscriptLines(
  stateLines: TranscriptLine[],
  eventLines: TranscriptLine[]
): TranscriptLine[] {
  const byId = new Map<string, TranscriptLine>();
  for (const line of [...stateLines, ...eventLines]) {
    byId.set(line.id, line);
  }
  return Array.from(byId.values()).sort(compareTranscriptLines);
}

function mergeReviewVersions(
  stateVersions: ReviewVersion[],
  eventVersions: ReviewVersion[]
): ReviewVersion[] {
  const byId = new Map<string, ReviewVersion>();
  for (const version of [...stateVersions, ...eventVersions]) {
    byId.set(version.id, version);
  }
  return Array.from(byId.values()).sort(
    (left, right) => right.timestamp - left.timestamp || right.id.localeCompare(left.id)
  );
}

export function previousReviewVersion(
  versions: ReviewVersion[],
  currentId: string,
  currentMarkdown: string
): ReviewVersion | undefined {
  const historical = versions.filter((version) => version.source !== "restored");
  const restoredSourceId = restoredHistoricalVersionId(currentId, historical);
  const activeHistoricalId = restoredSourceId ?? currentId;
  const activeIndex = historical.findIndex(
    (version) => version.id === activeHistoricalId
  );
  if (activeIndex >= 0) {
    return historical[activeIndex + 1];
  }
  return historical.find((version) => version.markdown !== currentMarkdown);
}

function restoredHistoricalVersionId(
  currentId: string,
  historical: ReviewVersion[]
): string | undefined {
  const marked = currentId.match(/^\d+-restored-r\d+-(.+)$/)?.[1];
  if (marked) return marked;

  const sequenced = currentId.match(/^\d+-restored-\d+-(.+)$/)?.[1];
  if (sequenced && historical.some((version) => version.id === sequenced)) {
    return sequenced;
  }

  return currentId.match(/^\d+-restored-(.+)$/)?.[1];
}

async function runLocalHeartbeatInBrowser(input: ReturnType<typeof createHeartbeatInput>) {
  const { runLocalFacilitation } = await import("@/lib/facilitator");
  return runLocalFacilitation(input);
}

function normalizeMeetingDraft(
  draft: MeetingConfig,
  agendaText: string,
  participantsText: string
): MeetingConfig {
  return {
    ...draft,
    title: capSetupText(draft.title.trim() || defaultMeeting.title),
    goal: capSetupText(draft.goal.trim() || defaultMeeting.goal),
    context: capSetupText(draft.context.trim()),
    expectedParticipants: clampFiniteNumber(
      draft.expectedParticipants,
      1,
      1,
      MAX_EXPECTED_PARTICIPANTS
    ),
    heartbeatIntervalSeconds: clampFiniteNumber(
      draft.heartbeatIntervalSeconds,
      MIN_HEARTBEAT_INTERVAL_SECONDS,
      MIN_HEARTBEAT_INTERVAL_SECONDS,
      MAX_HEARTBEAT_INTERVAL_SECONDS
    ),
    agenda: parseAgenda(agendaText),
    participants: parseParticipants(participantsText)
  };
}

function normalizeInitialReviewDocument(
  value: unknown,
  meeting: MeetingConfig
): InitialReviewDocument {
  if (!isRecord(value)) {
    return {
      source: "local-fallback",
      markdown: createInitialReviewMarkdown(meeting),
      summary: "Local fallback initialized the meeting review document."
    };
  }

  const source =
    value.source === "pi" || value.source === "openrouter"
      ? value.source
      : "local-fallback";
  return {
    source,
    model: source === "local-fallback"
      ? undefined
      : normalizeFacilitatorModel(value.model),
    markdown:
      typeof value.markdown === "string" && value.markdown.trim()
        ? compactReviewMarkdownForHeartbeat(value.markdown)
        : createInitialReviewMarkdown(meeting),
    summary:
      typeof value.summary === "string" && value.summary.trim()
        ? capText(value.summary, MAX_FACILITATOR_OUTPUT_TEXT_LENGTH)
        : "Initialized the meeting review document.",
    adapterNotice:
      typeof value.adapterNotice === "string"
        ? capText(value.adapterNotice, MAX_FACILITATOR_OUTPUT_TEXT_LENGTH)
        : undefined
  };
}

function parseAgenda(value: string): AgendaItem[] {
  const items = value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_AGENDA_ITEMS);

  return (items.length > 0 ? items : ["Open discussion"]).map((title, index) => ({
    id: `agenda-${index + 1}`,
    title: capSetupText(title),
    done: false
  }));
}

function parseParticipants(value: string) {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_PARTICIPANT_ENTRIES)
    .map((line) => {
      const [name, role] = line.split(/\s+-\s+/, 2);
      return {
        name: capSetupText(name),
        role: role === undefined ? undefined : capSetupText(role)
      };
    });
}

function capSetupText(value: string): string {
  return capText(value, MAX_HEARTBEAT_INPUT_TEXT_LENGTH);
}

function capText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cappedErrorText(error: unknown): string {
  return capText(errorText(error), MAX_FACILITATOR_OUTPUT_TEXT_LENGTH);
}

function cappedStatusText(prefix: string, error: unknown): string {
  return capText(
    `${prefix}${errorText(error)}`,
    MAX_FACILITATOR_OUTPUT_TEXT_LENGTH
  );
}

function clampFiniteNumber(
  value: number,
  fallback: number,
  min: number,
  max?: number
): number {
  const finiteValue = Number.isFinite(value) ? value : fallback;
  const floored = Math.max(min, Math.floor(finiteValue));
  return typeof max === "number" ? Math.min(max, floored) : floored;
}

function stringParam(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function reviewMarkdownFromOutput(output: FacilitatorOutput): string {
  const reviewAction = [...(output.uiActions ?? [])]
    .reverse()
    .find((action) => action.tool === "update_review_document");
  return stringParam(reviewAction?.parameters.markdown) ?? output.reviewMarkdown;
}

function reminderFromOutput(output: FacilitatorOutput): string | null {
  const reminderAction = [...(output.uiActions ?? [])]
    .reverse()
    .find((action) => action.tool === "send_room_reminder");
  return stringParam(reminderAction?.parameters.message);
}

function booleanParam(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isClientStrictPiRequired(): boolean {
  return process.env.NEXT_PUBLIC_ROOMPULSE_REQUIRE_PI === "1";
}

function strictPiFallbackMessage(label: string, adapterNotice?: string): string {
  return `${label} required but route returned local fallback${
    adapterNotice ? `: ${adapterNotice}` : "."
  }`;
}

function getClientPiTimeoutMs(): number {
  const configured = Number(
    process.env.NEXT_PUBLIC_ROOMPULSE_PI_TIMEOUT_MS ??
      process.env.ROOMPULSE_PI_TIMEOUT_MS
  );
  if (Number.isFinite(configured) && configured >= 1_000) {
    return Math.min(configured, 2_147_483_647);
  }

  return DEFAULT_CLIENT_PI_TIMEOUT_MS;
}

function isRetryableMicStartError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error))
    .toLowerCase();
  return (
    message.includes("could not connect to") ||
    message.includes("websocket") ||
    message.includes("local transcription")
  );
}

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError") ||
    (isRecord(error) && error.name === "AbortError")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function formatClock(timestamp: number): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(timestamp));
}

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function latestNormalizedSpeakerLabel(labels: string[]): string | null {
  for (let index = labels.length - 1; index >= 0; index -= 1) {
    const label = normalizeSpeakerLabel(labels[index]);
    if (label) {
      return label;
    }
  }

  return null;
}

function highestSpeakerNumber(labels: string[]): number {
  return labels.reduce((highest, label) => {
    const normalizedLabel = normalizeSpeakerLabel(label);
    const match = normalizedLabel?.match(/^Speaker (\d+)$/);
    const value = match ? Number(match[1]) : 0;
    return Number.isFinite(value) ? Math.max(highest, value) : highest;
  }, 0);
}
