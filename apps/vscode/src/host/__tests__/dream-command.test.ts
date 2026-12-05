/**
 * The dream command: the sentence each refusal produces, and the page opener
 * the successful call reaches.
 *
 * The editor is not launched. The handler is built by `createDreamCommand` and
 * driven over a fake controller, because which Agent and conversation the window
 * is on is the entry's own decision -- the refusals it produces and the page it
 * opens are what this file pins. Registration of the command id belongs to the
 * composition root and is checked where that root is tested.
 */

import { describe, expect, it } from "vitest";

import type { PageId } from "@haruyuki/ui";

import { DREAM_REFUSAL_NOTICES, createDreamCommand } from "../dream-command.js";
import type {
  DreamEntryConnection,
  DreamEntryController,
  DreamEntryScope,
} from "../dream-entry.js";
import type { ShellLog } from "../log.js";
import { canonicalHomeKey } from "../settings-first-tier.js";

const HOME = "J:\\\\engine-home";
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-grace";
const CONVERSATION = "conv-1";

/** The confirmed scope a healthy window opens. */
const SCOPE: DreamEntryScope = { home: HOME, agentId: AGENT, conversationId: CONVERSATION };

/** The connected engine that serves the canonical spelling of {@link HOME}. */
const CONNECTED: DreamEntryConnection = { home: canonicalHomeKey(HOME), phase: "connected" };

/** Every code the notice table has to answer. */
const REFUSAL_CODES = [
  "NO_ENGINE",
  "NO_HOME",
  "NO_AGENT",
  "NO_CONVERSATION",
  "SCOPE_UNSETTLED",
  "SCOPE_UNREADABLE",
  "OPEN_FAILED",
] as const satisfies readonly (keyof typeof DREAM_REFUSAL_NOTICES)[];

/** A log that keeps the codes a case asserts on. */
function recordingLog(): ShellLog & { readonly codes: string[] } {
  const codes: string[] = [];

  return {
    codes,
    write: () => undefined,
    event: (code) => {
      codes.push(code);
    },
    failure: (code) => {
      codes.push(code);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** The facts a fake controller answers; an absent member takes the healthy value. */
interface Facts {
  readonly focused?: DreamEntryScope | null;
  readonly focusedThrows?: boolean;
  readonly connection?: DreamEntryConnection;
  readonly agent?: string | null;
  readonly active?: DreamEntryScope | null;
}

/** Build the narrow controller slice over fixed facts. */
function controllerOf(facts: Facts = {}): DreamEntryController {
  const connection = facts.connection ?? CONNECTED;
  const agent = facts.agent === undefined ? AGENT : facts.agent;
  const active = facts.active === undefined ? SCOPE : facts.active;

  return {
    focused(): DreamEntryScope | null {
      if (facts.focusedThrows === true) throw new Error("the workspace scope is gone");

      return facts.focused === undefined ? SCOPE : facts.focused;
    },
    connection(): DreamEntryConnection {
      return connection;
    },
    selectedAgent(): string | null {
      return agent;
    },
    activeConversation(): DreamEntryScope | null {
      return active;
    },
  };
}

/** One request the page opener carried. */
interface Asked {
  readonly pageId: PageId;
  readonly params: Readonly<Record<string, unknown>>;
}

/** One refusal case: the facts, the code they must produce and the sentence. */
type RefusalCase = {
  readonly facts: Facts;
  readonly code: keyof typeof DREAM_REFUSAL_NOTICES;
};

describe("createDreamCommand", () => {
  /** Run the handler over one set of facts and report what the reader saw. */
  function run(
    facts: Facts,
    opener?: (pageId: PageId, params: Readonly<Record<string, unknown>>) => void,
  ): { readonly asked: Asked[]; readonly notices: string[]; readonly codes: string[] } {
    const asked: Asked[] = [];
    const notices: string[] = [];
    const log = recordingLog();

    const handler = createDreamCommand(
      controllerOf(facts),
      (pageId, params) => {
        asked.push({ pageId, params });

        opener?.(pageId, params);
      },
      (message) => {
        notices.push(message);
      },
      log,
    );

    handler();

    return { asked, notices, codes: log.codes };
  }

  it("names each missing fact with its own sentence and opens nothing", () => {
    const cases: readonly RefusalCase[] = [
      // The window is in no conversation, so the scope reader answers `null` and
      // each narrower fact explains it.
      { facts: { focused: null, connection: { home: "", phase: "idle" } }, code: "NO_ENGINE" },
      { facts: { focused: null, connection: { home: "", phase: "connected" } }, code: "NO_HOME" },
      {
        facts: {
          focused: null,
          connection: { home: canonicalHomeKey(HOME), phase: "connected" },
          active: { ...SCOPE, home: "J:\\\\other-home" },
        },
        code: "NO_HOME",
      },
      { facts: { focused: null, agent: null }, code: "NO_AGENT" },
      { facts: { focused: null, active: null }, code: "NO_CONVERSATION" },
      {
        facts: { focused: null, active: { ...SCOPE, agentId: OTHER_AGENT } },
        code: "SCOPE_UNSETTLED",
      },
      { facts: { focusedThrows: true }, code: "SCOPE_UNREADABLE" },
    ];

    for (const { facts, code } of cases) {
      const result = run(facts);

      expect(result.asked, code).toEqual([]);
      expect(result.notices, code).toEqual([DREAM_REFUSAL_NOTICES[code]]);
    }
  });

  it("reports an opener that threw as a failure, with its own sentence", () => {
    const result = run({}, () => {
      throw new Error("the panel host refused the page");
    });

    expect(result.asked).toHaveLength(1);
    expect(result.notices).toEqual([DREAM_REFUSAL_NOTICES.OPEN_FAILED]);
    expect(result.codes).toContain("DREAM_COMMAND_REFUSED");
  });

  it("hands the confirmed Agent and conversation to the page opener", () => {
    const result = run({});

    expect(result.asked).toEqual([
      { pageId: "dream", params: { home: HOME, agentId: AGENT, conversationId: CONVERSATION } },
    ]);
    // The successful path says nothing: the page itself is the answer, so a
    // notice here would be a second voice about the same click.
    expect(result.notices).toEqual([]);
    expect(result.codes).not.toContain("DREAM_COMMAND_REFUSED");
  });

  it("keeps one distinct sentence per refusal code", () => {
    const sentences = Object.values(DREAM_REFUSAL_NOTICES);

    // A code mapped to another code's sentence would tell the reader to fix the
    // wrong thing, which is worse than saying nothing.
    expect(new Set(sentences).size).toBe(sentences.length);
    expect(sentences.every((sentence) => sentence.length > 0)).toBe(true);
  });

  it("answers exactly the codes the entry can refuse with", () => {
    // The table is declared `satisfies Record<DreamRefusalCode, string>`, so
    // dropping a sentence fails the compile; this pins the other direction, so a
    // sentence cannot exist for a code nobody can produce either.
    expect(Object.keys(DREAM_REFUSAL_NOTICES).sort()).toEqual([...REFUSAL_CODES].sort());
  });
});
