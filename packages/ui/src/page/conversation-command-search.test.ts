/**
 * The `/search` word: how its line is read, and what its receipt says.
 *
 * Each case states one typed line or one engine answer and the whole reading it
 * must produce, so a relaxed rule goes red on the case that names it: a bare word
 * that turns into a search, a quote that stops being syntax, a flag the tree does
 * not declare reaching the request, a widening that is narrowed instead of
 * refused, a match the receipt cannot address, and an empty answer drawn as a
 * failure.
 */

import { describe, expect, it } from "vitest";

import {
  readSearchCommandArguments,
  searchCommandMatchOf,
  searchCommandReceipt,
  SEARCH_COMMAND_WIDENING_REFUSED,
  type SearchCommandMatch,
  type SearchCommandReading,
  type SearchCommandText,
} from "./conversation-command-search.js";

/** The pair a desktop pane would present. */
const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/** A projection that keeps no text, which is what a shell without one answers. */
const NO_TEXT = (): SearchCommandText => ({ text: "", truncated: false });

/** @param raw a typed argument line @returns the reading, narrowed to its request */
function argsOf(raw: string) {
  const reading = readSearchCommandArguments(raw);

  if (!reading.ok) throw new Error(`expected a request, got ${reading.refusal}`);

  return reading.args;
}

/** @param raw a typed argument line @returns the refusal code it produced */
function refusalOf(raw: string): string {
  const reading = readSearchCommandArguments(raw);

  if (reading.ok) throw new Error(`expected a refusal, got the query "${reading.args.query}"`);

  return reading.refusal;
}

/** One match in the engine's own identifiers. */
function match(overrides: Partial<SearchCommandMatch> = {}): SearchCommandMatch {
  return {
    agentId: "agent-ada",
    conversationId: "conv-1",
    messageId: "message-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    messageType: "user_message",
    text: { text: "the quasar note", truncated: false },
    ...overrides,
  };
}

/** @param matches the rows @param hidden the check's count @param unattributed the dropped count */
function readingOf(
  matches: readonly SearchCommandMatch[],
  hidden = 0,
  unattributed = 0,
): SearchCommandReading {
  return { matches, hidden, unattributed };
}

describe("reading the line", () => {
  it("takes the words after the path as the query", () => {
    expect(argsOf("quasar")).toEqual({
      query: "quasar",
      mode: null,
      limit: null,
      from: null,
      to: null,
    });

    expect(argsOf("quasar over the ridge").query).toBe("quasar over the ridge");
  });

  it("keeps a quoted query as one phrase and removes the quotes", () => {
    expect(argsOf('"quasar over the ridge"').query).toBe("quasar over the ridge");
    expect(argsOf('"quasar" --limit 3').query).toBe("quasar");

    // A quoted word that looks like a flag is content, not a flag.
    expect(argsOf('"--all-agents"').query).toBe("--all-agents");
    expect(argsOf('"--all-agents"').query).not.toBe("all agents");
  });

  it("refuses a bare word as usage, never as a search of everything", () => {
    expect(refusalOf("")).toBe("query-required");
    expect(refusalOf("   ")).toBe("query-required");
    expect(refusalOf("--limit 5")).toBe("query-required");
    expect(refusalOf('""')).toBe("query-required");
  });

  it("refuses a quote that never closes", () => {
    expect(refusalOf('"quasar')).toBe("unterminated-quote");
    expect(refusalOf('quasar "over the ridge')).toBe("unterminated-quote");
  });

  it("reads the declared flags into the request", () => {
    expect(
      argsOf("quasar --limit 25 --from 2026-01-01 --to 2026-02-01T12:00:00Z --mode hybrid"),
    ).toEqual({
      query: "quasar",
      mode: "hybrid",
      limit: 25,
      from: "2026-01-01",
      to: "2026-02-01T12:00:00Z",
    });

    // Flags may lead, follow, or sit between the words.
    expect(argsOf("--mode fts quasar").query).toBe("quasar");
    expect(argsOf("quasar --mode fts").query).toBe("quasar");
  });

  it("keeps a flag-shaped word after a bare separator", () => {
    expect(argsOf("-- --limit").query).toBe("--limit");
    expect(argsOf("quasar -- --mode").query).toBe("quasar --mode");
  });

  it("refuses a flag the tree does not declare", () => {
    expect(refusalOf("quasar --bogus")).toBe("unknown-flag");
    expect(refusalOf("quasar --limit 5 --limit 6")).toBe("duplicate-flag");
    expect(refusalOf("quasar --limit")).toBe("missing-value");
    expect(refusalOf("quasar --limit 0")).toBe("invalid-value");
    expect(refusalOf("quasar --mode fuzzy")).toBe("invalid-value");
    expect(refusalOf("quasar --from next week")).toBe("invalid-value");
  });

  it("refuses the widening instead of narrowing it silently", () => {
    expect(refusalOf("quasar --all-agents")).toBe("widening-not-authorized");
    expect(refusalOf("--all-agents quasar")).toBe("widening-not-authorized");

    const reading = readSearchCommandArguments("quasar --all-agents");

    expect(reading.ok ? "" : reading.reason).toBe(SEARCH_COMMAND_WIDENING_REFUSED);
  });
});

describe("reading one match", () => {
  it("keeps the engine's triple, time and kind", () => {
    const read = searchCommandMatchOf(
      {
        triple: { agentId: "a", conversationId: "c", messageId: "m" },
        createdAt: "2026-01-01T00:00:00.000Z",
        messageType: "assistant_message",
        raw: { content: "text" },
      },
      () => ({ text: "text", truncated: true }),
    );

    expect(read).toEqual({
      agentId: "a",
      conversationId: "c",
      messageId: "m",
      createdAt: "2026-01-01T00:00:00.000Z",
      messageType: "assistant_message",
      text: { text: "text", truncated: true },
    });
  });

  it("refuses an element it cannot address rather than trimming it", () => {
    for (const value of [
      null,
      [],
      { createdAt: "2026-01-01T00:00:00.000Z" },
      { triple: { agentId: "a", conversationId: "c" }, createdAt: "2026-01-01T00:00:00.000Z" },
      { triple: { agentId: "a", conversationId: "c", messageId: "m" } },
      {
        triple: { agentId: "", conversationId: "c", messageId: "m" },
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        triple: { agentId: "a", conversationId: "c", messageId: "m" },
        createdAt: "2026-01-01T00:00:00.000Z",
        messageType: 7,
      },
    ]) {
      expect(searchCommandMatchOf(value, NO_TEXT), JSON.stringify(value)).toBeNull();
    }
  });
});

describe("the receipt", () => {
  it("names the query and the scope, then the engine's rows in its order", () => {
    const receipt = searchCommandReceipt(
      argsOf("quasar"),
      readingOf([
        match(),
        match({ messageId: "message-2", createdAt: "2026-01-02T00:00:00.000Z" }),
      ]),
      SCOPE,
    );

    expect(receipt.split("\n")).toEqual([
      'search for "quasar" as agent agent-ada/conv-1',
      "2 matches:",
      "- 2026-01-01T00:00:00.000Z user_message agent-ada/conv-1#message-1: the quasar note",
      "- 2026-01-02T00:00:00.000Z user_message agent-ada/conv-1#message-2: the quasar note",
    ]);
  });

  it("keeps an address for a row whose text the shell could not project", () => {
    const receipt = searchCommandReceipt(
      argsOf("quasar"),
      readingOf([match({ text: NO_TEXT() })]),
      SCOPE,
    );

    expect(receipt).toContain("- 2026-01-01T00:00:00.000Z user_message agent-ada/conv-1#message-1");
    expect(receipt).toContain(
      "note: this window did not project the matches' text; each row names its message.",
    );
  });

  it("says nothing about a projection when the rows carry text", () => {
    const receipt = searchCommandReceipt(argsOf("quasar"), readingOf([match()]), SCOPE);

    expect(receipt).not.toContain("did not project");
  });

  it("states an empty answer as a search that found nothing, not as a failure", () => {
    expect(searchCommandReceipt(argsOf("quasar"), readingOf([]), SCOPE)).toBe(
      [
        'search for "quasar" as agent agent-ada/conv-1',
        "the engine found no matching message.",
      ].join("\n"),
    );
  });

  it("prints the decoder's two losses rather than presenting a partial answer as whole", () => {
    const receipt = searchCommandReceipt(argsOf("quasar"), readingOf([match()], 2, 1), SCOPE);

    expect(receipt).toContain("note: 2 results were removed by the visibility check.");
    expect(receipt).toContain("note: 1 result named no agent or conversation and cannot be shown.");
  });

  it("prints the date window the search was bounded by", () => {
    const receipt = searchCommandReceipt(
      argsOf("quasar --from 2026-01-01 --to 2026-02-01"),
      readingOf([]),
      SCOPE,
    );

    expect(receipt).toContain(
      "the engine found no matching message (from 2026-01-01 to 2026-02-01).",
    );
  });

  it("marks a truncated snippet without inventing an ellipsis the engine did not send", () => {
    const receipt = searchCommandReceipt(
      argsOf("quasar"),
      readingOf([match({ text: { text: "the quas", truncated: true } })]),
      SCOPE,
    );

    expect(receipt).toContain(": the quas…");
  });
});
