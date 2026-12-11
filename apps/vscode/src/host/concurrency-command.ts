/**
 * The concurrent-work command: one confirmed conversation's queue and run list.
 *
 * ## Why this is a module and not a line in the activation
 *
 * Opening this page is three decisions that have to be made together: which
 * Agent, which conversation and which engine home the reader is in; whether that
 * place is one the shell has confirmed; and what to say when it is not. The
 * activation is a composition root with a line budget, and a refusal is one
 * sentence per missing fact -- the kind of table that grows. So the decision and
 * the sentences live here, and the registration itself is the table next door's.
 *
 * ## Why the scope is read and never re-derived
 *
 * The workspace scope decides which conversation is current: the live
 * connection, the selected Agent and the confirmed binding of the front
 * conversation tab. This module asks that one authority and hands its answer to
 * the existing page opener, so the palette entry cannot disagree with the
 * sidebar about what the window is showing. The other facts are read only to
 * explain a refusal, because a reader told "the page is unavailable" is not told
 * whether the engine, the home, the Agent or the tab is missing -- and each of
 * the four is fixed differently.
 *
 * ## Why this page is opened only at a confirmed place
 *
 * The page's one write removes a queued turn from the conversation it draws, and
 * its two readings are that conversation's. Opened over a scope nobody confirmed,
 * it would draw an empty queue and an empty run list over an engine it cannot
 * read, which reads as "nothing is waiting" rather than as "connect the engine
 * first". A refusal is therefore a value, never an exception: a cold window, a
 * disconnected engine and a tab belonging to another home all answer with the
 * truth.
 *
 * ## Why a refusal is a sentence rather than the scope's own detail
 *
 * The scope answers with a machine code and one English diagnostic line meant
 * for the log. The sentence a reader can act on is editor chrome, like the other
 * command explanations in this shell, so it is built here where the shell
 * speaks. The table is exhaustive over the codes, so a new refusal code cannot
 * be added without someone deciding what to tell the reader.
 */

import type { PageId } from "@haruyuki/ui";

import type { ShellLog } from "./log.js";
import { canonicalHomeKey } from "./settings-first-tier.js";

/** The page this command opens, as the page catalogue spells it. */
const CONCURRENCY_PAGE_ID: PageId = "concurrency";

/** One confirmed place in one engine: the Agent, its home and the conversation. */
export interface ConcurrencyScope {
  /** The engine home the conversation belongs to, as the scope reported it. */
  readonly home: string;
  /** The Agent the conversation belongs to. */
  readonly agentId: string;
  /** The conversation the reader is looking at. */
  readonly conversationId: string;
}

/** The live connection, narrowed to the two members this command checks. */
export interface ConcurrencyConnection {
  /** The canonical home the running child serves, or `""` before one is chosen. */
  readonly home: string;
  /** The shell's connection phase. */
  readonly phase: string;
}

/**
 * The four scope readers this command asks.
 *
 * Structural, not a new scope rule: the workspace scope's own answer is the only
 * decision, and the other three members only explain a `null`.
 */
export interface ConcurrencyScopeReader {
  /** The workspace scope's decision, or `null` when it cannot confirm one. */
  focused(): ConcurrencyScope | null;
  /** The live connection: the served home and the phase. */
  connection(): ConcurrencyConnection;
  /** The Agent the workspace scope currently names, or `null`. */
  selectedAgent(): string | null;
  /** The front conversation tab's confirmed binding, or `null` when none is in front. */
  activeConversation(): ConcurrencyScope | null;
}

/** The existing open-page channel, as the composition root binds it. */
export type ConcurrencyPageOpener = (
  pageId: PageId,
  params: Readonly<Record<string, unknown>>,
) => void;

/**
 * Why the page cannot be opened right now.
 *
 * The vocabulary is the set of facts that can be missing, kept apart because
 * they are fixed differently: an engine is connected or started, a home is
 * chosen, an Agent is selected, a conversation tab is opened -- and a window
 * whose two halves disagree is a stale state that a re-read settles.
 */
export type ConcurrencyRefusalCode =
  | "NO_ENGINE"
  | "NO_HOME"
  | "NO_AGENT"
  | "NO_CONVERSATION"
  | "SCOPE_UNSETTLED"
  | "SCOPE_UNREADABLE"
  | "OPEN_FAILED";

/**
 * The sentence a reader is shown for each refusal.
 *
 * One copy, exhaustive over the codes, so a code cannot be reported two ways.
 */
export const CONCURRENCY_REFUSAL_NOTICES = Object.freeze({
  NO_ENGINE: "Concurrent work needs the Haruyuki engine. Connect it, then run the command again.",
  NO_HOME:
    "Concurrent work needs an engine home: none is served yet, or the conversation in front belongs to another one.",
  NO_AGENT:
    "Concurrent work needs an Agent. Choose one in the workspace view, then run the command again.",
  NO_CONVERSATION:
    "Concurrent work needs a conversation tab in front. Open one, then run the command again.",
  SCOPE_UNSETTLED:
    "The window has not settled on one Agent and conversation yet. Try again shortly.",
  SCOPE_UNREADABLE:
    "Haruyuki could not read which conversation this window is on, so nothing was opened.",
  OPEN_FAILED:
    "The concurrent-work page could not be opened. See the Haruyuki output channel for details.",
} satisfies Record<ConcurrencyRefusalCode, string>);

/** One read: the value the injector answered, or the fact that it threw. */
type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/**
 * Read one fact through its injector, reporting a throw instead of propagating
 * it: a command that runs during the activation's teardown must answer rather
 * than throw into the editor's command runner.
 *
 * @param read the injected reader
 * @param log the diagnostic sink, when the caller has one
 * @param code the log line one failure is reported under
 * @returns the value, or the failure arm
 */
function readFact<T>(read: () => T, log: ShellLog | undefined, code: string): Read<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    log?.failure(code, error);

    return { ok: false };
  }
}

/**
 * Name why the scope reader answered `null`, using the narrower facts.
 *
 * Called only after the decision was made, so the order of the checks is the
 * order of the causes a reader can fix, not a second scope rule.
 *
 * @param facts the connection, the selected Agent and the front tab
 * @returns the refusal code and one diagnostic detail for the log
 */
function explainUnavailable(facts: {
  readonly connection: ConcurrencyConnection;
  readonly agent: string | null;
  readonly active: ConcurrencyScope | null;
}): { readonly code: ConcurrencyRefusalCode; readonly detail: string } {
  const { connection, agent, active } = facts;

  if (connection.phase !== "connected") {
    return {
      code: "NO_ENGINE",
      detail: "the engine is not connected, so no queue or run list can be read yet",
    };
  }

  if (connection.home === "") {
    return { code: "NO_HOME", detail: "the engine is not serving a home yet" };
  }

  if (agent === null) {
    return { code: "NO_AGENT", detail: "the window has not selected an agent yet" };
  }

  if (active === null) {
    return { code: "NO_CONVERSATION", detail: "no confirmed conversation tab is in front" };
  }

  if (connection.home !== canonicalHomeKey(active.home)) {
    return { code: "NO_HOME", detail: "the conversation tab belongs to another engine home" };
  }

  if (agent !== active.agentId) {
    return {
      code: "SCOPE_UNSETTLED",
      detail: "the window's agent and the conversation in front do not agree",
    };
  }

  return {
    code: "SCOPE_UNSETTLED",
    detail: "the workspace scope could not be confirmed right now",
  };
}

/**
 * Build the handler behind the concurrent-work command.
 *
 * @param reader the four existing scope readers
 * @param openPage the existing open-page channel
 * @param notify show one sentence to the reader
 * @param log diagnostic sink; a refusal is a line, never a thrown error
 * @returns the command handler
 */
export function createConcurrencyCommand(
  reader: ConcurrencyScopeReader,
  openPage: ConcurrencyPageOpener,
  notify: (message: string) => void,
  log?: ShellLog,
): () => void {
  /**
   * Open the page at one confirmed place through the existing channel.
   *
   * @param scope the confirmed place
   * @returns whether the opener accepted it
   */
  function openAt(scope: ConcurrencyScope): boolean {
    const params: Readonly<Record<string, unknown>> = {
      home: scope.home,
      agentId: scope.agentId,
      conversationId: scope.conversationId,
    };

    try {
      openPage(CONCURRENCY_PAGE_ID, params);
    } catch (error) {
      log?.failure("CONCURRENCY_COMMAND_OPEN_FAILED", error);

      return false;
    }

    log?.event("CONCURRENCY_COMMAND_OPENED", { page: CONCURRENCY_PAGE_ID });

    return true;
  }

  /**
   * Decide, then open or explain.
   *
   * @returns the refusal to report, or `null` when the page opened
   */
  function attempt(): ConcurrencyRefusalCode | null {
    const confirmed = readFact(() => reader.focused(), log, "CONCURRENCY_COMMAND_SCOPE_FAILED");

    if (!confirmed.ok) return "SCOPE_UNREADABLE";

    if (confirmed.value !== null) {
      return openAt(confirmed.value) ? null : "OPEN_FAILED";
    }

    const connection = readFact(() => reader.connection(), log, "CONCURRENCY_COMMAND_FACTS_FAILED");
    const agent = readFact(() => reader.selectedAgent(), log, "CONCURRENCY_COMMAND_FACTS_FAILED");
    const active = readFact(
      () => reader.activeConversation(),
      log,
      "CONCURRENCY_COMMAND_FACTS_FAILED",
    );

    if (!connection.ok || !agent.ok || !active.ok) return "SCOPE_UNREADABLE";

    const explanation = explainUnavailable({
      connection: connection.value,
      agent: agent.value,
      active: active.value,
    });

    log?.event("CONCURRENCY_COMMAND_UNAVAILABLE", { reason: explanation.code });

    return explanation.code;
  }

  return () => {
    const refusal = attempt();

    if (refusal === null) return;

    notify(CONCURRENCY_REFUSAL_NOTICES[refusal]);
  };
}
