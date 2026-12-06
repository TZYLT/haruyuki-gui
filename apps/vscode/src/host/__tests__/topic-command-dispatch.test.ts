/**
 * The panel's topic commands: what `/topic show` reads, what it prints, and what
 * its `--out` form writes.
 *
 * The data plane is the real one, driven by a fake engine over the same two
 * capabilities the topic page's preview reads, so the receipt's numbers, the
 * truncation flag and the complete text are the shared action's own. The export is
 * driven through the committed flow with a port built here, so the two permissions,
 * the target re-check and the pre-write guard are real code and not a mock of it.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import {
  TOPIC_COMMAND_PATHS,
  createTopicCommandDispatch,
  readTopicShowArguments,
  topicCommandCarries,
  topicExportCancelledReceipt,
  topicShowReceipt,
} from "../topic-command-dispatch.js";
import {
  createExplicitTargetSaveFile,
  resolveTopicExportTarget,
  type TopicCommandConfirmRequest,
  type TopicExplicitSaveFile,
} from "../topic-command-export.js";

/** The pair every case runs as. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** The activation the scope was stamped under. */
const ORIGIN = { homeId: "home-1", connectionGeneration: "1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One marker row in the engine's spelling. */
function marker(
  id: string,
  title: string,
  createdBy: string,
  createdAt: string,
  anchor: string | null,
): Record<string, unknown> {
  return {
    id,
    title,
    created_by: createdBy,
    created_at: createdAt,
    anchor_message_id: anchor,
    anchor_index: anchor === null ? null : 1,
  };
}

/** One block row in the engine's spelling. */
function block(index: number, title: string | null, markerId: string | null): unknown {
  return {
    index,
    title,
    marker_id: markerId,
    created_by: markerId === null ? null : "user",
    anchor_message_id: null,
    tagged_at: null,
    absorbed_titles: [],
    boundary_message_id: `boundary-${String(index)}`,
    start_index: index,
    end_index: index + 1,
    rewind_turns: 0,
    start_marker_anchor_message_id: null,
    message_count: 2,
    tokens: 9,
    starts_at: "2026-01-01T00:00:00.000Z",
    sparse: false,
    compaction: false,
    summary: null,
  };
}

/** One readable topic list answer for the conversation. */
function listAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [
      marker("marker-1", "Intro", "user", "2026-01-01T00:00:00.000Z", "message-1"),
      marker("marker-2", "Build the page", "agent", "2026-01-02T00:00:00.000Z", "message-4"),
    ],
    blocks: [block(1, "Intro", "marker-1"), block(2, "Build the page", "marker-2")],
  };
}

/** One transcript page: four messages, newest first. */
const TRANSCRIPT = {
  messages: [
    {
      id: "message-4",
      message_type: "assistant_message",
      content: [{ type: "text", text: "four" }],
    },
    { id: "message-3", message_type: "user_message", content: [{ type: "text", text: "three" }] },
    {
      id: "message-2",
      message_type: "assistant_message",
      content: [{ type: "text", text: "two" }],
    },
    { id: "message-1", message_type: "user_message", content: [{ type: "text", text: "one" }] },
  ],
  has_more: false,
  next_before: null,
};

/** One topic index page answering a title lookup. */
function indexAnswer(title: string): unknown {
  return {
    success: true,
    agent_id: PAIR.agentId,
    entries: [
      {
        conversation_id: PAIR.conversationId,
        topic_id: "marker-2",
        title,
        created_by: "agent",
        created_at: "2026-01-02T00:00:00.000Z",
        anchor_message_id: "message-4",
        evicted: false,
      },
    ],
    has_more: false,
    next_cursor: null,
  };
}

/** One successful write answer, in the engine's spelling. */
function markAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    marker_id: "marker-9",
    anchor_message_id: "message-4",
    context_message_count: 10,
    turns_since_previous: 1,
  };
}

/** A list answer whose rows carry the marker the write answered with. */
function listWithWritten(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [marker("marker-9", "Release notes", "user", "2026-01-03T00:00:00.000Z", "message-4")],
    blocks: [],
  };
}

/** One conversation listing page, so the agent-wide fan-out can enumerate. */
function conversationListAnswer(): unknown {
  return {
    conversations: [{ id: PAIR.conversationId, agent_id: PAIR.agentId, title: "One" }],
  };
}

/** What one harness records. */
interface Harness {
  readonly run: (args: string) => Promise<CommandReply>;
  readonly runHub: (args: string) => Promise<CommandReply>;
  readonly runAt: (path: string, args: string) => Promise<CommandReply>;
  readonly calls: CommandCall[];
  readonly confirmations: TopicCommandConfirmRequest[];
  readonly replacements: TopicCommandConfirmRequest[];
  readonly writes: { path: string; text: string }[];
  readonly live: { home: string; generation: number; phase: string };
}

/** Options one harness accepts. */
interface HarnessOptions {
  readonly confirm?: (request: TopicCommandConfirmRequest) => boolean;
  readonly replace?: (request: TopicCommandConfirmRequest) => boolean;
  readonly exists?: (target: string) => boolean | Promise<boolean>;
  readonly workingDirectory?: string | null;
  readonly withWriter?: boolean;
  readonly reply?: (call: CommandCall) => CommandReply;
  readonly onConfirm?: () => void;
  readonly write?: (target: string, text: string) => number | Promise<number>;
}

/**
 * Build the dispatcher over a fake engine and a recording export port.
 *
 * @param options the per-case behaviour
 * @returns the harness a case drives
 */
function harnessOf(options: HarnessOptions = {}): Harness {
  const calls: CommandCall[] = [];
  const confirmations: TopicCommandConfirmRequest[] = [];
  const replacements: TopicCommandConfirmRequest[] = [];
  const writes: { path: string; text: string }[] = [];
  const live = { home: ORIGIN.homeId, generation: 1, phase: "connected" };

  const source: AgentCommandSource = {
    connection: () => live,
    invoke: async (_home: string, call: CommandCall): Promise<CommandReply> => {
      calls.push(call);

      if (options.reply !== undefined) return options.reply(call);

      if (call.capability === "message.list") return answered(TRANSCRIPT);
      if (call.capability === "topic.mark") return answered(markAnswer());
      if (call.capability === "conversation.list") return answered(conversationListAnswer());

      return answered(listAnswer());
    },
  };

  const saveFileFor = (target: string, guard: () => string | null): TopicExplicitSaveFile =>
    createExplicitTargetSaveFile({
      target,
      guard,
      confirm: async (request) => {
        confirmations.push(request);

        // A case moves the connection while the reader is answering the modal.
        options.onConfirm?.();

        return options.confirm === undefined ? true : options.confirm(request);
      },
      confirmReplace: async (request) => {
        replacements.push(request);

        return options.replace === undefined ? true : options.replace(request);
      },
      exists: async (target) => (options.exists === undefined ? false : options.exists(target)),
      write: async (path, text) => {
        writes.push({ path, text });

        return options.write === undefined
          ? Buffer.byteLength(text, "utf8")
          : options.write(path, text);
      },
    });

  const scope: PanelCommandScope = { ...PAIR, origin: ORIGIN };

  const dispatch = createTopicCommandDispatch({
    source,
    workingDirectory: () =>
      options.workingDirectory === undefined ? "C:\\repo" : options.workingDirectory,
    ...(options.withWriter === false ? {} : { saveFileFor }),
  });

  return {
    run: (args) => dispatch.run(scope, TOPIC_COMMAND_PATHS.show, args),
    runHub: (args) => dispatch.run(scope, TOPIC_COMMAND_PATHS.hub, args),
    runAt: (path, args) => dispatch.run(scope, path, args),
    calls,
    confirmations,
    replacements,
    writes,
    live,
  };
}

/** @param reply the reply to narrow @returns its answer text */
function outputOf(reply: CommandReply): string {
  if (!reply.ok) throw new Error(`expected a receipt, got ${reply.code}`);
  if (reply.completion !== "answered") throw new Error("expected an answer");

  return String((reply.data as { output?: unknown }).output ?? "");
}

describe("the advertised paths", () => {
  it("carries the four words and the hub, and nothing else", () => {
    for (const path of Object.values(TOPIC_COMMAND_PATHS)) {
      expect(topicCommandCarries(path), path).toBe(true);
    }

    expect(topicCommandCarries("topic export")).toBe(false);
  });

  it("treats the hub's prose as the signed title form and writes a marker", async () => {
    const test = harnessOf({
      reply: (call) =>
        call.capability === "topic.list" ? answered(listWithWritten()) : answered(markAnswer()),
    });

    const reply = await test.runHub('"Release notes" what changed');

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    expect(test.calls[0]).toEqual({
      capability: "topic.mark",
      body: {
        conversation_id: PAIR.conversationId,
        agent_id: PAIR.agentId,
        title: "Release notes",
        summary: "what changed",
      },
    });

    const output = outputOf(reply);
    expect(output).toContain("Topic marker recorded.");
    expect(output).toContain("marker #1 is in this conversation's list.");
  });

  it("answers a bare hub with the family's usage and sends nothing", async () => {
    const test = harnessOf();

    const reply = await test.runHub("");

    expect(outputOf(reply)).toContain("/topic <title> [summary]");
    expect(test.calls).toHaveLength(0);
  });
});

describe("the signed title form", () => {
  it("writes the whole unquoted line as the title and reads it back", async () => {
    const test = harnessOf({
      reply: (call) =>
        call.capability === "topic.list" ? answered(listWithWritten()) : answered(markAnswer()),
    });

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(test.calls.map((call) => call.capability)).toEqual(["topic.mark", "topic.list"]);
    expect(test.calls[0]?.body).toEqual({
      conversation_id: PAIR.conversationId,
      agent_id: PAIR.agentId,
      title: "Release notes",
    });
    expect(test.calls[1]?.body).toMatchObject({
      conversation_id: PAIR.conversationId,
      agent_id: PAIR.agentId,
    });

    const output = outputOf(reply);
    expect(output).toContain("title:    Release notes");
    expect(output).toContain("id:       marker-9");
    // The read-back is this conversation's marker list, and the row the write
    // named is in it.
    expect(output).toContain("marker #1 is in this conversation's list.");
  });

  it("says the write is not confirmed when the read-back does not show it", async () => {
    const test = harnessOf();

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(outputOf(reply)).toContain("is NOT in the list this scope read");
  });

  it("refuses an empty title without sending anything", async () => {
    const test = harnessOf();

    for (const line of ["", '"" a summary']) {
      const reply = await test.runAt(TOPIC_COMMAND_PATHS.mark, line);

      expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
      expect(String((reply as { detail: string }).detail)).toContain("a topic title is required");
    }

    expect(test.calls).toHaveLength(0);
  });

  it("keeps the engine's own words when the write is refused", async () => {
    const test = harnessOf({
      reply: (call) =>
        call.capability === "topic.mark"
          ? {
              ok: false,
              code: "REJECTED",
              detail: "refused",
              engineText: "This conversation is read-only.",
            }
          : answered(listAnswer()),
    });

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(reply).toMatchObject({
      ok: false,
      code: "REJECTED",
      detail: "This conversation is read-only.",
    });
  });

  it("refuses a page stamped under a dead activation without sending anything", async () => {
    const test = harnessOf();

    test.live.generation = 2;

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.calls).toHaveLength(0);
  });
});

describe("the list and search words", () => {
  it("reads this conversation's markers and prints them", async () => {
    const test = harnessOf();

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.list, "--context");

    expect(test.calls.map((call) => call.capability)).toEqual(["topic.list"]);
    const output = outputOf(reply);
    expect(output).toContain("topic list agent-a/conv-1 (context)");
    expect(output).toContain("#2 Build the page by agent at 2026-01-02T00:00:00.000Z");
  });

  it("refuses an unknown list word without asking the engine", async () => {
    const test = harnessOf();

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.list, "--bogus");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.calls).toHaveLength(0);
  });

  it("fans a search out over the agent's conversations and keeps the caveats", async () => {
    const test = harnessOf();

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.search, "build");

    expect(test.calls.map((call) => call.capability)).toEqual(["conversation.list", "topic.list"]);

    const output = outputOf(reply);
    expect(output).toContain('topics matching "build"');
    expect(output).toContain("1 match:");
    expect(output).toContain("Build the page");
    // The agent-wide reading is a fan-out; the receipt says so instead of
    // presenting it as one engine snapshot.
    expect(output).toContain("note:");
  });

  it("prints no match instead of an empty success", async () => {
    const test = harnessOf();

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.search, "vector");

    expect(outputOf(reply)).toContain('no topic title or first line matches "vector"');
  });

  it("keeps the host's own words when the read is refused", async () => {
    const test = harnessOf({
      reply: (call) =>
        call.capability === "conversation.list"
          ? { ok: false, code: "REJECTED", detail: "the listing is unavailable" }
          : answered(listAnswer()),
    });

    const reply = await test.runAt(TOPIC_COMMAND_PATHS.search, "build");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });
});

describe("the body receipt", () => {
  it("reads the marker through the data plane and prints its facts", async () => {
    const test = harnessOf();

    const reply = await test.run("#1");

    expect(test.calls.map((call) => call.capability)).toEqual(["topic.list", "message.list"]);

    const output = outputOf(reply);

    expect(output).toContain("topic show #1 for agent-a/conv-1");
    expect(output).toContain('#1 "Intro" by user at 2026-01-01T00:00:00.000Z');
    expect(output).toContain("1. user:");
    expect(output).toContain("one");
    expect(output).toContain("(ordinary tier)");
  });

  it("says which tier answered and claims no cut the reading did not make", async () => {
    const test = harnessOf();

    const output = outputOf(await test.run("#2 --full"));

    expect(output).toContain("(wide tier)");
    expect(output).not.toContain("the body above is truncated");
  });

  it("keeps the data plane's refusal and asks nothing else", async () => {
    const test = harnessOf({
      reply: (call) =>
        call.capability === "topic.list"
          ? answered(listAnswer())
          : { ok: false, code: "REJECTED", detail: "the engine refused" },
    });

    const reply = await test.run("#9");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });

  it("writes nothing when the title is ambiguous, and names the way out", async () => {
    const test = harnessOf({
      reply: (call) => {
        if (call.capability === "message.list") return answered(TRANSCRIPT);

        if (call.capability === "topic.index") {
          return answered({
            success: true,
            agent_id: PAIR.agentId,
            entries: [
              {
                conversation_id: PAIR.conversationId,
                topic_id: "marker-1",
                title: "Setup",
                created_by: "user",
                created_at: "2026-01-01T00:00:00.000Z",
                anchor_message_id: "message-1",
                evicted: false,
              },
              {
                conversation_id: PAIR.conversationId,
                topic_id: "marker-2",
                title: "Setup notes",
                created_by: "agent",
                created_at: "2026-01-02T00:00:00.000Z",
                anchor_message_id: "message-4",
                evicted: false,
              },
            ],
            has_more: false,
            next_cursor: null,
          });
        }

        return answered({
          success: true,
          conversation_id: PAIR.conversationId,
          context_message_count: 10,
          markers: [
            marker("marker-1", "Setup", "user", "2026-01-01T00:00:00.000Z", "message-1"),
            marker("marker-2", "Setup notes", "agent", "2026-01-02T00:00:00.000Z", "message-4"),
          ],
          blocks: [block(1, "Setup", "marker-1"), block(2, "Setup notes", "marker-2")],
        });
      },
    });

    const reply = await test.run("Setup --out D:\\exports\\a.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.confirmations).toHaveLength(0);
    expect(test.writes).toHaveLength(0);
  });

  it("refuses a missing selector and a missing path before asking anything", async () => {
    const test = harnessOf();

    for (const args of ["", "--full", "#3 --out"]) {
      expect(await test.run(args), args).toMatchObject({ ok: false, code: "REJECTED" });
    }

    expect(test.calls).toHaveLength(0);
  });
});

describe("the export form", () => {
  it("resolves a relative target against the conversation directory", async () => {
    const test = harnessOf();

    const reply = await test.run("#1 --out notes/topic.md");

    expect(test.confirmations[0]).toMatchObject({
      path: "C:\\repo\\notes\\topic.md",
      overwritten: false,
    });
    expect(test.writes).toHaveLength(1);
    expect(test.writes[0]?.path).toBe("C:\\repo\\notes\\topic.md");

    const output = outputOf(reply);

    expect(output).toContain("wrote");
    expect(output).toContain("C:\\repo\\notes\\topic.md");
    expect(output).toContain("created a new file");
  });

  it("keeps an absolute target and reports the path the flow measured", async () => {
    const test = harnessOf();

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(test.writes[0]?.path).toBe("D:\\exports\\a.md");
    expect(outputOf(reply)).toContain("D:\\exports\\a.md");
  });

  it("asks a second permission before replacing an existing file", async () => {
    const test = harnessOf({ exists: () => true });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(test.confirmations).toHaveLength(1);
    expect(test.replacements).toHaveLength(1);
    expect(test.writes).toHaveLength(1);
    expect(outputOf(reply)).toContain("replaced the file that was there");
  });

  it("writes nothing when the replacement permission is refused", async () => {
    const test = harnessOf({ exists: () => true, replace: () => false });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(test.writes).toHaveLength(0);
    expect(outputOf(reply)).toContain("nothing was written");
  });

  it("writes nothing when the write permission is refused, and says so as a result", async () => {
    const test = harnessOf({ confirm: () => false });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(reply.ok).toBe(true);
    expect(test.writes).toHaveLength(0);
    expect(test.replacements).toHaveLength(0);
    expect(outputOf(reply)).toContain("nothing was written");
  });

  it("refuses a relative target when the window has no working directory", async () => {
    const test = harnessOf({ workingDirectory: null });

    const reply = await test.run("#1 --out notes/topic.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.confirmations).toHaveLength(0);
    expect(test.writes).toHaveLength(0);
  });

  it("refuses when the connection moved while the reader was confirming", async () => {
    const test = harnessOf({
      onConfirm: () => {
        test.live.generation = 2;
      },
    });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.writes).toHaveLength(0);
  });

  it("refuses when a file appears at the target before the write", async () => {
    let reads = 0;
    const test = harnessOf({
      exists: () => {
        reads += 1;

        return reads > 1;
      },
    });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(test.writes).toHaveLength(0);
  });

  it("keeps the reader's line and the flow's sentence when the size did not hold", async () => {
    const test = harnessOf({ write: () => 3 });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(String((reply as { detail: string }).detail)).toContain("does not match");
  });

  it("refuses when this build has no writer", async () => {
    const test = harnessOf({ withWriter: false });

    const reply = await test.run("#1 --out D:\\exports\\a.md");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
  });
});

describe("the argument reader", () => {
  it("reads the two flags and keeps a title in free text", () => {
    expect(readTopicShowArguments("Release notes --full --out C:\\tmp\\a.md")).toEqual({
      ok: true,
      value: { selector: "Release notes", full: true, out: "C:\\tmp\\a.md" },
    });
    expect(readTopicShowArguments("--release notes")).toEqual({
      ok: true,
      value: { selector: "--release notes", full: false, out: null },
    });
  });

  it("accepts a quoted path and refuses an unclosed one", () => {
    expect(readTopicShowArguments('#3 --out "C:\\my exports\\a b.md"')).toMatchObject({
      ok: true,
      value: { out: "C:\\my exports\\a b.md" },
    });
    expect(readTopicShowArguments('#3 --out "C:\\unclosed')).toMatchObject({ ok: false });
  });
});

describe("the receipt builders", () => {
  it("states the tier, the counts and the budget from the reading", () => {
    const reading = {
      target: {
        conversationId: PAIR.conversationId,
        markerId: "marker-1",
        markerNumber: 1,
        title: "Intro",
        createdBy: "user",
        createdAt: "2026-01-01T00:00:00.000Z",
        anchorMessageId: "message-2",
        evicted: false,
        previousAnchorMessageId: null,
        previousCreatedBy: null,
      },
      header: "## Intro",
      body: "body",
      text: "## Intro\n\nbody",
      completeText: "## Intro\n\nbody\nmore",
      messageCount: 2,
      shownMessageCount: 1,
      omittedMessageCount: 1,
      chars: 4,
      bytes: 4,
      completeChars: 9,
      completeBytes: 9,
      budgetBytes: 8000,
      truncated: true,
      topicEndMessageId: "message-2",
      conversationEndMessageId: "message-2",
      newerMessageCount: 0,
      endsConversation: true,
      startsConversation: false,
      olderAnchorMissing: false,
    } as const;

    const output = topicShowReceipt(reading, "#1", "agent-a/conv-1", false);

    expect(output).toContain("4 of 9; budget 8000 (ordinary tier)");
    expect(output).toContain("the body above is truncated");
    expect(output).toContain("this topic ends the conversation as it stands");
  });

  it("says a dismissal wrote nothing", () => {
    expect(topicExportCancelledReceipt("#1", "agent-a/conv-1")).toContain("nothing was written");
  });

  it("resolves a target and knows when it cannot", () => {
    expect(resolveTopicExportTarget("a.md", "C:\\repo")).toEqual({
      ok: true,
      target: "C:\\repo\\a.md",
    });
    expect(resolveTopicExportTarget("D:\\a.md", null)).toEqual({ ok: true, target: "D:\\a.md" });
    expect(resolveTopicExportTarget("a.md", null)).toMatchObject({ ok: false });
    expect(resolveTopicExportTarget("   ", "C:\\repo")).toMatchObject({ ok: false });
  });
});
