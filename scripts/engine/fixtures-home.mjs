#!/usr/bin/env node
/**
 * fixtures-home.mjs - generate the deterministic "clean engine home" fixture.
 *
 * Usage:
 *   node scripts/engine/fixtures-home.mjs --out <dir> [--force]
 *   node scripts/engine/fixtures-home.mjs --check --out <dir>
 *   node scripts/engine/fixtures-home.mjs --help
 *
 * The home is what `HARUYUKI_HOME` names: the engine reads its settings, its
 * local backend records and the transcripts below it. This script writes that
 * tree so the later work has one fixed input, instead of whatever an author's
 * machine happens to contain.
 *
 * ## The format is the engine's own, not an invention
 *
 * Every path and shape below is read off the 0.6.0 bundle's local backend, not
 * guessed:
 *
 *   settings.json                            `SettingsManager.getSettingsPath()` ->
 *                                            `appHomePath(["settings.json"])`
 *   lc-local-backend/agents/<b64url(id)>.json
 *                                            `APP_SUBDIRS.localBackend` +
 *                                            `LocalStore.persistAgent()`
 *   lc-local-backend/conversations/<b64url(key)>/
 *     conversation.json                      `persistConversationState()`
 *     manifest.json                          `createLocalTranscriptManifest()`
 *     messages.jsonl                         `rewriteConversationSessionTranscript()`
 *
 * `<b64url(key)>` is `encodePathSegment(conversationKey(id, agentId))`, and
 * `conversationKey()` is `default:<agent id>` for the default conversation. The
 * transcript is the version-3 `pi-session-entry-jsonl` format: one
 * `{type:"session"}` header row, then one `{type:"message"}` row per message
 * linked by `parentId`. `messages.jsonl` and the manifest must agree, otherwise
 * the engine demands a migration.
 *
 * The message bodies reproduce the fields `LocalStore` itself persists
 * (`appendUserLocalMessage`, `assistantLocalMessageForAppend`,
 * `appendToolResultMessage`), so the app's history parser sees the same shapes
 * a real conversation writes. Block kinds covered: a plain user turn, an
 * assistant turn carrying a fenced code block, a reasoning block, a tool call
 * with arguments plus its result, and a notice. The notice is authored the way
 * the engine authors one - as a user message carrying a `<task-notification>`,
 * which `packages/core/src/content/notice.ts` lifts into a `notice` block. A
 * bare `system_message` cannot be authored in a home: 0.6.0 only consumes that
 * type defensively and never writes one to a transcript.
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
 * ## Safety
 *
 * The only side effect is creating directories and writing the files below.
 * Nothing is deleted, and a non-empty target is refused unless `--force` is
 * given, so `--force` can never destroy a file the caller put there.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

/** The seeded agent. `agent-local-` is the only prefix the engine treats as local. */
export const AGENT_ID = "agent-local-00000000-0000-4000-8000-000000000001";

/** The engine's own id for an agent's primary conversation. */
export const CONVERSATION_ID = "default";

const DEVICE_ID = "00000000-0000-4000-8000-000000000002";
const AGENT_NAME = "Fixture Agent";
const AGENT_DESCRIPTION = "Deterministic agent seeded by the fixture home generator.";

/**
 * The one frozen instant. 2026-01-01 UTC is deliberately avoided: the engine
 * treats that whole day as a synthetic timestamp and repairs it from file
 * mtimes, which would make the tree drift on the second read.
 */
const STARTED_AT = "2026-03-02T09:00:00.000Z";
const STEP_MS = 60_000;

/** A fixed step after the start, so every date in the home is reproducible. */
function at(step) {
  return new Date(Date.parse(STARTED_AT) + step * STEP_MS).toISOString();
}

/** `LocalStore` stores the default conversation under this key. */
function conversationKey() {
  return `${CONVERSATION_ID}:${AGENT_ID}`;
}

/** `encodePathSegment`: the engine base64url-encodes ids before using them as names. */
function encodePathSegment(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

/** Recursively sort object keys, so a serialised file never depends on write order. */
function stableValue(value) {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = stableValue(value[key]);
    }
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
function agentRecord() {
  return {
    id: AGENT_ID,
    name: AGENT_NAME,
    description: AGENT_DESCRIPTION,
    system:
      "You are the fixture agent of a test home.\n\n" +
      "Answer in one short paragraph. Never mention real people, credentials or machine paths.",
    tags: ["fixture"],
    model: "local/default",
    model_settings: {},
  };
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

/** The metadata block every persisted local message carries. */
function messageMetadata(iso) {
  return {
    created_at: iso,
    updated_at: iso,
    agent_id: AGENT_ID,
    conversation_id: CONVERSATION_ID,
  };
}

/** One user turn, in the shape `appendUserLocalMessage` persists. */
function userMessage(id, iso, text) {
  return {
    id,
    role: "user",
    metadata: messageMetadata(iso),
    content: [{ type: "text", text }],
    timestamp: Date.parse(iso),
  };
}

/** One assistant turn, in the shape `assistantLocalMessageForAppend` persists. */
function assistantMessage(id, iso, content) {
  return {
    id,
    role: "assistant",
    metadata: messageMetadata(iso),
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
function toolResultMessage(id, iso, toolName, toolCallId, text) {
  return {
    id,
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: Date.parse(iso),
    metadata: messageMetadata(iso),
  };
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

/** The persisted conversation record, in `createLocalConversationRecord` order. */
function conversationRecord(messages) {
  return {
    id: CONVERSATION_ID,
    agent_id: AGENT_ID,
    archived: false,
    archived_at: null,
    created_at: STARTED_AT,
    updated_at: at(messages.length),
    last_message_at: at(messages.length),
    summary: null,
    in_context_message_ids: messages.map((message) => message.id),
  };
}

/** The transcript manifest; `validateLocalTranscriptManifest` accepts only this triple. */
function transcriptManifest() {
  return {
    schema_version: 2,
    message_format: "pi-session-entry-jsonl",
    provider_stack: "pi-ai",
    created_at: STARTED_AT,
  };
}

/** Eight-character entry ids, the width `nextSessionEntryId` produces. */
function entryId(index) {
  return `e${String(index + 1).padStart(7, "0")}`;
}

/** The version-3 session header plus one entry per message, chained by `parentId`. */
function transcriptRows(messages) {
  const rows = [
    {
      type: "session",
      version: 3,
      id: CONVERSATION_ID,
      timestamp: STARTED_AT,
      cwd: ".",
    },
  ];
  let parentId = null;
  for (const [index, message] of messages.entries()) {
    const id = entryId(index);
    rows.push({
      type: "message",
      id,
      parentId,
      timestamp: message.metadata.created_at,
      message,
    });
    parentId = id;
  }
  return rows;
}

/**
 * The whole home as a sorted list of `{ path, content }`.
 *
 * This is the single source of truth for both modes: `writeHome` writes it and
 * `checkHome` compares against it, so the two cannot disagree.
 */
export function homeFiles() {
  const messages = transcriptMessages();
  const conversationDir = path.posix.join(
    "lc-local-backend",
    "conversations",
    encodePathSegment(conversationKey()),
  );
  const files = [
    { path: "settings.json", content: stableJson(settingsRecord()) },
    {
      path: path.posix.join("lc-local-backend", "agents", `${encodePathSegment(AGENT_ID)}.json`),
      content: stableJson(agentRecord()),
    },
    {
      path: path.posix.join(conversationDir, "conversation.json"),
      content: stableJson(conversationRecord(messages)),
    },
    {
      path: path.posix.join(conversationDir, "manifest.json"),
      content: stableJson(transcriptManifest()),
    },
    {
      path: path.posix.join(conversationDir, "messages.jsonl"),
      content: jsonl(transcriptRows(messages)),
    },
  ];
  // Code-unit order, not locale order: the sort must not depend on the host.
  return files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
}

/** A refusal: bad usage, or a target the caller has not authorised overwriting. */
export class FixtureHomeRefusal extends Error {}

/** `null` when the directory does not exist, else its entry names. */
function readDirectoryNames(root) {
  if (!existsSync(root)) {
    return null;
  }
  if (!statSync(root).isDirectory()) {
    throw new FixtureHomeRefusal(`not a directory: ${root}`);
  }
  return readdirSync(root);
}

/** Absolute path of one generated file inside `root`. */
function absolutePath(root, relative) {
  return path.join(root, ...relative.split("/"));
}

/**
 * Write the home below `out`.
 *
 * A missing or empty target is used as is. A non-empty target is refused unless
 * `force` is set, and even then nothing is deleted: the generated files are
 * overwritten and anything else the caller put there is left alone.
 */
export function writeHome({ out, force = false }) {
  const root = path.resolve(out);
  const files = homeFiles();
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
  }
  return { out: root, files: files.map((file) => file.path) };
}

/**
 * Compare an existing home with what `writeHome` would write.
 *
 * Only the generated file set is compared. A home the engine has touched also
 * holds derived files (logs, caches, a memory repository); those are not drift,
 * so they are ignored on purpose. `changed` is byte inequality, not a semantic
 * diff, so a reformatted or re-serialised file still counts.
 */
export function checkHome({ out }) {
  const root = path.resolve(out);
  const files = homeFiles();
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
    if (actual !== file.content) {
      changed.push(file.path);
    }
  }
  return {
    out: root,
    files: files.map((file) => file.path),
    missing,
    changed,
    ok: missing.length === 0 && changed.length === 0,
  };
}

const USAGE = `Usage:
  node scripts/engine/fixtures-home.mjs --out <dir> [--force]
  node scripts/engine/fixtures-home.mjs --check --out <dir>

Modes:
  (default)       Write the fixture home below --out.
  --check         Compare an existing home with the generator; exit 1 on drift.
  --force         Allow writing into a non-empty directory (nothing is deleted).
  --help          Print this text and exit 0.
`;

/** Read the flag after `--out`, refusing a missing or flag-shaped value. */
function nextValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new FixtureHomeRefusal(`${flag} requires a value`);
  }
  return value;
}

/** Parse the CLI arguments; anything unrecognised is a refusal. */
function parseArgs(argv) {
  const options = { out: null, force: false, check: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--out") {
      options.out = nextValue(argv, index, "--out");
      index += 1;
    } else if (arg === "--force") {
      options.force = true;
    } else if (arg === "--check") {
      options.check = true;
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
  if (options.out === null) {
    throw new FixtureHomeRefusal("--out <dir> is required");
  }
  if (options.check) {
    const report = checkHome({ out: options.out });
    if (report.ok) {
      console.log(`ok: ${report.out} matches the generator (${report.files.length} files)`);
      return 0;
    }
    for (const file of report.missing) {
      console.error(`missing: ${file}`);
    }
    for (const file of report.changed) {
      console.error(`changed: ${file}`);
    }
    console.error(`drift: ${report.out} does not match the generator`);
    return 1;
  }
  const result = writeHome({ out: options.out, force: options.force });
  console.log(`wrote ${result.files.length} files to ${result.out}`);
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
