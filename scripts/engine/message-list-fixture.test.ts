/**
 * The committed message.list fixture.
 *
 * Two halves, and the split is the point:
 *
 * - hermetic: the fixture is read as data and checked against the home
 *   generator's constants (ids, agent, conversation) and against the shape the
 *   conversation page consumes (message types, order, the fields that carry a
 *   code fence, reasoning, a tool call and a tool return). These run everywhere,
 *   without an engine.
 * - live: when the staged 0.6.0 bundle is present, `message-list-fixture.mjs
 *   --check` records the same request from a freshly generated home and compares
 *   the bytes, so the two halves cannot disagree about what the engine says. The
 *   bundle is gitignored, so this half is skipped on a checkout that never
 *   fetched it; the `--check` mode is the same gate a person with the bundle runs.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { AGENT_ID, CONVERSATION_ID, homeFiles } from "./fixtures-home.mjs";
import { FixtureRefusal, scrubPayload, serializeFixture } from "./message-list-fixture.mjs";
import messageList from "./scenarios/message-list.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIXTURE_PATH = path.join(
  REPO_ROOT,
  "fixtures",
  "content",
  "message-list",
  "message-list-fixture-home.json",
);
const SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "engine", "message-list-fixture.mjs");
const BUNDLE_PATH = path.join(REPO_ROOT, "_research", "engine-0.6.0", "package", "haruyuki.js");

/** One message of the wire response, only the fields this fixture is read for. */
type WireMessage = {
  readonly id?: string;
  readonly date?: string;
  readonly agent_id?: string;
  readonly conversation_id?: string;
  readonly message_type?: string;
  readonly role?: string;
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  readonly reasoning?: string;
  readonly tool_call?: {
    readonly tool_call_id?: string;
    readonly name?: string;
    readonly arguments?: string;
  };
  readonly tool_call_id?: string;
  readonly status?: string;
  readonly tool_return?: string;
};

type Fixture = {
  readonly note: string;
  readonly origin: {
    readonly engine: { readonly version: string; readonly commit: string } | null;
    readonly recipe: string;
  };
  readonly request: {
    readonly type: string;
    readonly request_id: string;
    readonly conversation_id: string;
    readonly query: { readonly agent_id: string; readonly limit: number };
  };
  readonly response: {
    readonly type: string;
    readonly request_id: string;
    readonly success: boolean;
    readonly messages: readonly WireMessage[];
    readonly next_before: string | null;
    readonly has_more: boolean;
  };
};

const fixtureText = readFileSync(FIXTURE_PATH, "utf8");
const fixture = JSON.parse(fixtureText) as Fixture;

/** Every object key in a JSON-like tree, for the envelope check. */
function keysOf(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, found);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      found.push(key);
      keysOf(item, found);
    }
  }
  return found;
}

/** The ids the generator persisted, oldest first, read from the generated files. */
function persistedMessageIds(): string[] {
  const transcript = homeFiles().find((file) => file.path.endsWith("messages.jsonl"));
  if (transcript === undefined) throw new Error("the generator has no transcript");

  return transcript.content
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { type?: string; message?: { id?: string } })
    .filter((row) => row.type === "message")
    .map((row) => row.message?.id ?? "")
    .filter((id) => id !== "");
}

describe("message list fixture", () => {
  it("records the request the scenario sends and its answer", () => {
    expect(fixture.request).toEqual(messageList.commands[0]);
    expect(fixture.response.type).toBe("conversation_messages_list_response");
    expect(fixture.response.request_id).toBe(fixture.request.request_id);
    expect(fixture.response.success).toBe(true);
    expect(fixture.note.length).toBeGreaterThan(0);
    expect(fixture.origin.engine).not.toBeNull();
  });

  it("lists the generator's conversation, newest first", () => {
    const persisted = persistedMessageIds();
    const messages = fixture.response.messages;

    expect(persisted).toHaveLength(5);
    // The assistant turn with reasoning plus a tool call is projected into three
    // wire messages, so the wire ids are not one per persisted id. The root
    // before the first colon is.
    expect(messages).toHaveLength(6);
    for (const message of messages) {
      const root = (message.id ?? "").split(":")[0];
      expect(persisted).toContain(root);
      expect(message.agent_id).toBe(AGENT_ID);
      expect(message.conversation_id).toBe(CONVERSATION_ID);
    }
    expect(messages.map((message) => message.id)).toEqual([
      "ui-msg-5",
      "ui-msg-4",
      "ui-msg-3:tool:call-fixture-0001:request",
      "ui-msg-3:reasoning:0",
      "ui-msg-2",
      "ui-msg-1",
    ]);
    expect(fixture.response.next_before).toBe("ui-msg-1");
    expect(fixture.response.has_more).toBe(false);

    const dates = messages.map((message) => message.date ?? "");
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("carries every kind the conversation page must render", () => {
    const messages = fixture.response.messages;
    const types = messages.map((message) => message.message_type);

    expect(types).toEqual([
      "user_message",
      "tool_return_message",
      "approval_request_message",
      "reasoning_message",
      "assistant_message",
      "user_message",
    ]);

    const assistant = messages.find((message) => message.message_type === "assistant_message");
    const assistantText = assistant?.content?.[0]?.text ?? "";
    expect(assistantText).toMatch(/```json\n/);
    expect(assistantText).toContain('"cwd": "."');

    const reasoning = messages.find((message) => message.message_type === "reasoning_message");
    expect(reasoning?.reasoning ?? "").toContain("the transcript");

    // The engine projects a persisted tool call into an approval request, not a
    // tool_call_message; the page reads the call from `tool_call`.
    const call = messages.find((message) => message.message_type === "approval_request_message");
    expect(call?.tool_call?.tool_call_id).toBe("call-fixture-0001");
    expect(call?.tool_call?.name).toBe("read_file");
    expect(JSON.parse(call?.tool_call?.arguments ?? "")).toEqual({ path: "notes/layout.md" });

    const toolReturn = messages.find((message) => message.message_type === "tool_return_message");
    expect(toolReturn?.tool_call_id).toBe("call-fixture-0001");
    expect(toolReturn?.status).toBe("success");
    expect(toolReturn?.tool_return ?? "").toContain("notes/layout.md");

    // The notice is not its own message type: it is a user message whose text is
    // the engine's <task-notification>, which the notice parser lifts out.
    const notice = messages.find(
      (message) => message.message_type === "user_message" && message.id === "ui-msg-5",
    );
    expect(notice?.content?.[0]?.text ?? "").toMatch(/^<task-notification>/);
  });

  it("is byte-for-byte the serialisation the recorder writes", () => {
    expect(serializeFixture(JSON.parse(fixtureText))).toBe(fixtureText);
  });

  it("keeps no wire envelope and no machine-specific value", () => {
    const keys = keysOf(fixture);
    expect(keys).not.toContain("at");
    expect(keys).not.toContain("recordedAt");
    expect(Object.keys(fixture).sort()).toEqual(["note", "origin", "request", "response"]);

    // The recorder's own rules, with no machine values to substitute: the payload
    // must already be free of a foreign absolute path, an email and a credential.
    expect(() =>
      scrubPayload(fixture, { homeDir: null, userNames: [], hostNames: [] }),
    ).not.toThrow();

    const text = JSON.stringify(fixture).replace(/\\/g, "/").toLowerCase();
    for (const machinePath of [REPO_ROOT, os.homedir(), os.tmpdir()]) {
      expect(text).not.toContain(machinePath.replace(/\\/g, "/").toLowerCase());
    }
  });
});

describe("scrub", () => {
  const home = path.join(os.tmpdir(), "haruyuki-scrub-check", "home");

  it("replaces the recording machine's home, user and host", () => {
    const result = scrubPayload(
      {
        nested: [`home ${home}`, `user alice on box`],
      },
      { homeDir: home, userNames: ["alice"], hostNames: ["box"] },
    );

    expect(result.value).toEqual({ nested: ["home <home>", "user user on synthetic-host"] });
    expect(result.counts).toMatchObject({ home: 1, user: 1, host: 1 });
  });

  it("accepts the synthetic path roots and refuses a foreign absolute path", () => {
    const synthetic = scrubPayload(
      { text: "wrote C:/work/notes/layout.md and /tmp/x/out.txt" },
      { homeDir: null, userNames: [], hostNames: [] },
    );
    expect(synthetic.value).toEqual({ text: "wrote C:/work/notes/layout.md and /tmp/x/out.txt" });

    expect(() =>
      scrubPayload(
        { text: "wrote /var/log/example.log" },
        { homeDir: null, userNames: [], hostNames: [] },
      ),
    ).toThrow(FixtureRefusal);
  });

  it("refuses an email address and a credential-shaped value", () => {
    const rules = { homeDir: null, userNames: [], hostNames: [] };

    expect(() => scrubPayload({ text: "mail alice@example.com" }, rules)).toThrow(FixtureRefusal);
    // Assembled at run time so this file does not carry a key-shaped literal
    // that the repository's credential scan would have to keep excusing.
    const key = ["sk", "x".repeat(24)].join("-");
    expect(() => scrubPayload({ text: `key ${key}` }, rules)).toThrow(FixtureRefusal);
    expect(() => scrubPayload({ text: "Authorization: Bearer abcdefgh" }, rules)).toThrow(
      FixtureRefusal,
    );
  });
});

describe.skipIf(!existsSync(BUNDLE_PATH))("message list fixture against the staged engine", () => {
  it("matches a fresh recording from a freshly generated home", () => {
    const run = spawnSync(process.execPath, [SCRIPT_PATH, "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 120_000,
    });

    expect(run.stderr).toBe("");
    expect(run.stdout).toContain("matches a fresh recording");
    expect(run.status).toBe(0);
  }, 120_000);
});
