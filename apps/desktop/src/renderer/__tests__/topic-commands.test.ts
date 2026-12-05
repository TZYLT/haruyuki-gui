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

/** One invocation the fake bridge carried. */
interface Carried {
  readonly channel: string;
  readonly payload: Record<string, unknown>;
}

/**
 * The section over a fake bridge.
 *
 * The show request and the export request travel on the same channel, so the fake
 * answers by the payload's `operation`: that is exactly how the main process tells
 * the two apart, and it keeps the test honest about using one route.
 *
 * @param answers what the show and the export request answer
 * @param options the claim and the binding
 * @returns the section and what the bridge carried
 */
function sectionOf(
  answers: {
    readonly show?: unknown;
    readonly export?: unknown;
  } = {},
  options: { readonly claim?: string | null; readonly binding?: TopicCommandBinding | null } = {},
): {
  readonly section: ReturnType<typeof buildTopicCommandSection>;
  readonly carried: Carried[];
} {
  const carried: Carried[] = [];

  const invoke = vi.fn(async (channel: string, payload?: unknown) => {
    const record =
      typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};

    carried.push({ channel, payload: record });

    return record["operation"] === "export"
      ? (answers.export ?? EXPORT_REPLY)
      : (answers.show ?? { ok: true, reading: SHOW_READING });
  });

  const section = buildTopicCommandSection({
    bridge: { invoke },
    binding: options.binding === undefined ? BINDING : options.binding,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
  });

  return { section, carried };
}

describe("the advertised paths", () => {
  it("are the show word and the hub, and nothing else", () => {
    const { section } = sectionOf();

    expect(DESKTOP_TOPIC_COMMAND_CATALOG.actions.map((action) => action.path)).toEqual([
      TOPIC_COMMAND_PATHS.show,
      TOPIC_COMMAND_PATHS.hub,
    ]);
    expect(section?.supports?.(TOPIC_COMMAND_PATHS.show)).toBe(true);
    expect(section?.supports?.("topic list")).toBe(false);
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

  it("refuses the hub's ordinary prose with the usage line", async () => {
    const { section, carried } = sectionOf();

    const result = await section?.run?.(TOPIC_COMMAND_PATHS.hub, "Release notes");

    expect(result).toEqual({ kind: "refused", reason: expect.stringContaining("/topic show") });
    expect(carried).toHaveLength(0);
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
