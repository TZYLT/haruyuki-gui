/**
 * Tests for reminder stripping and task-notification extraction.
 *
 * These pin the user-content contract: agent-only reminders never surface, a
 * task notification becomes a notice instead of user prose, body text keeps its
 * position and the author's own whitespace around a notification, an agent-only
 * result hides the whole notice without splitting its surroundings, and the
 * history array shape is walked in part order. Every case also asserts that no
 * XML markup survives as display text.
 */

import { describe, expect, it } from "vitest";

import {
  collectReminderParts,
  extractNotifications,
  parseUserContent,
  readReminderPart,
  stripReminders,
  type NoticeSpan,
  type ReminderPart,
} from "./notice.js";

const REMINDER = "<system-reminder>\nagent-only context\n</system-reminder>";

const NOTIFICATION = [
  "<task-notification>",
  "<task-id>task_1</task-id>",
  "<summary>Agent &amp; &quot;sub&quot; completed</summary>",
  "<result>sub-ok</result>",
  "</task-notification>",
].join("\n");

const TITLE = 'Agent & "sub" completed';

const AGENT_ONLY = [
  "<task-notification>",
  "<summary>internal</summary>",
  "<result><system-reminder>secret context</system-reminder></result>",
  "</task-notification>",
].join("\n");

function textSpan(text: string): NoticeSpan {
  return { kind: "text", text };
}

function notice(title: string | null, text: string): NoticeSpan {
  return { kind: "notice", category: "task-notification", title, text };
}

describe("stripReminders", () => {
  it("removes every reminder and leaves the prose around it intact", () => {
    const raw = `before\n${REMINDER}\nmid${REMINDER}after`;

    expect(stripReminders(raw)).toBe("before\n\nmidafter");
    expect(stripReminders(raw)).not.toContain("<system-reminder>");
  });

  it("leaves an unterminated reminder alone instead of guessing its end", () => {
    expect(stripReminders("<system-reminder>open")).toBe("<system-reminder>open");
  });
});

describe("pure content", () => {
  it("produces no span for a message that is only reminders", () => {
    expect(parseUserContent(REMINDER)).toEqual([]);
    expect(parseUserContent(`${REMINDER}\n${REMINDER}`)).toEqual([]);
  });

  it("keeps the author's line endings, blank lines and outer whitespace", () => {
    expect(parseUserContent("line1\r\n\n\n\nline2\n")).toEqual([
      textSpan("line1\r\n\n\n\nline2\n"),
    ]);
  });

  it("turns a notification into a notice and hides its markup", () => {
    const content = `${NOTIFICATION}\nFull transcript available at: C:/work/task_1.log`;

    expect(parseUserContent(content)).toEqual([notice(TITLE, "sub-ok")]);
    expect(JSON.stringify(parseUserContent(content))).not.toContain("<task-notification");
    expect(JSON.stringify(parseUserContent(content))).not.toContain("Full transcript");
  });

  it("accepts a notification that is not closed before the end", () => {
    const content =
      "<task-notification>\n<summary>still running</summary>\n<result>partial result</result>";

    expect(parseUserContent(content)).toEqual([notice("still running", "partial result")]);
  });

  it("decodes the five XML entities exactly once", () => {
    const content = [
      "<task-notification>",
      "<summary>A &amp; B &lt;tag&gt;</summary>",
      "<result>&amp;lt; &amp;amp; &quot;q&quot; &apos;a&apos;</result>",
      "</task-notification>",
    ].join("\n");

    expect(parseUserContent(content)).toEqual([notice("A & B <tag>", "&lt; &amp; \"q\" 'a'")]);
  });

  it("drops a notification whose entity-encoded result carries a reminder", () => {
    const content = [
      "<task-notification>",
      "<summary>encoded</summary>",
      "<result>&lt;system-reminder&gt;secret&lt;/system-reminder&gt;</result>",
      "</task-notification>",
    ].join("\n");

    expect(parseUserContent(content)).toEqual([]);
    expect(JSON.stringify(parseUserContent(content))).not.toContain("secret");
  });

  it("removes a transcript pointer line inside the result too", () => {
    const content = [
      "<task-notification>",
      "<summary>done</summary>",
      "<result>line one",
      "Full transcript available at: C:/work/task_1.log",
      "line two</result>",
      "</task-notification>",
    ].join("\n");

    expect(parseUserContent(content)).toEqual([notice("done", "line one\nline two")]);
  });
});

describe("mixed content", () => {
  it("keeps the prose before and after a notification in source order", () => {
    const content = `first line\n${NOTIFICATION}\nlast line`;

    expect(parseUserContent(content)).toEqual([
      textSpan("first line\n"),
      notice(TITLE, "sub-ok"),
      textSpan("\nlast line"),
    ]);
  });

  it("drops a notification that carries agent-only context without splitting the prose", () => {
    expect(parseUserContent(AGENT_ONLY)).toEqual([]);

    const spans = parseUserContent(`before\n${AGENT_ONLY}\nafter`);

    expect(spans).toEqual([textSpan("before\n\nafter")]);
    expect(JSON.stringify(spans)).not.toContain("secret context");
  });

  it("does not mistake a notification quoted inside a reminder for a notice", () => {
    const content = `<system-reminder>copied ${NOTIFICATION}</system-reminder>`;

    expect(parseUserContent(content)).toEqual([]);
    expect(JSON.stringify(parseUserContent(content))).not.toContain("sub-ok");
  });

  it("walks an array of parts in order and drops reminder-only parts", () => {
    const content = [
      { type: "text", text: REMINDER },
      { type: "text", text: `hello ${REMINDER}world` },
      { type: "text", text: NOTIFICATION },
      { type: "text", text: "tail" },
      { type: "image", source: { type: "url", url: "https://example.test/cat.png" } },
    ];

    expect(parseUserContent(content)).toEqual([
      textSpan("hello world"),
      notice(TITLE, "sub-ok"),
      textSpan("tail"),
    ]);
  });

  it("keeps a mixed reminder part's prose without joining it to a neighbour", () => {
    const spans = parseUserContent([
      { type: "text", text: `hello ${REMINDER}world` },
      { type: "text", text: "next part" },
    ]);

    expect(spans).toEqual([textSpan("hello world"), textSpan("next part")]);
  });

  it("keeps the author's blank lines and line endings", () => {
    expect(parseUserContent("first\n\n\n\nsecond")).toEqual([textSpan("first\n\n\n\nsecond")]);
  });
});

describe("robustness", () => {
  it("returns nothing for content that is neither a string nor a part array", () => {
    expect(parseUserContent(null)).toEqual([]);
    expect(parseUserContent(42)).toEqual([]);
    expect(parseUserContent({ content: "not a part array" })).toEqual([]);
    expect(parseUserContent([{ type: "text", text: 42 }, null, { type: "image" }])).toEqual([]);
  });

  it("exposes the same spans through extractNotifications for a string", () => {
    expect(extractNotifications(NOTIFICATION)).toEqual(parseUserContent(NOTIFICATION));
    expect(extractNotifications("")).toEqual([]);
  });

  it("never returns reminder or notification markup as display text", () => {
    const injections: unknown[] = [
      REMINDER,
      NOTIFICATION,
      `before ${NOTIFICATION} after`,
      AGENT_ONLY,
      [REMINDER, `mix ${REMINDER} tail`, NOTIFICATION],
    ];

    for (const injection of injections) {
      const json = JSON.stringify(parseUserContent(injection));
      expect(json).not.toContain("<system-reminder");
      expect(json).not.toContain("<task-notification");
    }
  });
});

function reminder(text: string): ReminderPart {
  return { kind: "reminder", text };
}

describe("system reminders as data", () => {
  it("exposes the marked part's own text without its markers", () => {
    expect(collectReminderParts([{ type: "text", text: REMINDER }])).toEqual([
      reminder("agent-only context"),
    ]);
  });

  it("accepts the engine's own injected part, trailing newlines included", () => {
    expect(readReminderPart("<system-reminder>\ncontext\n</system-reminder>\n\n")).toEqual(
      reminder("context"),
    );
    expect(readReminderPart("<system-reminder></system-reminder>")).toEqual(reminder(""));
  });

  it("decodes the five entities exactly once", () => {
    expect(
      readReminderPart("<system-reminder>A &amp; B &lt;tag&gt; &amp;lt;</system-reminder>"),
    ).toEqual(reminder("A & B <tag> &lt;"));
  });

  it("does not reclassify ordinary user text that merely names the marker", () => {
    const prose = [
      "Does the system-reminder tag reach the model?",
      "Please hide this system-reminder block.",
      "<system-reminder> appears in the prompt as context.",
      "Writing </system-reminder> alone does not make a reminder.",
      "hello <system-reminder>inline</system-reminder> world",
    ];

    for (const text of prose) {
      expect(readReminderPart(text)).toBeNull();
      expect(collectReminderParts([{ type: "text", text }])).toEqual([]);
    }
  });

  it("refuses a malformed marker instead of repairing it", () => {
    const malformed = [
      "<system-reminder>unclosed",
      "closer only</system-reminder>",
      '<system-reminder type="skill">attributed</system-reminder>',
      "<SYSTEM-REMINDER>upper case</SYSTEM-REMINDER>",
      "<system-reminder>one</system-reminder><system-reminder>two</system-reminder>",
      "<system-reminder>outer<system-reminder>inner</system-reminder></system-reminder>",
      "<system-reminder>cut</system-reminder",
    ];

    for (const text of malformed) {
      expect(readReminderPart(text)).toBeNull();
      expect(collectReminderParts([{ type: "text", text }])).toEqual([]);
    }
  });

  it("collects several reminder parts in message order and changes nothing else", () => {
    const content = [
      { type: "text", text: "<system-reminder>first</system-reminder>" },
      { type: "text", text: "the reader's own words" },
      { type: "text", text: "<system-reminder>second</system-reminder>" },
      { type: "image", source: { type: "url", url: "https://example.test/cat.png" } },
      { type: "text", text: NOTIFICATION },
    ];

    expect(collectReminderParts(content)).toEqual([reminder("first"), reminder("second")]);
  });

  it("classifies a string content only when the whole string is the element", () => {
    expect(collectReminderParts(REMINDER)).toEqual([reminder("agent-only context")]);
    expect(collectReminderParts(`hello ${REMINDER}`)).toEqual([]);
    expect(collectReminderParts(`${REMINDER} ${REMINDER}`)).toEqual([]);
  });

  it("returns nothing for content that is not a message's part shape", () => {
    expect(collectReminderParts(null)).toEqual([]);
    expect(collectReminderParts(42)).toEqual([]);
    expect(collectReminderParts({ content: REMINDER })).toEqual([]);
    expect(collectReminderParts([null, { type: "text", text: 42 }, { type: "image" }])).toEqual([]);
  });

  it("keeps one message's reminder and its prose independent", () => {
    const content = [
      { type: "text", text: REMINDER },
      { type: "text", text: "the reader's own words" },
    ];

    expect(collectReminderParts(content)).toEqual([reminder("agent-only context")]);
    expect(parseUserContent(content)).toEqual([textSpan("the reader's own words")]);
  });

  it("extracts passive recall reminders into recall spans and excludes them from system reminders", () => {
    const recallReminder =
      '<system-reminder>\n<recall-injected items="3" transcript="2" memory="1" />\nAutomatic recall body\n</system-reminder>';
    const content = [
      { type: "text", text: recallReminder },
      { type: "text", text: "what did we decide?" },
    ];

    expect(collectReminderParts(content)).toEqual([]);
    expect(parseUserContent(content)).toEqual([
      {
        kind: "recall",
        items: 3,
        transcript: 2,
        memory: 1,
        text: "Automatic recall body",
      },
      textSpan("what did we decide?"),
    ]);
  });
});
