import {
  blockerCases,
  coordinationCases,
  defaultAgendaItem,
  defaultGoal,
  gateCases,
  readinessCases
} from "./jev-replay-fixtures.mjs";

const baseUrl = process.env.ROOMPULSE_SMOKE_BASE_URL ?? "http://localhost:3000";
const endpoint = new URL("/api/heartbeat/decision", baseUrl);
const timeoutMs = readPositiveInteger(process.env.ROOMPULSE_SMOKE_TIMEOUT_MS, 5_000);
const repeats = readPositiveInteger(process.env.ROOMPULSE_SMOKE_REPEATS, 1);
const only = process.argv[2];

if (process.argv.length > 3 || (only && !["--blocker-only", "--gate-only"].includes(only))) {
  console.error("Use npm run replay:jev with optional -- --blocker-only or -- --gate-only.");
  process.exitCode = 1;
} else {
  const suites = [
    { name: "Blocker evidence", cases: blockerCases, reviewGate: false },
    { name: "Review gate", cases: [...gateCases, ...coordinationCases, ...readinessCases], reviewGate: true }
  ];
  for (const suite of suites) {
    if (only === "--gate-only" && !suite.reviewGate) continue;
    if (only === "--blocker-only" && suite.reviewGate) continue;
    const failed = await replaySuite(suite);
    if (failed) process.exitCode = 1;
  }
}

async function replaySuite({ name, cases, reviewGate }) {
  const counts = {
    errors: 0,
    missedBlockers: 0,
    falseCues: 0,
    wrongEvidence: 0,
    missedReviews: 0,
    falseWakes: 0,
    unavailable: 0,
    skippedCalls: 0
  };
  const latencies = [];
  console.log(`\n${name} · ${cases.length} fixtures × ${repeats} run(s)`);

  for (let attempt = 1; attempt <= repeats; attempt += 1) {
    for (const testCase of cases) {
      const label = repeats === 1 ? testCase.name : `[${attempt}/${repeats}] ${testCase.name}`;
      try {
        const { lineId, review, elapsedMs } = await requestDecision(testCase, reviewGate);
        latencies.push(elapsedMs);
        const issues = [];
        if (lineId !== testCase.expectedLineId) {
          if (lineId === null) counts.missedBlockers++;
          else if (testCase.expectedLineId === null) counts.falseCues++;
          else counts.wrongEvidence++;
          issues.push(`expected evidence ${testCase.expectedLineId ?? "quiet"}, got ${lineId ?? "quiet"}`);
        }
        if (reviewGate) {
          if (review === "unavailable") {
            counts.unavailable++;
          } else if (review !== testCase.expectedReview) {
            if (review === "run") counts.falseWakes++;
            else counts.missedReviews++;
            issues.push(`expected ${testCase.expectedReview}, got ${review}`);
          }
          if (review === "skip") counts.skippedCalls++;
        }
        const result = reviewGate ? `${review}, evidence ${lineId ?? "quiet"}` : `evidence ${lineId ?? "quiet"}`;
        const status = issues.length > 0 ? "FAIL" : review === "unavailable" ? "OPEN" : "PASS";
        if (review === "unavailable") issues.push("Gemini would run");
        const details = issues.length ? ` · ${issues.join(" · ")}` : "";
        console.log(`${status} ${label} (${elapsedMs} ms, ${result})${details}`);
      } catch (error) {
        counts.errors++;
        console.error(`ERROR ${label} – ${error.message}`);
      }
    }
  }

  console.log(
    `Missed blockers ${counts.missedBlockers}, false cues ${counts.falseCues}, wrong evidence ${counts.wrongEvidence}, request errors ${counts.errors}.`
  );
  if (reviewGate) {
    const total = cases.length * repeats;
    console.log(
      `Missed reviews ${counts.missedReviews}, unnecessary wakes ${counts.falseWakes}, fail-open results ${counts.unavailable}.`
    );
    console.log(
      `Gate skipped ${counts.skippedCalls} of ${total} reviews (${Math.round(counts.skippedCalls / total * 100)}%) against an always-review baseline on these fixtures.`
    );
  }
  if (latencies.length > 0) {
    latencies.sort((a, b) => a - b);
    console.log(`Request latency p50 ${percentile(latencies, 0.5)} ms, p95 ${percentile(latencies, 0.95)} ms.`);
  }

  const positiveCases = cases.filter((testCase) => testCase.expectedLineId !== null).length * repeats;
  if (counts.missedBlockers === positiveCases) {
    console.error(
      "All blocker cases stayed quiet. Check that the running server has ROOMPULSE_ENABLE_JEV=1 and a working OpenRouter key."
    );
  }
  if (reviewGate && counts.skippedCalls === 0) {
    console.error("The gate did not skip any review. Check whether live Jev is enabled.");
    return true;
  }
  const { skippedCalls, unavailable, ...failures } = counts;
  return Object.values(failures).some((count) => count > 0);
}

async function requestDecision(testCase, reviewGate) {
  const startedAt = performance.now();
  const transcript = testCase.lines.map((text, index) => ({ id: `line-${index + 1}`, text }));
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      goal: testCase.goal ?? defaultGoal,
      agendaItem: testCase.agendaItem ?? defaultAgendaItem,
      transcript,
      ...(reviewGate ? { reviewGate: true } : {})
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const result = await response.json();
  const lineId = result?.cue === null ? null : result?.cue?.lineId;
  if (lineId !== null && !transcript.some((line) => line.id === lineId)) {
    throw new Error("Invalid cue response");
  }
  if (reviewGate && !["run", "skip", "unavailable"].includes(result?.review)) {
    throw new Error("Missing or invalid review gate response");
  }
  return { lineId, review: result.review, elapsedMs: Math.round(performance.now() - startedAt) };
}

function percentile(sorted, fraction) {
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function readPositiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
