#!/usr/bin/env node
/**
 * fixtures-home.mjs - generate the deterministic engine-home fixtures.
 *
 * Usage:
 *   node scripts/engine/fixtures-home.mjs --out <dir> [--force]
 *   node scripts/engine/fixtures-home.mjs --profile <name> --out <dir> [--force]
 *   node scripts/engine/fixtures-home.mjs --check --out <dir> [--profile <name>]
 *   node scripts/engine/fixtures-home.mjs --list-profiles
 *   node scripts/engine/fixtures-home.mjs --help
 *
 * The home is what `HARUYUKI_HOME` names: the engine reads its settings, its
 * local backend records, its schedules and the transcripts below it. This script
 * writes that tree so later work has one fixed input, instead of whatever an
 * author's machine happens to contain.
 *
 * ## The format is the engine's own, not an invention
 *
 * Every path and shape below is read off the code that owns it - the 0.7.0
 * bundle's local backend for the home records, and the shell's home-lock module
 * for the claim - not guessed:
 *
 *   settings.json                       `SettingsManager.getSettingsPath()` ->
 *                                       `appHomePath(["settings.json"])`
 *   lc-local-backend/agents/<b64url(id)>.json
 *                                       `APP_SUBDIRS.localBackend` +
 *                                       `LocalStore.persistAgent()`
 *   lc-local-backend/conversations/<b64url(key)>/
 *     conversation.json                 `persistConversationState()`
 *     manifest.json                     `createLocalTranscriptManifest()`
 *     messages.jsonl                    `rewriteConversationSessionTranscript()`
 *   schedules.json                      `getScheduleFilePath()`, version 3
 *   runs/<task id>.jsonl                `resolveCronRunLogPath()`; one
 *                                       `{action:"finished"}` row per run
 *   .haruyuki-engine-home-lock/holder.json
 *                                       `HOME_LOCK_DIR_NAME` +
 *                                       `{nonce, pid, startedAt}`;
 *     heartbeat                         an empty file whose mtime is the beat
 *
 * `<b64url(key)>` is `encodePathSegment(conversationKey(id, agentId))`, and
 * `conversationKey()` is `default:<agent id>` for the default conversation. The
 * transcript is the version-3 `pi-session-entry-jsonl` format: one
 * `{type:"session"}` header row, then one `{type:"message"}` row per message
 * linked by `parentId`; `messages.jsonl` and the manifest must agree or the
 * engine demands a migration.
 *
 * The message bodies reproduce the fields `LocalStore` persists
 * (`appendUserLocalMessage`, `assistantLocalMessageForAppend`,
 * `appendToolResultMessage`). Block kinds covered: a plain user turn, an
 * assistant turn with a fenced code block, a reasoning block, a tool call with
 * arguments plus its result, and a notice. The notice is authored the way the
 * engine authors one - as a user message carrying a `<task-notification>`,
 * which `packages/core/src/content/notice.ts` lifts into a `notice` block.
 *
 * ## Profiles
 *
 * `base` is the default and its file set and bytes are pinned by
 * `fixtures-home.test.ts`, so no profile may change them. `--profile` opts into
 * one self-contained tree instead:
 *
 *   agents       two agents in one home, each with a default conversation and a
 *                non-default session. Session-list reads skip `default`, which
 *                is why every agent also gets a non-default session.
 *   sessions     four conversations whose transcripts sit in 2024-06, 2025-11,
 *                2026-01 and 2026-03, so `start_date`/`end_date` message search
 *                can select a subset by date.
 *   deletable    the base home plus one standalone conversation that nothing
 *                else references: deleting its directory leaves no dangling
 *                record, so a lookup of that id must answer "missing".
 *   hidden       the base home plus three hidden sessions - one dream run, one
 *                reflection run, one scheduled run's target. Each carries the
 *                `hidden`/`origin`/`context_mode` provenance the engine reads,
 *                plus the run metadata for its origin where one exists.
 *   schedules    four scheduled tasks covering the four run states: succeeded,
 *                failed, skipped after an unattended approval denial, and never
 *                run. The three that ran also have a `runs/<task id>.jsonl`
 *                entry; the never-run task has no log file.
 *   contention   two homes, each holding only the holder-lock claim a home-claim
 *                contention check needs: `.haruyuki-engine-home-lock/holder.json`
 *                naming a synthetic holder, and the empty `heartbeat` file the
 *                claim layout defines. Both files are seeded stale - the pid is
 *                not expected to be alive and the heartbeat's mtime is fixed in
 *                the past - so a scenario can reclaim one home without touching
 *                the other. To exercise a live holder, a scenario rewrites the
 *                record with its own pid and refreshes the heartbeat.
 *
 * ## Determinism
 *
 * Every id, date and body is a constant in this file. Nothing reads the clock,
 * the machine name, the home directory or a random source, object keys are
 * sorted before serialising, and the file list is sorted before it is written.
 * Two runs into two directories therefore produce the same files with the same
 * bytes; `--check` re-derives the same tree and compares it byte for byte.
 *
 * The session header's `cwd` is the one field whose engine value is machine
 * specific (`process.cwd()`). It is written as `.` here so no generating
 * machine's path can leak into the home, and no local backend read path
 * consults it (only the transcript import adapter does).
 *
 * The synthetic holder in each `contention` home is the only place where a
 * fixed number other than a timestamp is written. Its pid is not expected to be
 * alive, and its empty `heartbeat` file's mtime is set to the same fixed instant
 * as the record's `startedAt`, so the claim reads as stale by construction
 * rather than by whichever pid the generating machine once handed out.
 *
 * ## Safety
 *
 * The only side effects are creating directories, writing the files below, and
 * setting the one heartbeat mtime described above. Nothing is deleted, and a
 * non-empty target is refused unless `--force` is given, so `--force` can never
 * destroy a file the caller put there.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

/** The seeded agent. `agent-local-` is the only prefix the engine treats as local. */
export const AGENT_ID = "agent-local-00000000-0000-4000-8000-000000000001";

/** The second agent, used only by the `agents` profile. */
export const SECOND_AGENT_ID = "agent-local-00000000-0000-4000-8000-000000000003";

/** The engine's own id for an agent's primary conversation. */
export const CONVERSATION_ID = "default";

/** Sessions the profiles add beside the base conversation. */
export const AGENT_PLAN_CONVERSATION_ID = "session-agent-a-plan";
export const AGENT_REVIEW_CONVERSATION_ID = "session-agent-b-review";
export const DATED_CONVERSATION_IDS = [
  "session-2024-06-recap",
  "session-2025-11-recap",
  "session-2026-01-recap",
];
export const DELETABLE_CONVERSATION_ID = "session-delete-target-0001";

/** The hidden sessions: one per origin the engine reads from a home. */
export const HIDDEN_CONVERSATIONS = [
  { id: "session-dream-0001", origin: "dream" },
  { id: "session-reflection-0001", origin: "reflection" },
  { id: "session-schedule-0001", origin: "background" },
];

/** The two homes of the `contention` profile. */
export const CONTENTION_HOMES = ["home-a", "home-b"];

/** The claim directory name the shell's home lock owns; the fixture reuses it. */
export const HOME_LOCK_DIRECTORY = ".haruyuki-engine-home-lock";

import {
  buildContentionHomeFiles,
  buildSchedulesFiles,
  CONTENTION_HOLDERS,
  SCHEDULE_FIXTURES,
} from "./fixtures-schedules.mjs";

export { SCHEDULE_FIXTURES };

const DEVICE_ID = "00000000-0000-4000-8000-000000000002";
const AGENT_NAME = "Fixture Agent";
const AGENT_DESCRIPTION = "Deterministic agent seeded by the fixture home generator.";
const AGENT_SYSTEM =
  "You are the fixture agent of a test home.\n\n" +
  "Answer in one short paragraph. Never mention real people, credentials or machine paths.";
const REVIEWER_NAME = "Fixture Reviewer";
const REVIEWER_DESCRIPTION = "Second deterministic agent seeded by the fixture home generator.";
const REVIEWER_SYSTEM =
  "You are the reviewer agent of a test home.\n\n" +
  "Answer in one short sentence. Never mention real people, credentials or machine paths.";

/**
 * The one frozen instant. 2026-01-01 UTC is deliberately avoided: the engine
 * treats that whole day as a synthetic timestamp and repairs it from file
 * mtimes, which would make the tree drift on the second read.
 */
const STARTED_AT = "2026-03-02T09:00:00.000Z";
const STEP_MS = 60_000;

/** Profile dates, all fixed so a re-run cannot interpolate a new one. */
const PLAN_STARTED_AT = "2026-03-02T10:00:00.000Z";
const REVIEWER_STARTED_AT = "2026-03-02T11:00:00.000Z";
const REVIEW_STARTED_AT = "2026-03-02T12:00:00.000Z";
const DELETE_TARGET_STARTED_AT = "2026-03-02T13:00:00.000Z";
const DREAM_STARTED_AT = "2026-02-10T02:00:00.000Z";
const REFLECTION_STARTED_AT = "2026-02-11T03:00:00.000Z";
const SCHEDULE_HIDDEN_STARTED_AT = "2026-02-12T04:00:00.000Z";
const SCHEDULE_CREATED_AT = "2026-02-01T00:00:00.000Z";
const STALE_CLAIM_AT = "2022-01-01T00:00:00.000Z";

/** The dated conversations, oldest first; each text names its own era word. */
const DATED_SESSIONS = [
  {
    id: DATED_CONVERSATION_IDS[0],
    startedAt: "2024-06-14T08:00:00.000Z",
    summary: "Recap: the kiln project",
    user: "Archive note: the kiln project shipped in June, and the old index still lists it.",
    assistant:
      "Recorded: the kiln project shipped, and the archive index now points at the June entry.",
  },
  {
    id: DATED_CONVERSATION_IDS[1],
    startedAt: "2025-11-20T15:30:00.000Z",
    summary: "Recap: the harbor review",
    user: "Archive note: the harbor review moved to November, and the old reminder is closed.",
    assistant:
      "Recorded: the harbor review moved, and the archive index points at the November entry.",
  },
  {
    id: DATED_CONVERSATION_IDS[2],
    startedAt: "2026-01-15T07:30:00.000Z",
    summary: "Recap: the lamp inventory",
    user: "Archive note: the lamp inventory started in January, and the ledger is open.",
    assistant: "Recorded: the lamp inventory started, and the ledger points at the January entry.",
  },
];

/** A fixed step after the start, so every date in the base home is reproducible. */
function at(step) {
  return new Date(Date.parse(STARTED_AT) + step * STEP_MS).toISOString();
}

/** A fixed step after any instant, for the profile conversations. */
function minutesAfter(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * STEP_MS).toISOString();
}

/** `encodePathSegment`: the engine base64url-encodes ids before using them as names. */
function encodePathSegment(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

/** The directory the engine persists one conversation under, home-relative. */
export function conversationDirectoryPath(agentId, conversationId) {
  return path.posix.join(
    "lc-local-backend",
    "conversations",
    encodePathSegment(`${conversationId}:${agentId}`),
  );
}

/** The local backend's agent record path, home-relative. */
function agentPath(agentId) {
  return path.posix.join("lc-local-backend", "agents", `${encodePathSegment(agentId)}.json`);
}

/** Recursively sort object keys, so a serialised file never depends on write order. */
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) sorted[key] = stableValue(value[key]);
    return sorted;
  }
  return value;
}

/** JSON a reader sees: two-space indent and a trailing newline, like `persistAgent`. */
function stableJson(value) {
  return `${JSON.stringify(stableValue(value), null, 2)}\n`;
}

/** JSONL rows: one compact object per line, like the transcript writer. */
function jsonl(rows) {
  return rows.map((row) => JSON.stringify(stableValue(row))).join("\n") + "\n";
}

/** Code-unit path order; the sort must not depend on the host locale. */
function byPath(left, right) {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/** The settings the engine starts from; the values are `DEFAULT_SETTINGS` verbatim. */
function settingsRecord() {
  return {
    lastAgent: AGENT_ID,
    tokenStreaming: false,
    reasoningTabCycleEnabled: false,
    showCompactions: false,
    conversationSwitchAlertEnabled: false,
    sessionContextEnabled: true,
    autoConversationTitles: false,
    autoConversationTitlesRollbackApplied: true,
    includeWorktreeTool: true,
    topicMarkingEnabled: true,
    recentModels: [],
    memoryReminderInterval: 0,
    reflectionOnCompaction: true,
    reflectionEveryUserMessages: 0,
    reflectionTimeoutMinutes: 3,
    reflectionDeleteSessionOnSuccess: true,
    deviceId: DEVICE_ID,
  };
}

/** `normalizeAgentRecord` reads exactly these fields. */
function agentRecord({
  id = AGENT_ID,
  name = AGENT_NAME,
  description = AGENT_DESCRIPTION,
  system = AGENT_SYSTEM,
  tags = ["fixture"],
} = {}) {
  return { id, name, description, system, tags, model: "local/default", model_settings: {} };
}

/** The second agent's record, same shape with its own fixed text. */
function reviewerAgentRecord() {
  return agentRecord({
    id: SECOND_AGENT_ID,
    name: REVIEWER_NAME,
    description: REVIEWER_DESCRIPTION,
    system: REVIEWER_SYSTEM,
    tags: ["fixture", "review"],
  });
}

/** Usage fields `assistantLocalMessageForAppend` writes; all zero, nothing was billed. */
function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** The message context every constructor fills into metadata. */
const BASE_CONTEXT = { agentId: AGENT_ID, conversationId: CONVERSATION_ID };

/** The metadata block every persisted local message carries. */
function messageMetadata(iso, context) {
  return {
    created_at: iso,
    updated_at: iso,
    agent_id: context.agentId,
    conversation_id: context.conversationId,
  };
}

/** One user turn, in the shape `appendUserLocalMessage` persists. */
function userMessage(id, iso, text, context = BASE_CONTEXT) {
  return {
    id,
    role: "user",
    metadata: messageMetadata(iso, context),
    content: [{ type: "text", text }],
    timestamp: Date.parse(iso),
  };
}

/** One assistant turn, in the shape `assistantLocalMessageForAppend` persists. */
function assistantMessage(id, iso, content, context = BASE_CONTEXT) {
  return {
    id,
    role: "assistant",
    metadata: messageMetadata(iso, context),
    content,
    api: "local",
    provider: "local",
    model: "local",
    usage: emptyUsage(),
    stopReason: "stop",
    timestamp: Date.parse(iso),
  };
}

/** One tool result, in the shape `appendToolResultMessage` persists. */
function toolResultMessage(id, iso, toolName, toolCallId, text, context = BASE_CONTEXT) {
  return {
    id,
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: Date.parse(iso),
    metadata: messageMetadata(iso, context),
  };
}

/** A one-block assistant body. */
function textBlocks(text) {
  return [{ type: "text", text }];
}

const TOOL_CALL_ID = "call-fixture-0001";

/** The five messages of the preset conversation, oldest first. */
function transcriptMessages() {
  return [
    userMessage(
      "ui-msg-1",
      at(1),
      "Explain how this fixture home stores one conversation, then show the transcript header.",
    ),
    assistantMessage("ui-msg-2", at(2), [
      {
        type: "text",
        text:
          "A conversation is one directory with three files: the record, the transcript " +
          "manifest and the JSONL transcript itself. The first line is the session header:\n\n" +
          "```json\n" +
          '{\n  "type": "session",\n  "version": 3,\n  "id": "default",\n  "cwd": "."\n}\n' +
          "```\n\n" +
          "Every later line is one message entry, linked to the previous one by `parentId`.",
      },
    ]),
    assistantMessage("ui-msg-3", at(3), [
      {
        type: "thinking",
        thinking:
          "The listing path reads the agent record first, then the conversation record, then " +
          "the transcript. Checking those three in that order keeps the answer grounded in " +
          "what is actually on disk.",
      },
      {
        type: "toolCall",
        id: TOOL_CALL_ID,
        name: "read_file",
        arguments: { path: "notes/layout.md" },
      },
    ]),
    toolResultMessage(
      "ui-msg-4",
      at(4),
      "read_file",
      TOOL_CALL_ID,
      "notes/layout.md: 4 lines, 118 bytes.",
    ),
    userMessage(
      "ui-msg-5",
      at(5),
      "<task-notification>\n" +
        "<task-id>task-fixture-0001</task-id>\n" +
        "<summary>Fixture home written</summary>\n" +
        "<result>5 transcript entries in 1 conversation directory.</result>\n" +
        "</task-notification>",
    ),
  ];
}

/** The transcript manifest; `validateLocalTranscriptManifest` accepts only this triple. */
function transcriptManifest(createdAt = STARTED_AT) {
  return {
    schema_version: 2,
    message_format: "pi-session-entry-jsonl",
    provider_stack: "pi-ai",
    created_at: createdAt,
  };
}

/** Eight-character entry ids, the width `nextSessionEntryId` produces. */
function entryId(index) {
  return `e${String(index + 1).padStart(7, "0")}`;
}

/** The version-3 session header plus one entry per message, chained by `parentId`. */
function transcriptRows(messages, conversationId = CONVERSATION_ID, startedAt = STARTED_AT) {
  const rows = [
    { type: "session", version: 3, id: conversationId, timestamp: startedAt, cwd: "." },
  ];
  let parentId = null;
  for (const [index, message] of messages.entries()) {
    const id = entryId(index);
    rows.push({ type: "message", id, parentId, timestamp: message.metadata.created_at, message });
    parentId = id;
  }
  return rows;
}

/**
 * The persisted conversation record and its transcript.
 *
 * `extra` carries the fields only some conversations have: `hidden`, `origin`,
 * `context_mode`, the parent fields a fork records, `tags`, and the run
 * metadata behind a dream or reflection session.
 */
function conversationFiles({
  agentId,
  conversationId,
  messages,
  createdAt,
  summary = null,
  extra = {},
}) {
  const lastIso =
    messages.length > 0 ? messages[messages.length - 1].metadata.created_at : createdAt;
  const record = {
    id: conversationId,
    agent_id: agentId,
    archived: false,
    archived_at: null,
    created_at: createdAt,
    updated_at: lastIso,
    last_message_at: messages.length > 0 ? lastIso : null,
    summary,
    in_context_message_ids: messages.map((message) => message.id),
    ...extra,
  };
  const directory = conversationDirectoryPath(agentId, conversationId);
  return [
    { path: `${directory}/conversation.json`, content: stableJson(record) },
    { path: `${directory}/manifest.json`, content: stableJson(transcriptManifest(createdAt)) },
    {
      path: `${directory}/messages.jsonl`,
      content: jsonl(transcriptRows(messages, conversationId, createdAt)),
    },
  ];
}

/** A two-turn conversation from a fixed instant, with an optional summary. */
function exchangeFiles({
  agentId,
  conversationId,
  startedAt,
  user,
  assistant,
  summary = null,
  extra = {},
}) {
  const context = { agentId, conversationId };
  const messages = [
    userMessage(`${conversationId}-1`, startedAt, user, context),
    assistantMessage(
      `${conversationId}-2`,
      minutesAfter(startedAt, 1),
      textBlocks(assistant),
      context,
    ),
  ];
  return conversationFiles({
    agentId,
    conversationId,
    messages,
    createdAt: startedAt,
    summary,
    extra,
  });
}

/** The `base` profile: one agent, one conversation. */
function baseFiles() {
  return [
    { path: "settings.json", content: stableJson(settingsRecord()) },
    { path: agentPath(AGENT_ID), content: stableJson(agentRecord()) },
    ...conversationFiles({
      agentId: AGENT_ID,
      conversationId: CONVERSATION_ID,
      messages: transcriptMessages(),
      createdAt: STARTED_AT,
    }),
  ];
}

/** The `agents` profile: both agents get a default and a non-default session. */
function agentsFiles() {
  return [
    ...baseFiles(),
    { path: agentPath(SECOND_AGENT_ID), content: stableJson(reviewerAgentRecord()) },
    ...exchangeFiles({
      agentId: AGENT_ID,
      conversationId: AGENT_PLAN_CONVERSATION_ID,
      startedAt: PLAN_STARTED_AT,
      summary: "Plan the two-agent fixture",
      user: "Draft the plan for a home that holds two agents.",
      assistant: "The plan keeps each agent's sessions in its own conversation list.",
    }),
    ...exchangeFiles({
      agentId: SECOND_AGENT_ID,
      conversationId: CONVERSATION_ID,
      startedAt: REVIEWER_STARTED_AT,
      user: "Introduce the reviewer fixture.",
      assistant: "The reviewer fixture reads one conversation and answers in a sentence.",
    }),
    ...exchangeFiles({
      agentId: SECOND_AGENT_ID,
      conversationId: AGENT_REVIEW_CONVERSATION_ID,
      startedAt: REVIEW_STARTED_AT,
      summary: "Review the two-agent fixture",
      user: "Review the plan fixture for duplicate session ids.",
      assistant: "No duplicate ids: each agent's list holds only its own session.",
    }),
  ];
}

/** The `sessions` profile: the base conversation plus three dated ones. */
function sessionsFiles() {
  const files = baseFiles();
  for (const session of DATED_SESSIONS) {
    files.push(
      ...exchangeFiles({
        agentId: AGENT_ID,
        conversationId: session.id,
        startedAt: session.startedAt,
        summary: session.summary,
        user: session.user,
        assistant: session.assistant,
      }),
    );
  }
  return files;
}

/** The `deletable` profile: the base home plus one unreferenced conversation. */
function deletableFiles() {
  return [
    ...baseFiles(),
    ...exchangeFiles({
      agentId: AGENT_ID,
      conversationId: DELETABLE_CONVERSATION_ID,
      startedAt: DELETE_TARGET_STARTED_AT,
      summary: "Delete target",
      user: "Delete this session to exercise how a missing conversation is reported.",
      assistant: "This session is the deletion target; no other fixture record points at it.",
    }),
  ];
}

/** The run metadata a dream session's record carries; the engine drops a partial one. */
const DREAM_METADATA = {
  runId: "dream-fixture-0001",
  triggerSource: "manual",
  agentId: AGENT_ID,
  conversationId: HIDDEN_CONVERSATIONS[0].id,
  tierPlan: ["tidy", "think"],
  tierReached: "tidy",
  startedAt: Date.parse(DREAM_STARTED_AT),
  endedAt: Date.parse(minutesAfter(DREAM_STARTED_AT, 4)),
  baselineSha: "0000000000000000000000000000000000000000",
  budgetTokens: 4096,
  spentTokens: 1024,
  timeLimitMinutes: 10,
  status: "succeeded",
  reportPath: null,
  handoff: null,
};

/** The run metadata a reflection session's record carries. */
const REFLECTION_METADATA = {
  runId: "reflection-fixture-0001",
  triggerSource: "user-messages",
  parentConversationId: CONVERSATION_ID,
  startedAt: Date.parse(REFLECTION_STARTED_AT),
  deadlineAt: Date.parse(minutesAfter(REFLECTION_STARTED_AT, 3)),
  status: "succeeded",
};

/** The `hidden` profile: one hidden session per origin, each with provenance. */
function hiddenFiles() {
  return [
    ...baseFiles(),
    ...exchangeFiles({
      agentId: AGENT_ID,
      conversationId: HIDDEN_CONVERSATIONS[0].id,
      startedAt: DREAM_STARTED_AT,
      summary: "Dream run dream-fixture-0001",
      user: "Tidy the fixture notes and report what changed.",
      assistant: "Tidied two stale notes; no memory block needed a rewrite.",
      extra: { hidden: true, origin: "dream", context_mode: "standalone", dream: DREAM_METADATA },
    }),
    ...exchangeFiles({
      agentId: AGENT_ID,
      conversationId: HIDDEN_CONVERSATIONS[1].id,
      startedAt: REFLECTION_STARTED_AT,
      summary: "Reflection run reflection-fixture-0001",
      user: "Reflect on the last three turns and keep one durable lesson.",
      assistant: "Kept one lesson: read the record before the transcript.",
      extra: {
        hidden: true,
        origin: "reflection",
        context_mode: "inherited-history",
        parent_conversation_id: CONVERSATION_ID,
        inherited_message_count: 3,
        inherited_through_message_id: "ui-msg-3",
        reflection: REFLECTION_METADATA,
      },
    }),
    ...exchangeFiles({
      agentId: AGENT_ID,
      conversationId: HIDDEN_CONVERSATIONS[2].id,
      startedAt: SCHEDULE_HIDDEN_STARTED_AT,
      summary: "Nightly fixture sweep",
      user: "Run the scheduled fixture sweep.",
      assistant: "Sweep complete: 0 problems, 1 file refreshed.",
      extra: {
        hidden: true,
        origin: "background",
        context_mode: "standalone",
        tags: ["origin:schedule"],
      },
    }),
  ];
}

function schedulesFiles() {
  return buildSchedulesFiles({
    baseFiles,
    agentId: AGENT_ID,
    conversationId: CONVERSATION_ID,
  });
}

function contentionHomeFiles(holder) {
  return buildContentionHomeFiles(holder, HOME_LOCK_DIRECTORY);
}

/** One-line descriptions, in the order `--list-profiles` prints them. */
export const PROFILE_DESCRIPTIONS = {
  base: "The clean engine home: one agent, one five-message conversation, settings.",
  agents: "Two agents in one home, each with its own default and listed session.",
  sessions: "Four conversations dated 2024-06, 2025-11, 2026-01 and 2026-03.",
  deletable: "The base home plus one unreferenced conversation to delete.",
  hidden: "Three hidden sessions: dream, reflection and a scheduled run's target.",
  schedules: "Four scheduled tasks: success, failure, skipped and never run.",
  contention: "Two homes, each with a stale holder-lock claim and its heartbeat.",
};

/** Every profile name, in the order the usage text lists them. */
export const PROFILE_NAMES = Object.keys(PROFILE_DESCRIPTIONS);

/** The builders for the profiles that write a single home at `--out`. */
const ONE_HOME_FILES = {
  base: baseFiles,
  agents: agentsFiles,
  sessions: sessionsFiles,
  deletable: deletableFiles,
  hidden: hiddenFiles,
  schedules: schedulesFiles,
};

/** One home in a profile: an output-relative path plus the files below it. */
function profileHomes(profile) {
  if (profile === "contention") {
    return CONTENTION_HOMES.map((home, index) => ({
      path: home,
      files: contentionHomeFiles(CONTENTION_HOLDERS[index]),
    }));
  }
  const build = ONE_HOME_FILES[profile];
  if (build === undefined) {
    throw new FixtureHomeRefusal(
      `unknown profile: ${profile} (known: ${PROFILE_NAMES.join(", ")})`,
    );
  }
  return [{ path: "", files: build() }];
}

/**
 * The whole fixture for one profile as a sorted list of `{ home, path, content }`.
 *
 * `path` is relative to `--out` and includes the home prefix for a multi-home
 * profile; `home` is that prefix (empty for a one-home profile). A file may also
 * carry a fixed `mtime` (only the contention heartbeat does); it is metadata, not
 * content, and `checkHome` deliberately ignores it. This is the single source of
 * truth for both modes: `writeHome` writes it and `checkHome` compares against
 * it, so the two cannot disagree.
 */
export function profileFiles(profile = "base") {
  const files = [];
  for (const home of profileHomes(profile)) {
    for (const file of home.files) {
      files.push({
        home: home.path,
        path: home.path === "" ? file.path : `${home.path}/${file.path}`,
        content: file.content,
        ...(file.mtime === undefined ? {} : { mtime: file.mtime }),
      });
    }
  }
  return files.sort(byPath);
}

/** The `base` profile's files, kept as the generator's primary export. */
export function homeFiles() {
  return profileFiles("base");
}

/** A refusal: bad usage, or a target the caller has not authorised overwriting. */
export class FixtureHomeRefusal extends Error {}

/** `null` when the directory does not exist, else its entry names. */
function readDirectoryNames(root) {
  if (!existsSync(root)) return null;
  if (!statSync(root).isDirectory()) throw new FixtureHomeRefusal(`not a directory: ${root}`);
  return readdirSync(root);
}

/** Absolute path of one generated file inside `root`. */
function absolutePath(root, relative) {
  return path.join(root, ...relative.split("/"));
}

/**
 * Write one profile below `out`.
 *
 * A missing or empty target is used as is. A non-empty target is refused unless
 * `force` is set, and even then nothing is deleted: the generated files are
 * overwritten and anything else the caller put there is left alone. A
 * multi-home profile writes one subdirectory per home, so its `out` is the
 * fixture root rather than an engine home. A file with a fixed `mtime` also gets
 * that mtime set; no other metadata is touched.
 */
export function writeHome({ out, force = false, profile = "base" }) {
  const root = path.resolve(out);
  const files = profileFiles(profile);
  const entries = readDirectoryNames(root);
  if (entries !== null && entries.length > 0 && !force) {
    throw new FixtureHomeRefusal(
      `refusing to write into a non-empty directory: ${root} (pass --force to overwrite)`,
    );
  }
  for (const file of files) {
    const target = absolutePath(root, file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file.content, "utf8");
    if (file.mtime !== undefined) utimesSync(target, new Date(file.mtime), new Date(file.mtime));
  }
  return {
    out: root,
    profile,
    files: files.map((file) => file.path),
    homes: [...new Set(files.map((file) => file.home))],
  };
}

/**
 * Compare an existing tree with what `writeHome` would write for one profile.
 *
 * Only the generated file set is compared. A home the engine has touched also
 * holds derived files (logs, caches, a memory repository); those are not drift,
 * so they are ignored on purpose. `changed` is byte inequality, not a semantic
 * diff, so a reformatted or re-serialised file still counts; a file's mtime is
 * metadata and is not compared, because a scenario is expected to refresh the
 * contention heartbeat when it builds a live holder.
 */
export function checkHome({ out, profile = "base" }) {
  const root = path.resolve(out);
  const files = profileFiles(profile);
  const missing = [];
  const changed = [];
  for (const file of files) {
    let actual;
    try {
      actual = readFileSync(absolutePath(root, file.path), "utf8");
    } catch {
      missing.push(file.path);
      continue;
    }
    if (actual !== file.content) changed.push(file.path);
  }
  return {
    out: root,
    profile,
    files: files.map((file) => file.path),
    missing,
    changed,
    ok: missing.length === 0 && changed.length === 0,
  };
}

const USAGE = `Usage:
  node scripts/engine/fixtures-home.mjs [--profile <name>] --out <dir> [--force]
  node scripts/engine/fixtures-home.mjs [--profile <name>] --check --out <dir>
  node scripts/engine/fixtures-home.mjs --list-profiles

Modes:
  (default)        Write the fixture below --out.
  --check          Compare an existing tree with the generator; exit 1 on drift.
  --profile NAME   Generate one named profile (default: base). See --list-profiles.
  --force          Allow writing into a non-empty directory (nothing is deleted).
  --list-profiles  Print the profile names and their one-line descriptions.
  --help           Print this text and exit 0.
`;

/** Read the flag's value, refusing a missing or flag-shaped one. */
function nextValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new FixtureHomeRefusal(`${flag} requires a value`);
  }
  return value;
}

/** Parse the CLI arguments; anything unrecognised is a refusal. */
function parseArgs(argv) {
  const options = {
    out: null,
    profile: "base",
    force: false,
    check: false,
    help: false,
    listProfiles: false,
  };
  const valueFlags = { "--out": "out", "--profile": "profile" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const key = valueFlags[arg];
    if (key !== undefined) {
      options[key] = nextValue(argv, index, arg);
      index += 1;
    } else if (arg === "--force") {
      options.force = true;
    } else if (arg === "--check") {
      options.check = true;
    } else if (arg === "--list-profiles") {
      options.listProfiles = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new FixtureHomeRefusal(`unknown argument: ${arg}`);
    }
  }
  return options;
}

/** Run one mode; returns the process exit code (0 ok, 1 drift). */
function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (options.listProfiles) {
    for (const name of PROFILE_NAMES) {
      console.log(`${name}: ${PROFILE_DESCRIPTIONS[name]}`);
    }
    return 0;
  }
  if (options.out === null) {
    throw new FixtureHomeRefusal("--out <dir> is required");
  }
  if (!PROFILE_NAMES.includes(options.profile)) {
    throw new FixtureHomeRefusal(
      `unknown profile: ${options.profile} (known: ${PROFILE_NAMES.join(", ")})`,
    );
  }
  const suffix = options.profile === "base" ? "" : ` (profile ${options.profile})`;
  if (options.check) {
    const report = checkHome({ out: options.out, profile: options.profile });
    if (report.ok) {
      console.log(
        `ok: ${report.out} matches the generator (${report.files.length} files)${suffix}`,
      );
      return 0;
    }
    for (const file of report.missing) {
      console.error(`missing: ${file}`);
    }
    for (const file of report.changed) {
      console.error(`changed: ${file}`);
    }
    console.error(`drift: ${report.out} does not match the generator${suffix}`);
    return 1;
  }
  const result = writeHome({ out: options.out, force: options.force, profile: options.profile });
  console.log(`wrote ${result.files.length} files to ${result.out}${suffix}`);
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[fixtures-home] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = error instanceof FixtureHomeRefusal ? 2 : 1;
  }
}
