/**
 * The dream page's host entry: from the conversation the window is on to the
 * shared dream page.
 *
 * Why this is a module and not a line in the command table
 *   Opening the dream page is three decisions that have to be made together:
 *   which Agent, which conversation and which engine home the reader is in;
 *   whether that place is one the shell has confirmed; and what to do when it
 *   is not. A command handler that reached for the panel opener directly would
 *   answer the first question itself, so the command palette, a keybinding and a
 *   later link would each have their own answer. This module asks the workspace
 *   scope that already owns the current Agent and conversation, and hands the
 *   answer to the existing page opener.
 *
 * Why the scope is read and never re-derived
 *   The workspace scope decides which conversation is current: the live
 *   connection, the selected Agent, and the confirmed binding of the front
 *   conversation tab. That rule already exists and this module calls it, so
 *   there is no second opinion about "where the reader is". The other facts are
 *   read only to explain a refusal: a reader who is told "dream is unavailable"
 *   is not told whether the engine, the home, the Agent or the tab is missing,
 *   and the four are fixed differently. None of them changes the decision.
 *
 * Why a missing fact is a result and not an exception
 *   The entry is reachable from a cold window, from a disconnected engine and
 *   from a tab that belongs to another home. Every one of those has to answer
 *   with the truth rather than with a dream page over an Agent it cannot name:
 *   the page owns the dream status, the per-Agent settings, the note queue and a
 *   manual run, and opened with no scope it would read "no run recorded" and an
 *   empty queue for a place nobody confirmed -- and queue a note for the wrong
 *   Agent. The caller receives the machine code and one diagnostic sentence, and
 *   it decides how to say it; this module prints no user-facing text.
 *
 * Why opening twice is a reveal
 *   The page has no instance rule here, and the panel host opens a page with no
 *   instance rule once: a second open at the same params reveals the tab that is
 *   already there. This module therefore has to ensure the second request names
 *   the same instance -- it passes no column, no split marker and no minted id --
 *   and the reveal follows from the existing open rule rather than from a
 *   remembered flag here that a reload would lose. A second open at a different
 *   conversation is the same one tab re-filled with the new scope, because a
 *   status and a note queue read for the old Agent must not stay on screen under
 *   the new one.
 *
 * What this module deliberately does not do
 *   Neither the dream state nor its data plane lives here: the page owns the
 *   status read, the settings save, the note queue and the confirmation of a
 *   manual run. This entry only opens one page at one confirmed place, so it
 *   never reads dream state, never writes a setting, never queues or removes a
 *   note and never starts a run. It also registers no command and draws no
 *   picker: binding the command id is the composition root's job.
 */

import type { PageId } from "@haruyuki/ui";

import { canonicalHomeKey } from "./settings-first-tier.js";
import type { ShellLog } from "./log.js";

/** The dream page, as the page catalogue spells it. */
const DREAM_PAGE_ID: PageId = "dream";

/**
 * One confirmed place in one engine: the Agent, its home and the conversation.
 *
 * The three travel together because they are one fact. A conversation id alone
 * exists in every Agent and the same Agent id can exist in two homes, so a
 * caller that supplied two of the three would be naming something nobody
 * confirmed.
 */
export interface DreamEntryScope {
  /** The engine home the conversation belongs to, as the scope reported it. */
  readonly home: string;
  /** The Agent the conversation belongs to. */
  readonly agentId: string;
  /** The conversation the reader is looking at. */
  readonly conversationId: string;
}

/**
 * The live connection, narrowed to the two members the entry checks.
 *
 * Structural so the controller's own connection value satisfies it without a
 * second spelling; `phase` is compared only with `"connected"`, and `home` is
 * compared only for emptiness and against a scope's home.
 */
export interface DreamEntryConnection {
  /** The canonical home the running child serves, or `""` before one is chosen. */
  readonly home: string;
  /** The shell's connection phase. */
  readonly phase: string;
}

/**
 * The narrow slice of the existing controller and workspace scope this entry
 * reads.
 *
 * Every member is the existing answer to one existing question. {@link focused}
 * is the decision: it is the workspace scope's own "which conversation is the
 * window in", which checks the connection, the selected Agent and the front
 * tab's confirmed binding. The other three are read only to name why that
 * answer is `null`, so wiring this in production is a line per member and no
 * new scope state is invented.
 */
export interface DreamEntryController {
  /**
   * The workspace scope's decision, or `null` when it cannot confirm one.
   *
   * This is the single authority: a non-null answer is opened as it stands, and
   * the remaining members only explain the `null` case.
   */
  focused(): DreamEntryScope | null;
  /** The live connection: the served home and the phase. */
  connection(): DreamEntryConnection;
  /** The Agent the workspace scope currently names, or `null` before one is chosen. */
  selectedAgent(): string | null;
  /** The front conversation tab's confirmed binding, or `null` when none is in front. */
  activeConversation(): DreamEntryScope | null;
}

/**
 * Why the entry cannot open the dream page right now.
 *
 * The vocabulary is the set of facts that can be missing, kept apart because
 * they are fixed differently: an engine is connected or started, a home is
 * chosen, an Agent is selected, a conversation tab is opened, and a window whose
 * two halves disagree is a stale state that a re-read settles. Collapsing them
 * into one "unavailable" would make the reader reconnect an engine that is
 * running.
 */
export type DreamEntryUnavailableCode =
  /** No engine is connected, so no dream state can be read. */
  | "NO_ENGINE"
  /** No engine home is served yet, or the front tab belongs to another one. */
  | "NO_HOME"
  /** The window has not settled on an Agent. */
  | "NO_AGENT"
  /** No confirmed conversation tab is in front. */
  | "NO_CONVERSATION"
  /**
   * Every fact is present but the window still has no confirmed scope: its
   * selected Agent and the front conversation disagree, or the scope has not
   * settled yet.
   */
  | "SCOPE_UNSETTLED";

/**
 * What one call to the entry did.
 *
 * `opened` carries the scope that was handed to the page, so a caller can state
 * which Agent's dream state is on screen without reading the panel back.
 * `unavailable` states the missing fact; its `detail` is a diagnostic sentence
 * for the log, never the sentence a user is shown. `failed` is the two states
 * this module cannot turn into a scope at all: a scope reader that threw, and
 * an opener that threw.
 */
export type DreamEntryOutcome =
  | {
      readonly kind: "opened";
      /** The page that was opened: always the shared dream page. */
      readonly page: "dream";
      /** The confirmed scope the page was opened at. */
      readonly scope: DreamEntryScope;
    }
  | {
      readonly kind: "unavailable";
      readonly code: DreamEntryUnavailableCode;
      /** English diagnostic detail; the caller owns the sentence a user sees. */
      readonly detail: string;
    }
  | {
      readonly kind: "failed";
      readonly code: DreamEntryFailureCode;
    };

/** The two ways the entry itself can fail to produce a page. */
export type DreamEntryFailureCode =
  /** The injected scope reader threw; nothing was opened. */
  | "SCOPE_UNREADABLE"
  /** The existing page opener threw; the host refused the page. */
  | "OPEN_FAILED";

/**
 * The existing open-page channel, as the composition root binds it.
 *
 * Deliberately narrow: no column and no instance token, because a request for a
 * page that may exist once must not be able to ask for a second view. Production
 * binds this to the controller's own `open`, which is the same call the page
 * picker and the sidebar row end in.
 */
export type DreamEntryOpener = (pageId: PageId, params: Readonly<Record<string, unknown>>) => void;

/** What the entry needs from the shell that registers it. */
export interface DreamEntryOptions {
  /** The existing controller and workspace scope, narrowed to the four facts. */
  readonly controller: DreamEntryController;
  /** The existing open-page channel. */
  readonly openPage: DreamEntryOpener;
  /** Diagnostic sink; a refusal is logged rather than thrown. */
  readonly log?: ShellLog;
}

/** The handle the entry keeps. */
export interface DreamEntry {
  /**
   * Open the dream page at the window's confirmed conversation, or report why
   * that cannot be done.
   *
   * @returns what the call did
   */
  open(): DreamEntryOutcome;
}

/** One read: the value the injector answered, or the fact that it threw. */
type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

/**
 * Read one fact through its injector, reporting a throw instead of propagating
 * it.
 *
 * The controller and the scope are torn down with the activation, and a command
 * that runs during that teardown must answer rather than throw into the
 * editor's command runner. A `null` value is an answer, so the failure is a
 * separate arm rather than a sentinel value.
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
 * order of the causes a reader can fix, not a second scope rule: each test is
 * one fact being absent. The last two answers are the disagreement state: every
 * fact is present and the scope still refused, either because its two halves
 * disagree or because the scope has not settled.
 *
 * @param facts the connection, the selected Agent and the front tab
 * @returns the code and the diagnostic detail
 */
function explainUnavailable(facts: {
  readonly connection: DreamEntryConnection;
  readonly agent: string | null;
  readonly active: DreamEntryScope | null;
}): { readonly code: DreamEntryUnavailableCode; readonly detail: string } {
  const { connection, agent, active } = facts;

  if (connection.phase !== "connected") {
    return {
      code: "NO_ENGINE",
      detail: "the engine is not connected, so no dream state can be read yet",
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
    return {
      code: "NO_HOME",
      detail: "the conversation tab belongs to another engine home",
    };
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
 * Create the dream page's host entry.
 *
 * @param options the existing scope facts, the open-page channel and the log
 * @returns the handle whose `open` the command and a page link call
 */
export function createDreamEntry(options: DreamEntryOptions): DreamEntry {
  const log = options.log;

  /**
   * Open the page at one confirmed scope through the existing channel.
   *
   * The params are exactly the three confirmed facts. No widener, no note text
   * and no run flag travel here: the page asks for the dream state itself, and
   * this module only names the place it may ask about.
   */
  function openAt(scope: DreamEntryScope): DreamEntryOutcome {
    const params: Readonly<Record<string, unknown>> = {
      home: scope.home,
      agentId: scope.agentId,
      conversationId: scope.conversationId,
    };

    try {
      options.openPage(DREAM_PAGE_ID, params);
    } catch (error) {
      log?.failure("DREAM_ENTRY_OPEN_FAILED", error);

      return { kind: "failed", code: "OPEN_FAILED" };
    }

    log?.event("DREAM_ENTRY_OPENED", { page: DREAM_PAGE_ID });

    return { kind: "opened", page: "dream", scope };
  }

  return {
    open(): DreamEntryOutcome {
      const confirmed = readFact(
        () => options.controller.focused(),
        log,
        "DREAM_ENTRY_SCOPE_FAILED",
      );

      if (!confirmed.ok) return { kind: "failed", code: "SCOPE_UNREADABLE" };

      if (confirmed.value !== null) return openAt(confirmed.value);

      const connection = readFact(
        () => options.controller.connection(),
        log,
        "DREAM_ENTRY_FACTS_FAILED",
      );
      const agent = readFact(
        () => options.controller.selectedAgent(),
        log,
        "DREAM_ENTRY_FACTS_FAILED",
      );
      const active = readFact(
        () => options.controller.activeConversation(),
        log,
        "DREAM_ENTRY_FACTS_FAILED",
      );

      if (!connection.ok || !agent.ok || !active.ok) {
        return { kind: "failed", code: "SCOPE_UNREADABLE" };
      }

      const explanation = explainUnavailable({
        connection: connection.value,
        agent: agent.value,
        active: active.value,
      });

      log?.event("DREAM_ENTRY_UNAVAILABLE", {
        page: DREAM_PAGE_ID,
        reason: explanation.code,
      });

      return { kind: "unavailable", code: explanation.code, detail: explanation.detail };
    },
  };
}
