/**
 * The schedule, memory and topics commands: the sentence each refusal produces,
 * and the page opener the successful call reaches.
 *
 * The editor is not launched. Each handler is built by its own factory and
 * driven over one fake controller, because which Agent and conversation the
 * window is on is the entry's own decision -- the refusals it produces and the
 * page it opens are what this file pins. Registration of the three command ids
 * belongs to the composition root and is checked where that root is tested.
 *
 * The three commands are the same behavior over three pages, so one table runs
 * the same cases for all of them. That is deliberate: a sentence that exists for
 * one page and not another, or a page opened without the confirmed triple, is
 * exactly the drift this file exists to catch.
 */

import { describe, expect, it } from "vitest";

import type { PageId } from "@haruyuki/ui";

import { createMemoryCommand, MEMORY_REFUSAL_NOTICES } from "../memory-command.js";
import { createScheduleCommand, SCHEDULE_REFUSAL_NOTICES } from "../schedule-command.js";
import type {
  ScheduleEntryConnection,
  ScheduleEntryController,
  ScheduleEntryScope,
} from "../schedule-entry.js";
import type { ShellLog } from "../log.js";
import { canonicalHomeKey } from "../settings-first-tier.js";
import { createTopicsCommand, TOPICS_REFUSAL_NOTICES } from "../topics-command.js";

const HOME = "J:\\engine-home";
const OTHER_HOME = "J:\\other-home";
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-grace";
const CONVERSATION = "conv-1";

/** The confirmed scope a healthy window opens. */
const SCOPE: ScheduleEntryScope = { home: HOME, agentId: AGENT, conversationId: CONVERSATION };

/** The connected engine that serves the canonical spelling of {@link HOME}. */
const CONNECTED: ScheduleEntryConnection = { home: canonicalHomeKey(HOME), phase: "connected" };

/** One page opener, as the activity hands it to a command. */
type Opener = (pageId: PageId, params: Readonly<Record<string, unknown>>) => void;

/** The handler contract every command factory returns. */
type Handler = () => void;

/** One command under test: its page, its sentences and its factory. */
interface CommandCase {
  /** The page the successful call opens. */
  readonly pageId: PageId;
  /** The sentence table the refusal cases assert against. */
  readonly notices: Readonly<Record<string, string>>;
  /** The log line one refusal is reported under. */
  readonly logCode: string;
  /** The factory, narrowed to the controller shape all three entries share. */
  readonly create: (
    controller: ScheduleEntryController,
    openPage: Opener,
    notify: (message: string) => void,
    log: ShellLog,
  ) => Handler;
}

/** Every code the three notice tables have to answer. */
const REFUSAL_CODES = [
  "NO_ENGINE",
  "NO_HOME",
  "NO_AGENT",
  "NO_CONVERSATION",
  "SCOPE_UNSETTLED",
  "SCOPE_UNREADABLE",
  "OPEN_FAILED",
] as const;

/** The three commands, in registration order. */
const COMMANDS: readonly CommandCase[] = [
  {
    pageId: "schedule",
    notices: SCHEDULE_REFUSAL_NOTICES,
    logCode: "SCHEDULE_COMMAND_REFUSED",
    create: createScheduleCommand,
  },
  {
    pageId: "memory",
    notices: MEMORY_REFUSAL_NOTICES,
    logCode: "MEMORY_COMMAND_REFUSED",
    create: createMemoryCommand,
  },
  {
    pageId: "topics",
    notices: TOPICS_REFUSAL_NOTICES,
    logCode: "TOPICS_COMMAND_REFUSED",
    create: createTopicsCommand,
  },
];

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
  readonly focused?: ScheduleEntryScope | null;
  readonly focusedThrows?: boolean;
  readonly connection?: ScheduleEntryConnection;
  readonly agent?: string | null;
  readonly active?: ScheduleEntryScope | null;
}

/** Build the narrow controller slice over fixed facts. */
function controllerOf(facts: Facts = {}): ScheduleEntryController {
  const connection = facts.connection ?? CONNECTED;
  const agent = facts.agent === undefined ? AGENT : facts.agent;
  const active = facts.active === undefined ? SCOPE : facts.active;

  return {
    focused(): ScheduleEntryScope | null {
      if (facts.focusedThrows === true) throw new Error("the workspace scope is gone");

      return facts.focused === undefined ? SCOPE : facts.focused;
    },
    connection(): ScheduleEntryConnection {
      return connection;
    },
    selectedAgent(): string | null {
      return agent;
    },
    activeConversation(): ScheduleEntryScope | null {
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
  readonly code: (typeof REFUSAL_CODES)[number];
};

/** The refusal cases, identical for every page because the entries are. */
const REFUSALS: readonly RefusalCase[] = [
  // The window is in no conversation, so the scope reader answers `null` and
  // each narrower fact explains it.
  { facts: { focused: null, connection: { home: "", phase: "idle" } }, code: "NO_ENGINE" },
  { facts: { focused: null, connection: { home: "", phase: "connected" } }, code: "NO_HOME" },
  {
    facts: {
      focused: null,
      connection: { home: canonicalHomeKey(HOME), phase: "connected" },
      active: { ...SCOPE, home: OTHER_HOME },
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

for (const command of COMMANDS) {
  describe(`the ${command.pageId} command`, () => {
    /** Run the handler over one set of facts and report what the reader saw. */
    function run(
      facts: Facts,
      opener?: Opener,
    ): { readonly asked: Asked[]; readonly notices: string[]; readonly codes: string[] } {
      const asked: Asked[] = [];
      const notices: string[] = [];
      const log = recordingLog();

      const handler = command.create(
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
      for (const { facts, code } of REFUSALS) {
        const result = run(facts);

        expect(result.asked, code).toEqual([]);
        expect(result.notices, code).toEqual([command.notices[code]]);
      }
    });

    it("reports an opener that threw as a failure, with its own sentence", () => {
      const result = run({}, () => {
        throw new Error("the panel host refused the page");
      });

      expect(result.asked).toHaveLength(1);
      expect(result.notices).toEqual([command.notices.OPEN_FAILED]);
      expect(result.codes).toContain(command.logCode);
    });

    it("hands the confirmed Agent and conversation to the page opener", () => {
      const result = run({});

      expect(result.asked).toEqual([
        {
          pageId: command.pageId,
          params: { home: HOME, agentId: AGENT, conversationId: CONVERSATION },
        },
      ]);
      // The successful path says nothing: the page itself is the answer, so a
      // notice here would be a second voice about the same click.
      expect(result.notices).toEqual([]);
      expect(result.codes).not.toContain(command.logCode);
    });

    it("keeps one distinct sentence per refusal code", () => {
      const sentences = Object.values(command.notices);

      // A code mapped to another code's sentence would tell the reader to fix the
      // wrong thing, which is worse than saying nothing.
      expect(new Set(sentences).size).toBe(sentences.length);
      expect(sentences.every((sentence) => sentence.length > 0)).toBe(true);
    });

    it("answers exactly the codes the entry can refuse with", () => {
      // The tables are declared `satisfies Record<…, string>`, so dropping a
      // sentence fails the compile; this pins the other direction, so a sentence
      // cannot exist for a code nobody can produce either.
      expect(Object.keys(command.notices).sort()).toEqual([...REFUSAL_CODES].sort());
    });
  });
}
