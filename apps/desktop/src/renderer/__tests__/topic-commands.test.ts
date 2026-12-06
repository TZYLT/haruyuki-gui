/**
 * The topic command a desktop pane contributes to its command slot.
 *
 * These cases pin what this adapter can get wrong: the one path it advertises and
 * the words it refuses; the request it builds (the pane's claim, the selector it
 * was given and the tier the reader asked for); the receipt it draws, including
 * the truncation it must not hide; and the export it drives through the page's own
 * operation, with an explicit target, a cancel that writes nothing and a refusal
 * that keeps the reader's line.
 */

import { describe, expect, it, vi } from "vitest";

import {
  DESKTOP_TOPIC_COMMAND_CATALOG,
  TOPIC_COMMAND_PATHS,
  buildTopicCommandSection,
  isAbsoluteTopicTarget,
  readTopicShowArguments,
  topicShowViewOf,
  type TopicCommandBinding,
} from "../topic-commands.js";

/** The pane's confirmed binding. */
const BINDING: TopicCommandBinding = {
  agentId: "agent-ada",
  conversationId: "conv-1",
};

/** One rebuilt preview, as the data plane assembles it. */
const SHOW_READING = {
  target: {
    conversationId: "conv-1",
    markerId: "marker-3",
    markerNumber: 3,
    title: "Deploy notes",
    createdBy: "user",
    createdAt: "2026-12-01T09:00:00.000Z",
    anchorMessageId: "message-2",
    evicted: false,
    previousAnchorMessageId: null,
    previousCreatedBy: null,
  },
  header: "## Deploy notes",
  body: "1. user: start the build",
  text: "## Deploy notes\n\n1. user: start the build",
  completeText: "## Deploy notes\n\n1. user: start the build\n2. assistant: done",
  messageCount: 2,
  shownMessageCount: 1,
  omittedMessageCount: 1,
  chars: 33,
  bytes: 33,
  completeChars: 66,
  completeBytes: 66,
  budgetBytes: 8000,
  truncated: true,
  topicEndMessageId: "message-2",
  conversationEndMessageId: "message-2",
  newerMessageCount: 0,
  endsConversation: true,
  startsConversation: false,
  olderAnchorMissing: false,
} as const;

/** What the fake route answers for one export. */
const EXPORT_REPLY = {
  ok: true,
  receipt: {
    path: "C:\\tmp\\named\\topic-3-deploy.md",
    bytes: 66,
    overwritten: false,
  },
} as const;

/** What the fake route answers for one write. */
const MARK_REPLY = {
  ok: true,
  receipt: {
    markerId: "marker-3",
    anchorMessageId: "message-2",
    contextMessageCount: 9,
    turnsSincePrevious: 2,
    conversationId: "conv-1",
  },
} as const;

/** What the fake route answers for one list read; the write is read back through it. */
const LIST_READING = {
  ok: true,
  reading: {
    mode: "context",
    conversationId: "conv-1",
    contextMessageCount: 9,
    markers: [
      {
        number: 3,
        id: "marker-3",
        title: "Deploy notes",
        createdBy: "user",
        createdAt: "2026-12-01T09:00:00.000Z",
        anchorMessageId: "message-2",
        anchorIndex: 2,
        summary: "what changed",
      },
    ],
  },
} as const;

/** One invocation the fake bridge carried. */
interface Carried {
  readonly channel: string;
  readonly payload: Record<string, unknown>;
}

/**
 * The section over a fake bridge.
 *
 * Every route is told apart by the channel (and, on the show route, by the
 * payload's `operation`), which is exactly how the main process tells them apart,
 * so the test exercises the same dispatch the page does.
 *
 * @param answers what each route answers
 * @param options the claim and the binding
 * @returns the section and what the bridge carried
 */
function sectionOf(
  answers: {
    readonly show?: unknown;
    readonly export?: unknown;
    readonly list?: unknown;
    readonly mark?: unknown;
  } = {},
  options: {
    readonly claim?: string | null;
    readonly binding?: TopicCommandBinding | null;
    readonly onMarked?: () => void;
  } = {},
): {
  readonly section: ReturnType<typeof buildTopicCommandSection>;
  readonly carried: Carried[];
} {
  const carried: Carried[] = [];

  const invoke = vi.fn(async (channel: string, payload?: unknown) => {
    const record =
      typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};

    carried.push({ channel, payload: record });

    if (channel === "bridge:control.topic.mark") return answers.mark ?? MARK_REPLY;
    if (channel === "bridge:control.topic.list") return answers.list ?? LIST_READING;

    return record["operation"] === "export"
      ? (answers.export ?? EXPORT_REPLY)
      : (answers.show ?? { ok: true, reading: SHOW_READING });
  });

  const section = buildTopicCommandSection({
    bridge: { invoke },
    binding: options.binding === undefined ? BINDING : options.binding,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
    ...(options.onMarked === undefined ? {} : { onMarked: options.onMarked }),
  });

  return { section, carried };
}

describe("the advertised paths", () => {
  it("are the four words and the hub, and nothing else", () => {
    const { section } = sectionOf();

    expect(DESKTOP_TOPIC_COMMAND_CATALOG.actions.map((action) => action.path)).toEqual([
      TOPIC_COMMAND_PATHS.show,
      TOPIC_COMMAND_PATHS.mark,
      TOPIC_COMMAND_PATHS.list,
      TOPIC_COMMAND_PATHS.search,
      TOPIC_COMMAND_PATHS.hub,
    ]);
    expect(section?.supports?.(TOPIC_COMMAND_PATHS.show)).toBe(true);
    expect(section?.supports?.(TOPIC_COMMAND_PATHS.mark)).toBe(true);
    expect(section?.supports?.(TOPIC_COMMAND_PATHS.list)).toBe(true);
    expect(section?.supports?.(TOPIC_COMMAND_PATHS.search)).toBe(true);
    expect(section?.supports?.("topic export")).toBe(false);
  });

  it("is not offered without a bridge or a confirmed binding", () => {
    expect(sectionOf({}, { binding: null }).section).toBeUndefined();
    expect(
      buildTopicCommandSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
  });
});

describe("reading the arguments", () => {
  it("keeps a title in free text and reads the two declared flags", () => {
    expect(readTopicShowArguments("Release notes --full --out C:\\tmp\\a.md")).toEqual({
      ok: true,
      value: { selector: "Release notes", full: true, out: "C:\\tmp\\a.md" },
    });

    // A flag-shaped word that is not declared is the reader's title, not an error.
    expect(readTopicShowArguments("--release notes")).toEqual({
      ok: true,
      value: { selector: "--release notes", full: false, out: null },
    });
  });

  it("accepts a quoted path with spaces", () => {
    expect(readTopicShowArguments('#3 --out "C:\\my exports\\a b.md"')).toEqual({
      ok: true,
      value: { selector: "#3", full: false, out: "C:\\my exports\\a b.md" },
    });
  });

  it("refuses a missing selector, a missing path and a repeated flag", () => {
    expect(readTopicShowArguments("")).toMatchObject({ ok: false });
    expect(readTopicShowArguments("--full")).toMatchObject({ ok: false });
    expect(readTopicShowArguments("#3 --out")).toMatchObject({ ok: false });
    expect(readTopicShowArguments("#3 --out --full")).toMatchObject({ ok: false });
    expect(readTopicShowArguments('#3 --out "C:\\unclosed')).toMatchObject({ ok: false });
    expect(readTopicShowArguments("#3 --full --full")).toMatchObject({ ok: false });
  });

  it("refuses a relative path, because this window has no working directory", () => {
    const reading = readTopicShowArguments("#3 --out notes/topic.md");

    expect(reading).toMatchObject({ ok: false });
    if (reading.ok) return;
    expect(reading.reason).toContain("absolute");
  });

  it("knows the three absolute shapes and nothing else", () => {
    for (const target of ["C:\\tmp\\a.md", "c:/tmp/a.md", "\\\\server\\share\\a.md", "/tmp/a.md"]) {
      expect(isAbsoluteTopicTarget(target), target).toBe(true);
    }

    for (const target of ["notes/a.md", ".\\a.md", "~/a.md", ""]) {
      expect(isAbsoluteTopicTarget(target), target).toBe(false);
    }
  });
});

describe("the body receipt", () => {
  it("reads one marker through the page's own channel and prints its facts", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3");

    expect(carried[0]).toEqual({
      channel: "bridge:control.topic.show",
      payload: {
        conversationId: BINDING.conversationId,
        selector: "#3",
        claim: {
          token: "claim-1",
          agentId: BINDING.agentId,
          conversationId: BINDING.conversationId,
        },
      },
    });

    expect(result?.kind).toBe("completed");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("topic show #3 for agent-ada/conv-1");
    expect(output).toContain('#3 "Deploy notes" by user at 2026-12-01T09:00:00.000Z');
    expect(output).toContain("2 in the span, 1 shown, 1 omitted");
    expect(output).toContain("33 of 66; budget 8000 (ordinary tier)");
    expect(output).toContain("1. user: start the build");
  });

  it("states the truncation instead of hiding it", async () => {
    const { section } = sectionOf();
    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("the body above is truncated");
    expect(output).toContain("--full for the wide tier");
    expect(output).toContain("--out <path> to write the complete text");
  });

  it("asks for the wide tier and says which tier answered", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --full");

    expect(carried[0]?.payload["full"]).toBe(true);
    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("(wide tier)");
  });

  it("refuses without a claim and sends nothing", async () => {
    const { section, carried } = sectionOf({}, { claim: null });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3");

    expect(result).toEqual({ kind: "refused", reason: expect.stringContaining("claim") });
    expect(carried).toHaveLength(0);
  });

  it("keeps the data plane's own refusal sentence", async () => {
    const { section } = sectionOf({
      show: {
        ok: false,
        code: "invalid-request",
        detail: 'no topic matches "nothing here"',
        engineText: null,
      },
    });

    await expect(section?.run?.(TOPIC_COMMAND_PATHS.show, "nothing here")).resolves.toEqual({
      kind: "refused",
      reason: 'no topic matches "nothing here"',
    });
  });

  it("writes nothing when the topic cannot be addressed, and says why", async () => {
    const { section, carried } = sectionOf({
      show: {
        ok: false,
        code: "invalid-request",
        detail: '"Setup" matches more than one topic; address it by its number',
        engineText: null,
      },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "Setup --out C:\\tmp\\a.md");

    expect(result).toEqual({
      kind: "refused",
      reason: '"Setup" matches more than one topic; address it by its number',
    });
    // The read failed, so the export was never sent: a write needs a reading.
    expect(carried).toHaveLength(1);
    expect(carried[0]?.payload["operation"]).toBeUndefined();
  });

  it("answers an unreadable preview as unknown rather than as a refusal", async () => {
    const { section } = sectionOf({ show: { ok: true, reading: { target: {} } } });

    await expect(section?.run?.(TOPIC_COMMAND_PATHS.show, "#3")).resolves.toEqual({
      kind: "unknown",
    });
  });

  it("treats the hub's prose as the signed title form and records a marker", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.hub, '"Release notes" what changed');

    expect(carried[0]).toEqual({
      channel: "bridge:control.topic.mark",
      payload: {
        title: "Release notes",
        summary: "what changed",
        claim: {
          token: "claim-1",
          agentId: BINDING.agentId,
          conversationId: BINDING.conversationId,
        },
      },
    });

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("Topic marker recorded.");
    expect(output).toContain("marker #3 is in this conversation's list.");
  });

  it("answers a bare hub with the family's usage and sends nothing", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.hub, "");

    expect(result?.kind).toBe("completed");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("/topic <title> [summary]");
    expect(carried).toHaveLength(0);
  });
});

describe("the signed title form", () => {
  it("writes the whole unquoted line as the title and reads it back", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(carried.map((entry) => entry.channel)).toEqual([
      "bridge:control.topic.mark",
      "bridge:control.topic.list",
    ]);
    expect(carried[0]?.payload).toEqual({
      title: "Release notes",
      claim: {
        token: "claim-1",
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
      },
    });
    // The read-back reads this conversation's markers under the same claim.
    expect(carried[1]?.payload).toEqual({
      mode: "context",
      claim: {
        token: "claim-1",
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
      },
    });

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("title:    Release notes");
    expect(output).toContain("id:       marker-3");
    expect(output).toContain("marker #3 is in this conversation's list.");
  });

  it("says the write is not confirmed when the read-back does not show it", async () => {
    const { section } = sectionOf({
      list: {
        ok: true,
        reading: { mode: "context", conversationId: "conv-1", contextMessageCount: 9, markers: [] },
      },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("is NOT in the list this scope read");
  });

  it("says the write is not confirmed when the read-back could not be read", async () => {
    const { section } = sectionOf({
      list: { ok: true, reading: { mode: "context" } },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("could not be read");
    expect(output).toContain("not confirmed");
  });

  it("refuses an empty title without sending anything", async () => {
    const { section, carried } = sectionOf();

    for (const line of ["", '"" just a summary']) {
      await expect(section?.run?.(TOPIC_COMMAND_PATHS.mark, line)).resolves.toEqual({
        kind: "refused",
        reason: expect.stringContaining("a topic title is required"),
      });
    }

    expect(carried).toHaveLength(0);
  });

  it("keeps the host's own words when the write is refused", async () => {
    const { section } = sectionOf({
      mark: {
        ok: false,
        code: "refused",
        detail: "the engine said no",
        engineText: "Hidden conversations do not accept topic markers.",
      },
    });

    await expect(section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes")).resolves.toEqual({
      kind: "refused",
      reason: "Hidden conversations do not accept topic markers.",
    });
  });

  it("refuses without a claim and sends nothing", async () => {
    const { section, carried } = sectionOf({}, { claim: null });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(result?.kind).toBe("refused");
    expect(carried).toHaveLength(0);
  });
});

describe("the list and search words", () => {
  it("reads the default shape and prints the markers it was handed", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.list, "--context");

    expect(carried[0]?.payload["mode"]).toBe("context");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("topic list agent-ada/conv-1 (context)");
    expect(output).toContain("#3 Deploy notes by user at 2026-12-01T09:00:00.000Z");
  });

  it("refuses an unknown list word without asking the engine", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.list, "--bogus");

    expect(result?.kind).toBe("refused");
    expect(carried).toHaveLength(0);
  });

  it("keeps the host's own words when the list is refused", async () => {
    const { section } = sectionOf({
      list: {
        ok: false,
        code: "unavailable",
        detail: "the agent-wide topic fan-out is not wired in this build",
        engineText: null,
      },
    });

    await expect(section?.run?.(TOPIC_COMMAND_PATHS.list, "--all")).resolves.toEqual({
      kind: "refused",
      reason: "the agent-wide topic fan-out is not wired in this build",
    });
  });

  it("searches the agent-wide reading by title and summary", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.search, "deploy");

    expect(carried[0]?.payload["mode"]).toBe("all");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain('topics matching "deploy"');
    expect(output).toContain("1 match:");
    expect(output).toContain("Deploy notes");
  });

  it("prints no match instead of an empty success", async () => {
    const { section } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.search, "vector");

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain('no topic title or first line matches "vector"');
  });

  it("carries the agent-wide caveats rather than presenting a complete sweep", async () => {
    const { section } = sectionOf({
      list: {
        ok: true,
        reading: {
          mode: "all",
          agentId: "agent-ada",
          markers: [],
          degradation: {
            reasons: ["no-agent-wide-wire"],
            unreadableConversations: [],
            capped: false,
          },
        },
      },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.search, "");

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("note: the engine has no agent-wide topic index");
  });
});

describe("the export form", () => {
  it("uses the one route, the same operation, and the target the reader named", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(
      TOPIC_COMMAND_PATHS.show,
      "#3 --out C:\\tmp\\named\\topic-3-deploy.md",
    );

    expect(carried.map((entry) => entry.payload["operation"])).toEqual([undefined, "export"]);
    expect(carried[1]).toEqual({
      channel: "bridge:control.topic.show",
      payload: {
        operation: "export",
        conversationId: BINDING.conversationId,
        selector: "#3",
        target: "C:\\tmp\\named\\topic-3-deploy.md",
        claim: {
          token: "claim-1",
          agentId: BINDING.agentId,
          conversationId: BINDING.conversationId,
        },
      },
    });

    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("wrote 66 bytes to C:\\tmp\\named\\topic-3-deploy.md");
    expect(output).toContain("created a new file");
    // The body is still the receipt's first half.
    expect(output).toContain("1. user: start the build");
  });

  it("says the existing file was replaced, and reports the path the host measured", async () => {
    const { section } = sectionOf({
      export: {
        ok: true,
        receipt: { path: "C:\\tmp\\named\\x.md", bytes: 66, overwritten: true },
      },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --out C:\\tmp\\named\\x.md");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";

    expect(output).toContain("C:\\tmp\\named\\x.md");
    expect(output).toContain("replaced the file that was there");
  });

  it("treats a dismissed confirmation as a result that wrote nothing", async () => {
    const { section } = sectionOf({
      export: {
        ok: false,
        code: "cancelled",
        detail: "the reader declined the write.",
        engineText: null,
      },
    });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --out C:\\tmp\\a.md");

    expect(result?.kind).toBe("completed");
    const output = result?.kind === "completed" ? (result.output ?? "") : "";
    expect(output).toContain("nothing was written");
  });

  it("keeps the reader's line and the host's sentence when the write failed", async () => {
    const { section } = sectionOf({
      export: {
        ok: false,
        code: "write-failed",
        detail: "the file holds 12 bytes after a 66-byte write.",
        engineText: null,
      },
    });

    await expect(
      section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --out C:\\tmp\\a.md"),
    ).resolves.toEqual({
      kind: "refused",
      reason: "the file holds 12 bytes after a 66-byte write.",
    });
  });

  it("refuses a relative target without sending anything", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --out notes/a.md");

    expect(result).toEqual({ kind: "refused", reason: expect.stringContaining("absolute") });
    expect(carried).toHaveLength(0);
  });

  it("keeps the reader's line when the pane moved before the write", async () => {
    const { section } = sectionOf({
      export: {
        ok: false,
        code: "stale",
        detail: "the conversation changed while the topic preview was out",
        engineText: null,
      },
    });

    await expect(
      section?.run?.(TOPIC_COMMAND_PATHS.show, "#3 --out C:\\tmp\\a.md"),
    ).resolves.toEqual({
      kind: "refused",
      reason: "the conversation changed while the topic preview was out",
    });
  });
});

describe("reading one preview", () => {
  it("is null for an answer that is not a preview", () => {
    expect(topicShowViewOf(null)).toBeNull();
    expect(topicShowViewOf({ target: { markerNumber: 3 } })).toBeNull();
    expect(topicShowViewOf({ target: { markerNumber: 3 }, body: "", truncated: "no" })).toBeNull();
  });
});

describe("the index the page draws is asked again after a mark", () => {
  it("refreshes once the write and its read-back both succeeded", async () => {
    const onMarked = vi.fn();
    const { section } = sectionOf({}, { onMarked });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(result?.kind).toBe("completed");
    expect(onMarked).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when the write was refused", async () => {
    // A refusal wrote nothing, so a read would repaint the same index and cost a
    // request for no new information.
    const onMarked = vi.fn();
    const { section } = sectionOf(
      {
        mark: {
          ok: false,
          code: "refused",
          detail: "the engine said no",
          engineText: "Hidden conversations do not accept topic markers.",
        },
      },
      { onMarked },
    );

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(result?.kind).toBe("refused");
    expect(onMarked).not.toHaveBeenCalled();
  });

  it("does not refresh when the title names nothing", async () => {
    const onMarked = vi.fn();
    const { section } = sectionOf({}, { onMarked });

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "   ");

    expect(result?.kind).toBe("refused");
    expect(onMarked).not.toHaveBeenCalled();
  });

  it("still reports the mark when no index is watched", async () => {
    // A window without a topic store offers no refresh; the mark's own receipt is
    // still true, and this must not become a refusal for want of a sink.
    const { section } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.mark, "Release notes");

    expect(result?.kind).toBe("completed");
  });
});
