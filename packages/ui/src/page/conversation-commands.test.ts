/**
 * The slash grammar and the command table.
 *
 * The tables are the contract. Each row states one draft and the whole reading
 * it must produce, so a loosened rule goes red on a row that names what it
 * broke: a prefix match turns `/compactx` into a command; routing paths turns
 * `/tmp/test` into a command; ignoring the argument rule turns `/compact 3`
 * into a send; and consulting availability before the grammar hides a local
 * action behind a runtime that has not spoken yet.
 */

import { describe, expect, it } from "vitest";

import {
  availabilityFromSupport,
  availableCommands,
  checkContextLimit,
  COMMAND_REGISTRY,
  hasCommandArgs,
  isCommandAvailable,
  isCommandCompletion,
  isCommandPrefix,
  matchCommands,
  MIN_CONTEXT_WINDOW_TOKENS,
  pageTargetOf,
  parseComposerInput,
  parseContextLimitArgs,
  parseContextWindowTokens,
  resolveComposerInput,
  UNKNOWN_COMMAND_AVAILABILITY,
  type CommandAvailability,
  type CommandDefinition,
  type ComposerInput,
} from "./conversation-commands.js";
import { PAGE_IDS } from "./contract.js";
import { parseCompactionEntry } from "./pages/compaction-entry.js";

/** A runtime that answered, and names one command it supports. */
const WITH_RELOAD: CommandAvailability = { advertised: ["reload"] };

/** A runtime that answered and supports nothing the menu knows. */
const WITHOUT_RELOAD: CommandAvailability = { advertised: [] };

/** Availability before any status arrives. */
const NO_STATUS: CommandAvailability = UNKNOWN_COMMAND_AVAILABILITY;

/** The shape a table row asserts, without restating every union member. */
type Expected =
  | { readonly kind: "message" }
  | { readonly kind: "command"; readonly name: string; readonly params?: readonly string[] }
  | {
      readonly kind: "invalid-params";
      readonly name: string;
      readonly params: readonly string[];
    }
  | { readonly kind: "unknown"; readonly token: string }
  | { readonly kind: "unavailable"; readonly name: string };

/**
 * Assert one row's whole reading.
 *
 * @param input the draft
 * @param expected what the parser must say about it
 * @param availability what the runtime advertised
 */
function expectReading(
  input: string,
  expected: Expected,
  availability: CommandAvailability = NO_STATUS,
): void {
  const reading: ComposerInput = resolveComposerInput(input, availability);

  expect(reading.kind, input).toBe(expected.kind);

  switch (expected.kind) {
    case "message":
      return;
    case "command":
      expect(reading.kind === "command" && reading.name, input).toBe(expected.name);
      expect(reading.kind === "command" ? reading.params : undefined, input).toEqual(
        expected.params ?? [],
      );
      return;
    case "invalid-params":
      expect(reading.kind === "invalid-params" && reading.name, input).toBe(expected.name);
      expect(reading.kind === "invalid-params" && reading.params, input).toEqual(expected.params);
      expect(reading.kind === "invalid-params" && reading.reason, input).toBe("param-not-allowed");
      return;
    case "unknown":
      expect(reading.kind === "unknown" && reading.token, input).toBe(expected.token);
      expect(reading.kind === "unknown" && reading.reason, input).toBe("unknown-command");
      return;
    case "unavailable":
      expect(reading.kind === "unavailable" && reading.name, input).toBe(expected.name);
      expect(reading.kind === "unavailable" && reading.reason, input).toBe("command-unavailable");
      return;
  }
}

/**
 * One delivered row, by canonical name.
 *
 * A lookup rather than an index: the table is ordered for the menu, so a row
 * added between two others must not turn every positional assertion below it
 * into a test of the neighbouring command.
 *
 * @param name canonical command name
 * @returns the row the table delivers for that name
 */
function rowOf(name: string): CommandDefinition {
  const row = COMMAND_REGISTRY.find((entry) => entry.name === name);

  if (row === undefined) throw new Error(`no command named ${name}`);

  return row;
}

describe("parseComposerInput: drafts that are messages", () => {
  it.each([
    ["", "empty draft"],
    ["   ", "whitespace only"],
    ["\n\t ", "blank lines only"],
    ["/tmp/test", "absolute path"],
    ["/usr/local/bin/haruyuki", "longer absolute path"],
    ["/tmp/test --verbose", "a path with arguments"],
    ["/2024/notes", "a path that starts with digits"],
    ["/123", "a numeric slash word"],
    ["/2024", "a year written as a slash word"],
    ["https://example.test/a/b", "a URL"],
    ["look at /tmp/test please", "a slash inside prose"],
    ["first line\n/help", "a command on a later line"],
    ["/help\nand a second line", "a command word followed by a line"],
    ["/compact?", "a near miss with a question mark"],
    ["/compact/", "a near miss with a trailing slash"],
    ["/notes.txt", "a filename written as a slash word"],
    ["//compact", "a doubled slash"],
  ])("reads %s as a message (%s)", (input) => {
    expectReading(input, { kind: "message" });
    expect(isCommandPrefix(input), input).toBe(false);
  });

  it("keeps every near miss of the existing compaction entry in command mode", () => {
    // The old parser's whole contract, read through the new one. Nothing that
    // used to be a command stops being one; what used to be a message stays out
    // of the command path, and a bare `/compact` with a trailing argument gains
    // the argument refusal the specification asks for.
    for (const text of ["/COMPACT", "/Compact", "/compactx"]) {
      expect(parseCompactionEntry(text), text).toBeNull();
      expect(parseComposerInput(text).kind, text).toBe("unknown");
    }

    expect(parseCompactionEntry("/compact is a sentence")).toBeNull();
    expect(parseComposerInput("/compact is a sentence")).toMatchObject({
      kind: "invalid-params",
      reason: "param-not-allowed",
      name: "compact",
    });
  });
});

describe("parseComposerInput: the entry boundary", () => {
  it.each([
    [" /reload", "a leading space"],
    [" /help", "a leading space before a local command"],
    ["/help\n", "a trailing line break"],
    ["/reload\n\n", "two trailing line breaks"],
    [" /compact 3", "a leading space before a command with arguments"],
    ["/reload extra\n", "a trailing line break after arguments"],
    ["\t/help", "a leading tab"],
    ["  /  ", "a slash surrounded by spaces"],
    ["/\n", "a slash followed by a line break"],
  ])("reads %s as a message (%s)", (input) => {
    expectReading(input, { kind: "message" });
    expect(isCommandPrefix(input), input).toBe(false);
  });

  it("keeps the one historical literal working through its surrounding whitespace", () => {
    // The compression entry accepts every one of these today, so the command
    // surface must not be the reason a working draft stops working.
    for (const text of [
      "/compact",
      "  /compact  ",
      "\n/compact\n",
      "\n  /compact  \n",
      "\t/compact",
    ]) {
      expect(parseCompactionEntry(text), text).toBe("prepare");
      expect(parseComposerInput(text).kind, text).toBe("command");
    }
  });

  it("does not extend that compatibility to any other command", () => {
    expect(parseCompactionEntry(" /compact 3")).toBeNull();
    expect(parseComposerInput(" /compact 3").kind).toBe("message");
    expect(parseComposerInput(" /help").kind).toBe("message");
  });
});

describe("parseComposerInput: command mode", () => {
  it.each([
    ["/compact", "compact", []],
    ["/compact ", "compact", []],
    ["  /compact  ", "compact", []],
    ["/compact\n", "compact", []],
    ["\t/compact ", "compact", []],
    ["/help", "help", []],
    ["/help ", "help", []],
  ] as const)("reads %s as the %s command", (input, name, params) => {
    expectReading(input, { kind: "command", name, params });
    expect(isCommandPrefix(input), input).toBe(true);
  });

  it("agrees with the existing compaction entry on which drafts are exact", () => {
    for (const text of ["/compact", "  /compact  ", "/compact\n", "\t/compact "]) {
      expect(parseCompactionEntry(text), text).toBe("prepare");
      expect(parseComposerInput(text).kind, text).toBe("command");
    }
  });

  it("reads the engine command once the runtime advertises it", () => {
    expectReading("/reload", { kind: "command", name: "reload" }, WITH_RELOAD);
    expectReading("/reload ", { kind: "command", name: "reload" }, WITH_RELOAD);
  });

  it("keeps the draft it read, so a caller can compare it with what it clears", () => {
    // The compatibility literal is the one input whose raw text still carries
    // surrounding whitespace.
    const reading = parseComposerInput("  /compact  ");

    expect(reading.kind === "command" && reading.raw).toBe("  /compact  ");
  });
});

describe("parseComposerInput: a known command with arguments", () => {
  it.each([
    ["/reload extra", "reload", ["extra"]],
    ["/reload now please", "reload", ["now", "please"]],
    ["/compact 3", "compact", ["3"]],
    ["/compact\t3", "compact", ["3"]],
    ["/help x", "help", ["x"]],
  ] as const)("refuses the arguments in %s", (input, name, params) => {
    expectReading(input, { kind: "invalid-params", name, params });
  });

  it("refuses the arguments with a code, not a sentence", () => {
    const reading = parseComposerInput("/compact 3");

    expect(reading).toMatchObject({ kind: "invalid-params", reason: "param-not-allowed" });
  });
});

describe("parseComposerInput: unknown commands", () => {
  it.each([
    ["/cmpact", "cmpact"],
    ["/HELP", "HELP"],
    ["/compactx", "compactx"],
    ["/reload2", "reload2"],
    ["/tmp", "tmp"],
  ])("reads %s as the unknown word %s", (input, token) => {
    expectReading(input, { kind: "unknown", token });
  });

  it("keeps the original text, because the reader may still send it", () => {
    const reading = parseComposerInput("/cmpact");

    expect(reading.kind === "unknown" && reading.raw).toBe("/cmpact");
    expect(isCommandPrefix("/cmpact")).toBe(true);

    // Padded text is a message, not an unknown command: the reader wrote a
    // sentence that starts with a space, and refusing it would be new.
    expect(parseComposerInput("  /cmpact  ").kind).toBe("message");
  });
});

describe("parseComposerInput: a bare slash", () => {
  it.each([["/"], ["/ "], ["/\t"]])(
    "reads %s as discovery rather than a message or a typo",
    (input) => {
      const reading = parseComposerInput(input);

      expect(reading.kind, input).toBe("incomplete");
      expect(reading.kind === "incomplete" && reading.raw, input).toBe(input);
      expect(isCommandPrefix(input), input).toBe(true);
    },
  );

  it("opens the menu on the bare slash", () => {
    expect(matchCommands("/", NO_STATUS).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "settings",
      "usage",
    ]);
  });
});

describe("the delivered command table", () => {
  it("offers the commands this build implements, and no alias", () => {
    expect(COMMAND_REGISTRY.map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "reload",
      "settings",
      "usage",
    ]);
    expect(COMMAND_REGISTRY.flatMap((row) => row.aliases)).toEqual([]);
  });

  it("refuses arguments on every row that takes none", () => {
    for (const row of COMMAND_REGISTRY) {
      if (row.name === "context-limit" || row.name === "context-pending") continue;

      expect(row.params.kind, row.name).toBe("none");
    }
  });

  it("lets the two context commands read their own words", () => {
    expect(rowOf("context-limit").params).toEqual({ kind: "accepted" });
    expect(rowOf("context-pending").params).toEqual({ kind: "accepted" });
  });

  it("classifies the local actions apart from the engine command", () => {
    expect(rowOf("compact").action).toEqual({ kind: "local", localAction: "compaction" });
    expect(rowOf("context").action).toEqual({ kind: "local", localAction: "context-page" });
    expect(rowOf("context-limit").action).toEqual({ kind: "local", localAction: "context-limit" });
    expect(rowOf("context-pending").action).toEqual({
      kind: "local",
      localAction: "context-pending",
    });
    expect(rowOf("help").action).toEqual({ kind: "local", localAction: "command-list" });
    expect(rowOf("reload").action).toEqual({ kind: "engine" });
    expect(rowOf("usage").action).toEqual({ kind: "local", localAction: "usage-section" });
  });

  it("requires nothing for a local action and an advertisement for the engine one", () => {
    for (const name of [
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "settings",
      "usage",
    ]) {
      expect(rowOf(name).availability, name).toEqual({ kind: "always" });
    }

    expect(rowOf("reload").availability).toEqual({ kind: "advertised", name: "reload" });
  });
});

describe("the page a reading command opens", () => {
  it("sends /context to the context page's ordinary view", () => {
    expect(pageTargetOf("context-page")).toEqual({ pageId: "context", section: null });
  });

  it("sends /usage to the same page, at its usage section", () => {
    expect(pageTargetOf("usage-section")).toEqual({ pageId: "context", section: "usage" });
  });

  it("sends /memory palace to the memory page, where the graph is drawn first", () => {
    expect(pageTargetOf("memory-page")).toEqual({ pageId: "memory", section: null });
  });

  it("names the page by its catalogue id", () => {
    // The destination above is a literal, so this is what keeps it honest when
    // the catalogue is the thing that changes.
    expect(PAGE_IDS).toContain(pageTargetOf("usage-section")?.pageId);
  });

  it.each([["compaction"], ["command-list"]] as const)("opens no page for %s", (action) => {
    expect(pageTargetOf(action)).toBeNull();
  });

  it("reaches the destination through the command the reader typed", () => {
    for (const [input, section] of [
      ["/context", null],
      ["/usage", "usage"],
    ] as const) {
      const reading = parseComposerInput(input);

      expect(reading.kind, input).toBe("command");
      expect(reading.kind === "command" ? reading.definition.action.kind : "engine", input).toBe(
        "local",
      );
      expect(
        reading.kind === "command" && reading.definition.action.kind === "local"
          ? pageTargetOf(reading.definition.action.localAction)
          : null,
        input,
      ).toEqual({ pageId: "context", section });
    }
  });
});

describe("alias routing", () => {
  /** A table whose compact row also answers to two other spellings. */
  const ALIASED: readonly CommandDefinition[] = COMMAND_REGISTRY.map((row) =>
    row.name === "compact" ? { ...row, aliases: ["compress", "shrink"] } : row,
  );

  it.each([["/compress"], ["/shrink"], ["/compact"]])(
    "routes %s to the canonical command",
    (input) => {
      const reading = parseComposerInput(input, ALIASED);

      expect(reading.kind).toBe("command");
      expect(reading.kind === "command" && reading.name).toBe("compact");
    },
  );

  it("keeps the alias out of the canonical name the page acts on", () => {
    const reading = parseComposerInput("/compress", ALIASED);
    const menu = matchCommands("/compress", NO_STATUS, ALIASED);

    expect(reading.kind === "command" && reading.definition.name).toBe("compact");
    expect(menu.map((row) => row.name)).toEqual(["compact"]);
  });

  it("routes arguments through the alias to the same refusal", () => {
    const reading = parseComposerInput("/compress 3", ALIASED);

    expect(reading.kind).toBe("invalid-params");
    expect(reading).toMatchObject({
      kind: "invalid-params",
      reason: "param-not-allowed",
      name: "compact",
      params: ["3"],
    });
  });

  it("does not open the delivered table to the alias", () => {
    expect(parseComposerInput("/compress").kind).toBe("unknown");
  });
});

describe("availability", () => {
  it("keeps local actions discoverable before any status arrives", () => {
    expect(availableCommands(NO_STATUS).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "settings",
      "usage",
    ]);
    expect(matchCommands("/", NO_STATUS).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "settings",
      "usage",
    ]);
  });

  it("treats an explicit empty advertisement the same way, and still hides reload", () => {
    expect(availableCommands(WITHOUT_RELOAD).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "settings",
      "usage",
    ]);
    expect(availableCommands(WITH_RELOAD).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
      "help",
      "reload",
      "settings",
      "usage",
    ]);
  });

  it("offers reload only once the runtime names it", () => {
    expect(matchCommands("/re", NO_STATUS).map((row) => row.name)).toEqual([]);
    expect(matchCommands("/re", WITHOUT_RELOAD).map((row) => row.name)).toEqual([]);
    expect(matchCommands("/re", WITH_RELOAD).map((row) => row.name)).toEqual(["reload"]);
  });

  it("answers a typed but unadvertised command with its own reason", () => {
    expectReading("/reload", { kind: "unavailable", name: "reload" }, NO_STATUS);
    expectReading("/reload", { kind: "unavailable", name: "reload" }, WITHOUT_RELOAD);
    expectReading("/reload", { kind: "command", name: "reload" }, WITH_RELOAD);
  });

  it("keeps the argument refusal ahead of availability", () => {
    expectReading("/reload extra", { kind: "invalid-params", name: "reload", params: ["extra"] });
    expectReading(
      "/reload extra",
      { kind: "invalid-params", name: "reload", params: ["extra"] },
      WITH_RELOAD,
    );
  });

  it("never hides a local action because the runtime stayed silent", () => {
    for (const availability of [NO_STATUS, WITHOUT_RELOAD]) {
      expect(isCommandAvailable("compact", availability)).toBe(true);
      expect(isCommandAvailable("help", availability)).toBe(true);
      expect(isCommandAvailable("reload", availability)).toBe(false);
    }

    expect(isCommandAvailable("reload", WITH_RELOAD)).toBe(true);
  });

  it("never takes its place from the runtime's list of supported commands", () => {
    // A runtime that claimed to support them changes nothing: both words are the
    // page's own, and the list they would be advertised on is the one the pair
    // must never be written into.
    expect(availabilityFromSupport({ context: "supported", usage: "supported" })).toEqual(
      UNKNOWN_COMMAND_AVAILABILITY,
    );
    expectReading("/context", { kind: "command", name: "context" }, WITH_RELOAD);
    expectReading("/usage", { kind: "command", name: "usage" }, WITHOUT_RELOAD);
  });
});

describe("menu matching", () => {
  it.each([
    [
      "/",
      [
        "compact",
        "context",
        "context-limit",
        "context-pending",
        "help",
        "reload",
        "settings",
        "usage",
      ],
    ],
    [
      "",
      [
        "compact",
        "context",
        "context-limit",
        "context-pending",
        "help",
        "reload",
        "settings",
        "usage",
      ],
    ],
    ["/c", ["compact", "context", "context-limit", "context-pending"]],
    ["c", ["compact", "context", "context-limit", "context-pending"]],
    ["  /co  ", ["compact", "context", "context-limit", "context-pending"]],
    ["/h", ["help"]],
    ["/u", ["usage"]],
    ["/zzz", []],
  ])("matches %s against the advertised table", (prefix, names) => {
    expect(matchCommands(prefix, WITH_RELOAD).map((row) => row.name)).toEqual(names);
  });

  it("matches case-insensitively while routing stays exact", () => {
    expect(matchCommands("/RE", WITH_RELOAD).map((row) => row.name)).toEqual(["reload"]);
    expect(parseComposerInput("/RELOAD").kind).toBe("unknown");
  });

  it("never offers a command the runtime does not advertise", () => {
    for (const row of matchCommands("/", WITHOUT_RELOAD)) {
      expect(row.availability.kind).toBe("always");
    }
  });
});

describe("command mode detection", () => {
  it.each(["/", "/help", "/reload extra", "/cmpact"])("opens on %s", (input) => {
    expect(isCommandPrefix(input)).toBe(true);
  });

  it.each(["", "hello", "/tmp/test", "/compact?", "/123", "https://x/y", "/help\nmore"])(
    "stays closed on %s",
    (input) => {
      expect(isCommandPrefix(input)).toBe(false);
    },
  );
});

/**
 * Completion is not command mode.
 *
 * A command line that already carries arguments is finished: the reader typed
 * something after the name, and a menu that offered a row would write that row
 * in place of the whole draft. The two predicates below are what keeps those
 * apart -- command mode stays true so the submit path can refuse the line, while
 * completion turns off so nothing can rewrite it.
 */
describe("completion stops at the command word", () => {
  it.each(["/compact invalid-arg", "/comp foo", "/COMPACT x", "/Compact x", "/compact  two"])(
    "offers no candidate for %s",
    (input) => {
      expect(matchCommands(input, WITH_RELOAD)).toEqual([]);
    },
  );

  it.each(["/compact", "/compact ", "/comp", "/", "/help"])(
    "still offers candidates for the bare word %s",
    (input) => {
      expect(matchCommands(input, WITH_RELOAD).length).toBeGreaterThan(0);
    },
  );

  it("keeps the short word a completion while it has no arguments", () => {
    // The distinction the bug blurred: `/comp` is a word still growing, so it
    // completes; `/comp foo` is that word plus an argument, so it does not.
    expect(matchCommands("/comp", WITH_RELOAD).map((row) => row.name)).toEqual(["compact"]);
    expect(matchCommands("/comp foo", WITH_RELOAD)).toEqual([]);
  });

  it("separates command mode from completion", () => {
    for (const input of ["/compact invalid-arg", "/comp foo", "/COMPACT x"]) {
      expect(isCommandPrefix(input), input).toBe(true);
      expect(isCommandCompletion(input), input).toBe(false);
      expect(hasCommandArgs(input), input).toBe(true);
    }
  });

  it("counts a trailing space as no argument at all", () => {
    // The compatibility rule: `/compact ` is still the compaction command. It is
    // a finished word, so completion is off, and a submit runs it as typed.
    expect(hasCommandArgs("/compact ")).toBe(false);
    expect(isCommandCompletion("/compact ")).toBe(false);
    expect(resolveComposerInput("/compact ", NO_STATUS).kind).toBe("command");
  });

  it("keeps the historical compaction entry working", () => {
    // Rule 1 of the token reader accepts the whitespace-surrounded literal, and
    // the completion predicates have to leave it alone: it is a command, not a
    // word being completed.
    expect(parseCompactionEntry("\n  /compact  \n")).toBe("prepare");
    expect(isCommandCompletion("\n  /compact  \n")).toBe(false);
    expect(hasCommandArgs("\n  /compact  \n")).toBe(false);
  });

  it("does not treat a case fold as the command", () => {
    // Routing stays exact: the menu may match case-insensitively, but the reader
    // who typed capitals gets the unknown answer rather than a command they did
    // not spell -- and the arguments are part of what is kept.
    expect(resolveComposerInput("/COMPACT x", NO_STATUS).kind).toBe("unknown");
    expect(hasCommandArgs("/COMPACT x")).toBe(true);
  });
});

describe("reading a context window", () => {
  it.each([
    ["200000", 200_000],
    ["1_000_000", 1_000_000],
    ["1,000,000", 1_000_000],
    ["1m", 1_000_000],
    ["128k", 128_000],
    ["128K", 128_000],
    [" 64k ", 64_000],
    // The separators are stripped wherever they appear, not validated as
    // grouping: this is the engine's own reading of its own argument.
    ["2,00k", 200_000],
  ])("reads %s as %d tokens", (raw, tokens) => {
    expect(parseContextWindowTokens(raw)).toBe(tokens);
  });

  it.each([
    ["", "an empty word"],
    ["abc", "prose"],
    ["128kb", "a suffix nobody defined"],
    ["1.5m", "a fraction"],
    ["-5", "a sign"],
    ["128k tokens", "a value with a trailing word"],
    ["0x100", "hexadecimal"],
  ])("reads %s as no window (%s)", (raw) => {
    expect(parseContextWindowTokens(raw)).toBeNull();
  });
});

describe("reading /context-limit arguments", () => {
  it("reads no words as a reset, which is what a bare command asks for", () => {
    expect(parseContextLimitArgs([])).toEqual({ kind: "reset", override: false });
  });

  it("carries the override flag on a reset", () => {
    expect(parseContextLimitArgs(["--override"])).toEqual({ kind: "reset", override: true });
  });

  it("reads a value, with the flag on either side of it", () => {
    expect(parseContextLimitArgs(["200k"])).toEqual({
      kind: "set",
      tokens: 200_000,
      override: false,
    });
    expect(parseContextLimitArgs(["128k", "--override"])).toEqual({
      kind: "set",
      tokens: 128_000,
      override: true,
    });
    expect(parseContextLimitArgs(["--override", "128k"])).toEqual({
      kind: "set",
      tokens: 128_000,
      override: true,
    });
  });

  it("names an option it does not know", () => {
    expect(parseContextLimitArgs(["--force"])).toEqual({
      kind: "unknown-option",
      option: "--force",
    });
  });

  it("names the option before counting the values", () => {
    // The engine's own order: an unsupported flag is the request's problem, and
    // reporting "too many values" for `--force 200k` would hide it.
    expect(parseContextLimitArgs(["--force", "200k"])).toEqual({
      kind: "unknown-option",
      option: "--force",
    });
  });

  it("refuses more than one value", () => {
    expect(parseContextLimitArgs(["1k", "2k"])).toEqual({ kind: "too-many-values" });
  });

  it("refuses a word that names no window, and keeps it", () => {
    expect(parseContextLimitArgs(["lots"])).toEqual({ kind: "invalid-value", raw: "lots" });
  });

  it("refuses zero, which is a number and not a window", () => {
    expect(parseContextLimitArgs(["0"])).toEqual({ kind: "invalid-value", raw: "0" });
  });
});

describe("deciding a context-limit request", () => {
  it("refuses a window below the floor", () => {
    expect(checkContextLimit({ kind: "set", tokens: 20_000, override: false }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "below-minimum", tokens: 20_000 },
    });
  });

  it("applies the floor itself, which is allowed without an override", () => {
    expect(
      checkContextLimit({ kind: "set", tokens: MIN_CONTEXT_WINDOW_TOKENS, override: false }, {}),
    ).toEqual({
      kind: "applied",
      tokens: MIN_CONTEXT_WINDOW_TOKENS,
      reset: false,
      override: false,
    });
  });

  it("applies a window below the floor when the reader overrides it", () => {
    expect(checkContextLimit({ kind: "set", tokens: 20_000, override: true }, {})).toEqual({
      kind: "applied",
      tokens: 20_000,
      reset: false,
      override: true,
    });
  });

  it("refuses a window above the model's own default", () => {
    expect(
      checkContextLimit(
        { kind: "set", tokens: 300_000, override: false },
        { defaultWindow: 200_000 },
      ),
    ).toEqual({
      kind: "refused",
      refusal: { kind: "above-model-default", tokens: 300_000, defaultWindow: 200_000 },
    });
  });

  it("applies that same window when the reader overrides it", () => {
    expect(
      checkContextLimit(
        { kind: "set", tokens: 300_000, override: true },
        { defaultWindow: 200_000 },
      ),
    ).toEqual({ kind: "applied", tokens: 300_000, reset: false, override: true });
  });

  it("applies a window equal to the model's default", () => {
    expect(
      checkContextLimit(
        { kind: "set", tokens: 200_000, override: false },
        { defaultWindow: 200_000 },
      ),
    ).toEqual({ kind: "applied", tokens: 200_000, reset: false, override: false });
  });

  it("checks the floor before the model ceiling", () => {
    // Both rules would refuse 20,000 for a model whose default is 200,000; the
    // floor is the one the sentence has to name, because the flag lifts both.
    expect(
      checkContextLimit(
        { kind: "set", tokens: 20_000, override: false },
        { defaultWindow: 200_000 },
      ),
    ).toEqual({ kind: "refused", refusal: { kind: "below-minimum", tokens: 20_000 } });
  });

  it("resets to the model's default", () => {
    expect(
      checkContextLimit({ kind: "reset", override: false }, { defaultWindow: 200_000 }),
    ).toEqual({ kind: "applied", tokens: 200_000, reset: true, override: false });
  });

  it("refuses a reset when no default is known", () => {
    // Both with and without the flag: the flag lifts ceilings, it does not invent
    // a window, and a reset to a number nobody can name is a write nobody asked
    // for.
    expect(checkContextLimit({ kind: "reset", override: false }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "no-default-window" },
    });
    expect(checkContextLimit({ kind: "reset", override: true }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "no-default-window" },
    });
  });

  it("passes a grammar refusal through unchanged", () => {
    expect(checkContextLimit({ kind: "invalid-value", raw: "lots" }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "invalid-value", raw: "lots" },
    });
    expect(checkContextLimit({ kind: "too-many-values" }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "too-many-values" },
    });
    expect(checkContextLimit({ kind: "unknown-option", option: "--force" }, {})).toEqual({
      kind: "refused",
      refusal: { kind: "unknown-option", option: "--force" },
    });
  });
});

describe("the context commands as the reader types them", () => {
  it("reads the two hyphenated names", () => {
    expectReading("/context-limit", { kind: "command", name: "context-limit" });
    expectReading("/context-limit 200k", {
      kind: "command",
      name: "context-limit",
      params: ["200k"],
    });
    expectReading("/context-pending", { kind: "command", name: "context-pending" });
    expectReading("/context-pending full", {
      kind: "command",
      name: "context-pending",
      params: ["full"],
    });
  });

  it("routes the engine interface's own spelling to the same row", () => {
    // One row and one sentence in the menu, two accepted spellings: the word the
    // menu offers and the word the engine's documentation uses.
    expectReading("/context limit 200k --override", {
      kind: "command",
      name: "context-limit",
      params: ["200k", "--override"],
    });
    expectReading("/context limit", { kind: "command", name: "context-limit" });
    expectReading("/context pending", { kind: "command", name: "context-pending" });
  });

  it("leaves a word that names no command with the command it followed", () => {
    // `/context` takes no arguments, so this is the grammar's refusal and not a
    // silent send: the draft stays, and the reader is told to drop the words.
    expectReading("/context page", {
      kind: "invalid-params",
      name: "context",
      params: ["page"],
    });
    expectReading("/context limits", {
      kind: "invalid-params",
      name: "context",
      params: ["limits"],
    });
  });

  it("leaves the two rows local, so no advertisement can hide them", () => {
    expectReading("/context-limit", { kind: "command", name: "context-limit" }, WITHOUT_RELOAD);
    expectReading("/context-pending", { kind: "command", name: "context-pending" }, WITHOUT_RELOAD);
  });

  it("offers both in the menu, and narrows by prefix", () => {
    const all = availableCommands(NO_STATUS).map((row) => row.name);

    expect(all).toContain("context-limit");
    expect(all).toContain("context-pending");
    expect(matchCommands("/context-l", NO_STATUS).map((row) => row.name)).toEqual([
      "context-limit",
    ]);
    expect(matchCommands("/context-p", NO_STATUS).map((row) => row.name)).toEqual([
      "context-pending",
    ]);
    expect(matchCommands("/c", NO_STATUS).map((row) => row.name)).toEqual([
      "compact",
      "context",
      "context-limit",
      "context-pending",
    ]);
  });

  it("opens no page, because neither command is a destination", () => {
    expect(pageTargetOf("context-limit")).toBeNull();
    expect(pageTargetOf("context-pending")).toBeNull();
  });
});
