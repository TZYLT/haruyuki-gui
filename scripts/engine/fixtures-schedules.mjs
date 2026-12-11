/**
 * Schedule and contention fixture profile builders for `fixtures-home.mjs`.
 */

const SCHEDULE_CREATED_AT = "2026-02-01T00:00:00.000Z";
const STALE_CLAIM_AT = "2022-01-01T00:00:00.000Z";

function stableJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function jsonl(rows) {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

/**
 * The four scheduled tasks the `schedules` profile seeds.
 *
 * `outcome` is the terminal run outcome the engine writes as `last_outcome_v2`;
 * `ranAt` null means the task has never run, so it has no run-log line either.
 */
const SCHEDULE_TASKS = [
  {
    id: "5a000001",
    name: "Fixture morning digest",
    description: "Read the fixed notes and post a one-line digest.",
    prompt: "Post the fixture morning digest.",
    cron: "0 9 * * *",
    ranAt: "2026-02-20T09:00:00.000Z",
    outcome: "success",
    status: "ok",
    reason: null,
    error: null,
    fireCount: 3,
    failedCount: 0,
    consecutiveFailures: 0,
  },
  {
    id: "5a000002",
    name: "Fixture ledger export",
    description: "Export the fixture ledger to the archive folder.",
    prompt: "Export the fixture ledger.",
    cron: "30 18 * * *",
    ranAt: "2026-02-21T18:30:00.000Z",
    outcome: "failed",
    status: "error",
    reason: "runtime_unavailable",
    error: "the runtime was unavailable when this run was due",
    fireCount: 2,
    failedCount: 1,
    consecutiveFailures: 1,
  },
  {
    id: "5a000003",
    name: "Fixture terminal check",
    description: "Run the fixture check that asks for the terminal tool.",
    prompt: "Run the fixture terminal check.",
    cron: "15 7 * * *",
    ranAt: "2026-02-22T07:15:00.000Z",
    outcome: "skipped",
    status: "skipped",
    reason: null,
    error:
      "unattended approval: this run asked for the terminal tool while no user was watching, " +
      "so the request was denied before the tool ran",
    fireCount: 1,
    failedCount: 0,
    consecutiveFailures: 0,
  },
  {
    id: "5a000004",
    name: "Fixture weekly index",
    description: "Rebuild the fixture index once a week.",
    prompt: "Rebuild the fixture index.",
    cron: "0 6 * * 1",
    ranAt: null,
    outcome: null,
    status: null,
    reason: null,
    error: null,
    fireCount: 0,
    failedCount: 0,
    consecutiveFailures: 0,
  },
];

/** What each seeded task proves, for a consumer that should not re-derive it. */
export const SCHEDULE_FIXTURES = SCHEDULE_TASKS.map((task) => ({
  id: task.id,
  outcome: task.outcome,
  recorded: task.ranAt !== null,
}));

function scheduleTaskRecord(task, { agentId, conversationId }) {
  const terminal = task.ranAt !== null;
  return {
    id: task.id,
    agent_id: agentId,
    conversation_id: conversationId,
    name: task.name,
    description: task.description,
    cron: task.cron,
    timezone: "UTC",
    recurring: true,
    prompt: task.prompt,
    type: "prompt",
    payload: task.prompt,
    target: { kind: "existing", conversation_id: conversationId },
    permission: "standard",
    catch_up: false,
    timeout_minutes: 30,
    wait_minutes: 10,
    status: "active",
    created_at: SCHEDULE_CREATED_AT,
    expires_at: null,
    last_fired_at: task.ranAt,
    fire_count: task.fireCount,
    cancel_reason: null,
    jitter_offset_ms: 0,
    last_run_at: task.ranAt,
    last_run_outcome: null,
    last_run_reason: null,
    last_run_error: task.error,
    last_missed_at: null,
    missed_count: 0,
    failed_count: task.failedCount,
    scheduled_for: null,
    fired_at: null,
    missed_at: null,
    lease: null,
    last_consumed_occurrence: null,
    consecutive_failures: task.consecutiveFailures,
    paused_reason: null,
    last_outcome_v2: terminal ? task.outcome : null,
    last_run_reason_v2: terminal ? task.reason : null,
  };
}

function runLogLine(task, { agentId, conversationId }) {
  const ts = Date.parse(task.ranAt);
  return {
    ts,
    jobId: task.id,
    action: "finished",
    agentId,
    conversationId,
    status: task.status,
    ...(task.outcome === "success" ? {} : { outcome: task.outcome }),
    runOutcome: task.outcome,
    reason: task.reason,
    error: task.error,
    runId: `run-${task.id}`,
    host: "long-lived",
    durationMs: 4200,
    runAtMs: ts - 4200,
    scheduledFor: task.ranAt,
    firedAt: task.ranAt,
  };
}

/** The `schedules` profile: four tasks and the run logs of the three that ran. */
export function buildSchedulesFiles({ baseFiles, agentId, conversationId }) {
  const files = [
    ...baseFiles(),
    {
      path: "schedules.json",
      content: stableJson({
        version: 3,
        scheduler_owner: null,
        scheduler_owners: {},
        signal_state: { cursor: {} },
        tasks: SCHEDULE_TASKS.map((task) => scheduleTaskRecord(task, { agentId, conversationId })),
      }),
    },
  ];
  for (const task of SCHEDULE_TASKS) {
    if (task.ranAt === null) continue;
    files.push({
      path: `runs/${task.id}.jsonl`,
      content: jsonl([runLogLine(task, { agentId, conversationId })]),
    });
  }
  return files;
}

/** The fixed holders of the two `contention` homes; both are deliberately not live. */
export const CONTENTION_HOLDERS = [
  { pid: 990001, nonce: "fixture-holder-a" },
  { pid: 990002, nonce: "fixture-holder-b" },
];

/**
 * One `contention` home: a stale holder claim and the heartbeat it would refresh.
 */
export function buildContentionHomeFiles(holder, homeLockDirectory) {
  return [
    {
      path: `${homeLockDirectory}/holder.json`,
      content: JSON.stringify({
        nonce: holder.nonce,
        pid: holder.pid,
        startedAt: Date.parse(STALE_CLAIM_AT),
      }),
    },
    { path: `${homeLockDirectory}/heartbeat`, content: "", mtime: STALE_CLAIM_AT },
  ];
}
