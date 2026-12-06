/**
 * Tests for the history page parser.
 *
 * These pin the contract the model facade and its callers rely on: a page of
 * already-finished messages becomes the same text/code/image/tool/notice shapes
 * the live path produces, tool calls pair only inside the page, a result that
 * lost its call becomes an orphan instead of disappearing, and parsing the same
 * page twice yields equal blocks.
 *
 * The entries are written in the engine's `message.list` shape (snake_case
 * `message_type`, `content` on the entry, `date`) to also cover the adapter
 * step that turns a history entry into the content model's `SourceMessage`.
 */

import type { Block } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { collectHistoryReminders, parseHistoryPage } from "./history.js";
import type { SourceMessage } from "./types.js";

type Entry = Record<string, unknown>;

/** The page as the caller passes it: either wrapped messages or raw entries. */
function page(...entries: readonly unknown[]): readonly SourceMessage[] {
  return entries as unknown as readonly SourceMessage[];
}

const REMINDER = "<system-reminder>\nagent-only context\n</system-reminder>";

function notification(summary: string, result: string): string {
  return [
    "<task-notification>",
    "<task-id>task_1</task-id>",
    `<summary>${summary}</summary>`,
    `<result>${result}</result>`,
    "</task-notification>",
  ].join("\n");
}

function userId(id: string, content: unknown, extra: Entry = {}): Entry {
  return { id, message_type: "user_message", role: "user", content, ...extra };
}

function assistantId(id: string, content: unknown, extra: Entry = {}): Entry {
  return { id, message_type: "assistant_message", role: "assistant", content, ...extra };
}

/** Narrow a block and prove its discriminator in one place. */
function typed<T extends Block["type"]>(
  block: Block | undefined,
  type: T,
): Extract<Block, { type: T }> {
  if (block === undefined) {
    throw new Error(`expected a ${type} block, got nothing`);
  }
  if (block.type !== type) {
    throw new Error(`expected a ${type} block, got ${block.type}`);
  }
  return block as Extract<Block, { type: T }>;
}

describe("user messages", () => {
  it("strips a reminder from string content and lifts a task notification", () => {
    const content = `hello\n${REMINDER}\n${notification("Agent &amp; done", "all good")}`;
    const blocks = parseHistoryPage(page(userId("u1", content)));

    expect(blocks.map((block) => block.type)).toEqual(["text", "notice"]);

    const text = typed(blocks[0], "text");
    expect(text.text).toBe("hello\n\n");
    expect(text.id).toBe("u1:text:0");
    expect(text.status).toBe("complete");
    expect(text.role).toBe("user");

    const notice = typed(blocks[1], "notice");
    expect(notice.id).toBe("u1:notice:0");
    expect(notice.category).toBe("task-notification");
    expect(notice.title).toBe("Agent & done");
    expect(notice.text).toBe("all good");
  });

  it("keeps an image between the paragraphs of array content", () => {
    const blocks = parseHistoryPage(
      page(
        userId("u2", [
          { type: "text", text: "first" },
          { type: "text", text: `${REMINDER}\n` },
          {
            type: "image",
            source: { type: "url", url: "https://example.test/cat.png" },
            alt: "cat",
          },
          { type: "text", text: "second" },
        ]),
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "image", "text"]);

    expect(typed(blocks[0], "text").text).toBe("first\n");
    expect(typed(blocks[0], "text").id).toBe("u2:text:0");

    const image = typed(blocks[1], "image");
    expect(image.id).toBe("u2:image:0");
    expect(image.source).toEqual({ kind: "url", url: "https://example.test/cat.png" });
    expect(image.alt).toBe("cat");

    expect(typed(blocks[2], "text").text).toBe("second");
    expect(typed(blocks[2], "text").id).toBe("u2:text:1");
  });

  it("joins adjacent text parts into one block with no separator", () => {
    const blocks = parseHistoryPage(
      page(
        userId("u10", [
          { type: "text", text: "First paragraph." },
          { type: "text", text: "Second paragraph." },
        ]),
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text"]);
    const text = typed(blocks[0], "text");
    expect(text.id).toBe("u10:text:0");
    expect(text.text).toBe("First paragraph.Second paragraph.");
  });

  it("flushes the joined text once on each side of a non-text part", () => {
    const blocks = parseHistoryPage(
      page(
        userId("u11", [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
          { type: "image", source: { type: "url", url: "https://example.test/x.png" } },
          { type: "text", text: "c" },
          { type: "text", text: "d" },
        ]),
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "image", "text"]);
    expect(typed(blocks[0], "text").text).toBe("ab");
    expect(typed(blocks[2], "text").text).toBe("cd");
  });

  it("produces no block for a message that is only a reminder", () => {
    const blocks = parseHistoryPage(page(userId("u3", REMINDER)));

    expect(blocks).toEqual([]);
  });
});

describe("assistant messages", () => {
  it("scans string content for fences instead of showing it as one text block", () => {
    const blocks = parseHistoryPage(
      page(assistantId("a1", "intro\n```ts\nconst a = 1;\n```\nafter")),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "code", "text"]);

    expect(typed(blocks[0], "text").text).toBe("intro\n");

    const code = typed(blocks[1], "code");
    expect(code.id).toBe("a1:code:0");
    expect(code.info).toBe("ts");
    expect(code.text).toBe("const a = 1;\n");
    expect(code.closed).toBe(true);
    expect(code.status).toBe("complete");

    expect(typed(blocks[2], "text").text).toBe("after");
  });

  it("walks array parts in order, skips reasoning and keeps an image in place", () => {
    const blocks = parseHistoryPage(
      page(
        assistantId(
          "a2",
          [
            { type: "text", text: "hello " },
            { type: "reasoning", reasoning: "hidden thinking" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
            { type: "text", text: "```js\nx\n```\n" },
          ],
          { run_id: "run-2" },
        ),
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "image", "code"]);

    expect(typed(blocks[0], "text").text).toBe("hello ");
    expect(typed(blocks[0], "text").status).toBe("complete");
    expect(typed(blocks[0], "text").runId).toBe("run-2");

    const image = typed(blocks[1], "image");
    expect(image.id).toBe("a2:image:0");
    expect(image.source).toEqual({ kind: "base64", mediaType: "image/png", data: "AAAA" });

    expect(typed(blocks[2], "code").info).toBe("js");
    expect(typed(blocks[2], "code").text).toBe("x\n");

    expect(JSON.stringify(blocks)).not.toContain("hidden thinking");
  });
});

const CALL = {
  id: "c1",
  message_type: "tool_call_message",
  role: "tool",
  tool_call: { tool_call_id: "call_1", name: "Bash", arguments: '{"command":"echo ok"}' },
  run_id: "run-1",
};

const RETURN = {
  id: "r1",
  message_type: "tool_return_message",
  role: "tool",
  tool_call_id: "call_1",
  status: "success",
  tool_return: "ok",
  run_id: "run-1",
};

describe("tool messages", () => {
  it("pairs a call with its return into one updated block", () => {
    const blocks = parseHistoryPage(page(CALL, RETURN));

    expect(blocks).toHaveLength(1);

    const tool = typed(blocks[0], "tool_call");
    expect(tool.id).toBe("tool:call_1");
    expect(tool.messageId).toBe("c1");
    expect(tool.runId).toBe("run-1");
    expect(tool.name).toBe("Bash");
    expect(tool.argumentsText).toBe('{"command":"echo ok"}');
    expect(tool.result).toBe("ok");
    expect(tool.status).toBe("success");
    expect(tool.orphan).toBe(false);
  });

  it("turns a result seen before its call into an orphan block", () => {
    const blocks = parseHistoryPage(page(RETURN, CALL));

    expect(blocks).toHaveLength(1);

    const tool = typed(blocks[0], "tool_call");
    expect(tool.orphan).toBe(true);
    expect(tool.messageId).toBe("r1");
    expect(tool.name).toBeNull();
    expect(tool.argumentsText).toBe("");
    expect(tool.result).toBe("ok");
    expect(tool.status).toBe("success");
  });

  it("does not pair a call and a return that land on different pages", () => {
    const first = parseHistoryPage(page(CALL));
    const second = parseHistoryPage(page(RETURN));

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);

    // A history page is finished by definition, so an unclosed call closes as
    // incomplete here instead of keeping an in-progress card.
    expect(typed(first[0], "tool_call").status).toBe("incomplete");
    expect(typed(first[0], "tool_call").orphan).toBe(false);
    expect(typed(first[0], "tool_call").result).toBeNull();

    expect(typed(second[0], "tool_call").status).toBe("success");
    expect(typed(second[0], "tool_call").orphan).toBe(true);
    expect(typed(second[0], "tool_call").id).toBe("tool:call_1");
  });

  it("keeps a tool block at its first position when its result arrives later", () => {
    const blocks = parseHistoryPage(
      page(userId("u4", "before"), CALL, assistantId("a4", "after"), RETURN),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "tool_call", "text"]);

    const tool = typed(blocks[1], "tool_call");
    expect(tool.id).toBe("tool:call_1");
    expect(tool.result).toBe("ok");
    expect(tool.status).toBe("success");
  });
});

describe("page end", () => {
  it("closes a page that only holds a call as incomplete", () => {
    const blocks = parseHistoryPage(page(CALL));

    expect(blocks).toHaveLength(1);
    expect(typed(blocks[0], "tool_call").status).toBe("incomplete");
  });

  it("leaves a call with a success return as success", () => {
    const blocks = parseHistoryPage(page(CALL, RETURN));

    expect(blocks).toHaveLength(1);
    expect(typed(blocks[0], "tool_call").status).toBe("success");
    expect(typed(blocks[0], "tool_call").result).toBe("ok");
  });

  it("closes a call whose return carries no status as incomplete", () => {
    const blocks = parseHistoryPage(
      page(CALL, {
        id: "r2",
        message_type: "tool_return_message",
        role: "tool",
        tool_call_id: "call_1",
        tool_return: "maybe",
        run_id: "run-1",
      }),
    );

    expect(blocks).toHaveLength(1);
    const tool = typed(blocks[0], "tool_call");
    expect(tool.result).toBe("maybe");
    expect(tool.status).toBe("incomplete");
  });
});

describe("reasoning messages", () => {
  it("aggregates fragments that share an id and hides hidden reasoning", () => {
    const blocks = parseHistoryPage(
      page(
        {
          id: "a5:reasoning:0",
          message_type: "reasoning_message",
          role: "assistant",
          reasoning: "world",
          seq_id: 2,
          run_id: "run-5",
        },
        {
          id: "h5",
          message_type: "hidden_reasoning_message",
          role: "assistant",
          reasoning: "agent-only secret",
        },
        userId("u5", "between"),
        {
          id: "a5:reasoning:0",
          message_type: "reasoning_message",
          role: "assistant",
          reasoning: "hello ",
          seq_id: 1,
        },
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["reasoning", "text"]);

    const reasoning = typed(blocks[0], "reasoning");
    expect(reasoning.id).toBe("a5:reasoning:0");
    expect(reasoning.messageId).toBe("a5");
    expect(reasoning.text).toBe("hello world");

    expect(typed(blocks[1], "text").text).toBe("between");
    expect(JSON.stringify(blocks)).not.toContain("agent-only secret");
  });
});

describe("degraded content", () => {
  it("downgrades system and event messages to unknown blocks", () => {
    const entries = [
      { id: "s1", message_type: "system_message", role: "system", content: "sys" },
      { id: "e1", message_type: "event_message", role: "system", event: "evt" },
    ];
    const blocks = parseHistoryPage(page(...entries));

    expect(blocks.map((block) => block.type)).toEqual(["unknown", "unknown"]);
    expect(blocks.map((block) => typed(block, "unknown").rawType)).toEqual([
      "system_message",
      "event_message",
    ]);
    expect(typed(blocks[0], "unknown").id).toBe("s1:unknown:0");
    expect(typed(blocks[0], "unknown").raw).toEqual(entries[0]);
  });

  it("reads a compaction summary as its own block instead of degrading it", () => {
    // A summary is what a reader has in place of the history a compaction folded
    // away, so it is content this layer understands rather than a payload it
    // preserves for a future version.
    const entry = {
      id: "su1",
      message_type: "summary_message",
      role: "system",
      summary: "What the folded history said",
    };
    const blocks = parseHistoryPage(page(entry));

    expect(blocks).toHaveLength(1);

    const summary = typed(blocks[0], "summary");
    expect(summary.id).toBe("su1:summary:0");
    expect(summary.summary).toBe("What the folded history said");
    // The row is kept whole, so a field this version does not mirror survives.
    expect(summary.raw).toEqual(entry);
  });

  it("leaves the measurements out when the engine recorded none", () => {
    const blocks = parseHistoryPage(
      page({ id: "su2", message_type: "summary_message", role: "system", summary: "s" }),
    );
    const summary = typed(blocks[0], "summary");

    // Absence is a fact: a zero would claim a measurement that was never taken.
    expect(summary.compactionStats).toBeUndefined();
  });

  it("mirrors the measurements the engine wrote, under this layer's names", () => {
    const blocks = parseHistoryPage(
      page({
        id: "su3",
        message_type: "summary_message",
        role: "system",
        summary: "s",
        compaction_stats: {
          context_tokens_before: 42000,
          messages_count_before: 12,
          messages_count_after: 3,
          trim: {
            source: "topic",
            topic_title: "Deploys",
            summarized_titles: ["Deploys"],
            rewind_turns: 0,
            retention_tokens: 500,
            retention_cap_tokens: null,
            folded_topic_ids: ["t-1"],
          },
        },
      }),
    );
    const summary = typed(blocks[0], "summary");

    expect(summary.compactionStats).toEqual({
      contextTokensBefore: 42000,
      messagesCountBefore: 12,
      messagesCountAfter: 3,
      trim: {
        source: "topic",
        topicTitle: "Deploys",
        summarizedTitles: ["Deploys"],
        rewindTurns: 0,
        retentionTokens: 500,
        retentionCapTokens: null,
        foldedTopicIds: ["t-1"],
      },
    });
  });

  it("drops a measurement of the wrong shape instead of coercing it", () => {
    const blocks = parseHistoryPage(
      page({
        id: "su4",
        message_type: "summary_message",
        role: "system",
        summary: "s",
        compaction_stats: { messages_count_before: "twelve" },
      }),
    );
    const summary = typed(blocks[0], "summary");

    // A string where a count belongs is not a count.
    expect(summary.compactionStats).toBeUndefined();
  });

  it("turns an error message into an error block", () => {
    const blocks = parseHistoryPage(
      page({
        id: "err1",
        message_type: "error_message",
        role: "system",
        message: "Provider is not configured",
        error_type: "llm_error",
        detail: "no provider",
        run_id: "run-err",
      }),
    );

    expect(blocks).toHaveLength(1);

    const error = typed(blocks[0], "error");
    expect(error.id).toBe("err1:error:0");
    expect(error.message).toBe("Provider is not configured");
    expect(error.errorType).toBe("llm_error");
    expect(error.detail).toBe("no provider");
    expect(error.runId).toBe("run-err");
  });

  it("does not throw on malformed content and keeps what it can classify", () => {
    const assistant = parseHistoryPage(
      page(assistantId("a6", [null, 42, { type: "text", text: 42 }, { type: "image" }, "tail"])),
    );

    expect(assistant.map((block) => block.type)).toEqual(["unknown", "text"]);
    expect(typed(assistant[0], "unknown").rawType).toBe("image");
    expect(typed(assistant[1], "text").text).toBe("tail");

    const user = parseHistoryPage(
      page(userId("u6", [null, { type: "text", text: 42 }, { type: "image" }])),
    );

    expect(user.map((block) => block.type)).toEqual(["unknown"]);
    expect(typed(user[0], "unknown").rawType).toBe("image");
  });

  it("treats an object content with a string type as one part", () => {
    const blocks = parseHistoryPage(
      page(
        assistantId("a-obj", { type: "text", text: "nested assistant" }),
        userId("u-obj", { type: "text", text: "nested user" }),
        assistantId("u-reason", { type: "reasoning", reasoning: "hidden" }),
      ),
    );

    expect(blocks.map((block) => block.type)).toEqual(["text", "text"]);
    expect(typed(blocks[0], "text").text).toBe("nested assistant");
    expect(typed(blocks[0], "text").status).toBe("complete");
    expect(typed(blocks[1], "text").text).toBe("nested user");
    expect(JSON.stringify(blocks)).not.toContain("hidden");
  });

  it("turns a content that is neither text nor parts into an unknown block", () => {
    const entries = [assistantId("a-num", 42), userId("u-obj2", { oops: true })];
    const blocks = parseHistoryPage(page(...entries));

    expect(blocks.map((block) => block.type)).toEqual(["unknown", "unknown"]);

    const number = typed(blocks[0], "unknown");
    expect(number.id).toBe("a-num:unknown:0");
    expect(number.rawType).toBe("assistant_message");
    expect(number.raw).toEqual(entries[0]);

    const object = typed(blocks[1], "unknown");
    expect(object.id).toBe("u-obj2:unknown:0");
    expect(object.rawType).toBe("user_message");
    expect(object.raw).toEqual(entries[1]);
  });

  it("keeps an empty content an empty message, not a placeholder", () => {
    expect(parseHistoryPage(page(assistantId("a-null", null)))).toEqual([]);
    expect(parseHistoryPage(page(userId("u-missing", undefined)))).toEqual([]);
  });

  it("reports untyped when a message declares no type", () => {
    const blocks = parseHistoryPage(page({ id: "no-type-2", content: "No declared type." }));

    expect(typed(blocks[0], "unknown").rawType).toBe("untyped");
  });

  it("skips an entry that is not an object and survives an unparseable date", () => {
    const blocks = parseHistoryPage(page(null, userId("u7", "still here", { date: "not-a-date" })));

    expect(blocks).toHaveLength(1);
    expect(typed(blocks[0], "text").text).toBe("still here");
  });
});

describe("normalisation", () => {
  it("reads the type, role, run and content out of a raw history entry", () => {
    const blocks = parseHistoryPage(
      page({ id: "u8", message_type: "user_message", content: "raw", run_id: "run-8" }),
    );

    expect(blocks).toHaveLength(1);

    const text = typed(blocks[0], "text");
    expect(text.text).toBe("raw");
    expect(text.role).toBe("user");
    expect(text.runId).toBe("run-8");
  });

  it("accepts an already wrapped message and prefers the payload's run id", () => {
    const message: SourceMessage = {
      id: "a7",
      messageType: "assistant_message",
      role: "assistant",
      body: { content: "wrapped", run_id: "body-run" },
      runId: "outer-run",
      at: 1_700_000_000_000,
    };

    const blocks = parseHistoryPage([message]);

    expect(blocks).toHaveLength(1);
    expect(typed(blocks[0], "text").text).toBe("wrapped");
    expect(typed(blocks[0], "text").runId).toBe("body-run");
  });
});

describe("idempotence", () => {
  it("returns the same block sequence when the same page is parsed twice", () => {
    const entries = page(
      userId("u9", `hi ${REMINDER}`),
      assistantId("a9", "text\n```py\nprint(1)\n```\n"),
      {
        id: "c9",
        message_type: "tool_call_message",
        role: "tool",
        tool_call: { tool_call_id: "call_9", name: "Read", arguments: "{}" },
      },
      {
        id: "r9",
        message_type: "tool_return_message",
        role: "tool",
        tool_call_id: "call_9",
        status: "error",
        tool_return: "boom",
      },
    );

    const first = parseHistoryPage(entries);
    const second = parseHistoryPage(entries);

    expect(first.length).toBeGreaterThan(3);
    expect(second).toEqual(first);
  });
});

describe("the reminder read", () => {
  const SECOND = "<system-reminder>\nsecond reminder\n</system-reminder>";

  it("keeps the default block output stripped of everything agent-only", () => {
    const blocks = parseHistoryPage(page(userId("r1", `hello\n${REMINDER}`)));

    expect(blocks.map((block) => block.type)).toEqual(["text"]);

    const rendered = typed(blocks[0], "text").text;

    expect(rendered.startsWith("hello")).toBe(true);
    expect(rendered).not.toContain("<system-reminder");
    expect(rendered).not.toContain("agent-only context");
  });

  it("returns the reminders in page order, anchored to the message that carried them", () => {
    const entries = page(
      userId("r2", [
        { type: "text", text: REMINDER },
        { type: "text", text: SECOND },
      ]),
      userId("r3", "no reminder here"),
      userId("r4", REMINDER),
    );

    expect(collectHistoryReminders(entries)).toEqual([
      { messageId: "r2", position: 0, text: "agent-only context" },
      { messageId: "r2", position: 0, text: "second reminder" },
      { messageId: "r4", position: 2, text: "agent-only context" },
    ]);
  });

  it("gives a message with no reminder nothing, and an empty page nothing", () => {
    expect(
      collectHistoryReminders(page(userId("r5", "plain"), assistantId("a5", "answer"))),
    ).toEqual([]);
    expect(collectHistoryReminders(page())).toEqual([]);
  });

  it("leaves malformed markers as ordinary text and collects none of them", () => {
    const unclosed = "<system-reminder>missing closer";
    const attributed = '<system-reminder priority="high">context</system-reminder>';
    const twoInOne = `${REMINDER}\n${SECOND}`;

    const entries = page(
      userId("r6", [{ type: "text", text: unclosed }]),
      userId("r7", [{ type: "text", text: attributed }]),
      userId("r8", [{ type: "text", text: twoInOne }]),
    );

    expect(collectHistoryReminders(entries)).toEqual([]);

    // The display path leaves both of them alone too: neither is a well-formed
    // element, so neither is a reminder this layer may remove.
    expect(typed(parseHistoryPage(entries)[0], "text").text).toBe(unclosed);
    expect(typed(parseHistoryPage(entries)[1], "text").text).toBe(attributed);
  });
});
