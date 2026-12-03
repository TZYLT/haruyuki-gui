/**
 * One workspace action, submitted once even when two panels ask for it.
 *
 * Why a fence between the page and the command
 *   Two documents can show one conversation, and each has its own buttons. Two
 *   presses of "stop", two answers to the same approval request, or a compaction
 *   step repeated in the second panel are the same action asked twice. The
 *   engine does not accept the same stop or the same approval twice, and a
 *   second submission is a visible failure with no new information. This module
 *   decides which press is the submission and which one joins it, before any
 *   command is issued -- refusing afterwards would already have sent it.
 *
 * Why the key names the activation and the target
 *   The engine's ids are only unique inside one home, and a restart moves the
 *   child that owns the request. An action belongs to `{home, generation, agent,
 *   conversation, kind, subject}`, where the subject separates two different
 *   approval requests or two compaction steps from each other: a fence keyed by
 *   conversation alone would fuse actions that merely share a tab.
 *
 * Why the send callback receives the claimed target rather than reading it
 *   The caller's page may move to another conversation between the press and the
 *   retry. The target is captured when the claim is made and handed to the
 *   submission, so a retry after a refusal cannot silently answer a request that
 *   belongs to a different conversation. This module has no notion of "the
 *   active conversation" to consult.
 *
 * Why a failed action is not remembered
 *   A refused or thrown command may succeed on the next press: the engine may
 *   have been restarting, the request may still be waiting. The claim is dropped
 *   when the submission ends in either arm, which lets the next press retry --
 *   with the target *it* names, never a replaced one.
 */

import type { ConversationTarget } from "@haruyuki/core";

/** The three action families two panels can race on. */
export type WorkspaceActionKind = "approval" | "stop" | "compaction";

/** One engine activation, as the assembly reports it. */
export interface WorkspaceActionScope {
  /** The canonical home the child serves. */
  readonly home: string;
  /** Which child start this is. */
  readonly generation: number;
}

/** The conversation one action is aimed at, with the activation captured. */
export interface WorkspaceActionTarget extends ConversationTarget {
  /** The home the conversation belongs to, captured at claim time. */
  readonly home: string;
}

/** What one panel asks the fence to submit. */
export interface WorkspaceActionRequest {
  /** The action family; two families never dedupe each other. */
  readonly kind: WorkspaceActionKind;
  /** The panel instance asking; opaque to this module, never parsed. */
  readonly instanceId: string;
  /** The conversation this panel is showing. */
  readonly target: ConversationTarget;
  /**
   * What separates two actions of one family on one conversation.
   *
   * An approval names the request it answers; a compaction step names the
   * operation and the handle it spends; a stop needs none.
   */
  readonly subject?: string;
}

/** What the submission itself reports. */
export type WorkspaceActionReply =
  { readonly state: "submitted" } | { readonly state: "refused"; readonly code: string };

/** What the caller learns, whether it submitted or joined. */
export interface WorkspaceActionResult {
  /**
   * `submitted` means the engine accepted the one submission; `refused` means it
   * said no and a later press may retry; `stale` means the activation moved
   * while the action was in flight and its answer is not this page's to show.
   */
  readonly state: "submitted" | "refused" | "stale";
  /** The panel instance whose submission this result describes. */
  readonly owner: string;
  /** Whether this caller joined a submission another instance had started. */
  readonly joined: boolean;
  /** The conversation the action was aimed at, captured at claim time. */
  readonly target: WorkspaceActionTarget;
  /** The engine's refusal code, only when `state` is `refused`. */
  readonly code?: string;
}

/** The fence the panel links and the assembly share. */
export interface WorkspaceActionFence {
  /**
   * Submit one action, or join the submission already in flight.
   *
   * The callback runs exactly once per in-flight action and only for the
   * claiming instance. Every joined caller receives the same result.
   *
   * @param request the action and the panel asking for it
   * @param send the submission, handed the captured target
   * @returns the result for this caller
   */
  submit(
    request: WorkspaceActionRequest,
    send: (target: WorkspaceActionTarget) => Promise<WorkspaceActionReply>,
  ): Promise<WorkspaceActionResult>;

  /** How many actions are in flight right now; diagnostics and tests. */
  readonly pending: number;
}

/** One submission and everyone waiting on it. */
interface Flight {
  readonly key: string;
  readonly scope: WorkspaceActionScope;
  readonly target: WorkspaceActionTarget;
  readonly owner: string;
  readonly waiters: {
    readonly resolve: (result: WorkspaceActionResult) => void;
    readonly joined: boolean;
  }[];
  retired: boolean;
}

/** The legacy activation: one home and one child, for an assembly without one. */
const LEGACY_SCOPE: WorkspaceActionScope = { home: "", generation: 0 };

/**
 * Build one fence for the whole window.
 *
 * @param options the activation source and the diagnostic sink
 * @returns the fence the action paths press
 */
export function createWorkspaceActionFence(
  options: {
    /** The activation this host serves now, or `null` when no home is live. */
    readonly scope?: () => WorkspaceActionScope | null;
    /** Diagnostic sink: codes only, never a command body. */
    readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  } = {},
): WorkspaceActionFence {
  const log = options.log ?? ((): void => undefined);

  const flights = new Map<string, Flight>();

  /** The activation this host serves now, or `null` when there is none. */
  function currentScope(): WorkspaceActionScope | null {
    return options.scope === undefined ? LEGACY_SCOPE : options.scope();
  }

  /** Whether two activations are the same one. */
  function sameScope(left: WorkspaceActionScope, right: WorkspaceActionScope): boolean {
    return left.home === right.home && left.generation === right.generation;
  }

  /** The one identity one action has, across every panel showing it. */
  function actionKey(scope: WorkspaceActionScope, request: WorkspaceActionRequest): string {
    return JSON.stringify([
      scope.home,
      scope.generation,
      request.target.agentId,
      request.target.conversationId,
      request.kind,
      request.subject ?? "",
    ]);
  }

  /** Answer every waiter of one flight, each with its own joined flag. */
  function finish(flight: Flight, answer: (joined: boolean) => WorkspaceActionResult): void {
    for (const waiter of flight.waiters.splice(0)) waiter.resolve(answer(waiter.joined));
  }

  /** Drop a flight whose activation moved, and tell its waiters so. */
  function retire(flight: Flight): void {
    if (flight.retired) return;

    flight.retired = true;

    if (flights.get(flight.key) === flight) flights.delete(flight.key);

    finish(flight, (joined) => ({
      state: "stale",
      owner: flight.owner,
      joined,
      target: flight.target,
    }));
  }

  /** Run the one submission, then answer everyone who joined it. */
  async function run(
    flight: Flight,
    send: (target: WorkspaceActionTarget) => Promise<WorkspaceActionReply>,
  ): Promise<void> {
    let reply: WorkspaceActionReply;

    try {
      reply = await send(flight.target);
    } catch {
      log("PANEL_ACTION_THREW", {});

      reply = { state: "refused", code: "PANEL_ACTION_THREW" };
    }

    // The claim was retired while the submission ran: the answer belongs to an
    // activation this page no longer shows, so it is dropped rather than posted.
    if (flight.retired) return;

    const scope = currentScope();

    if (scope === null || !sameScope(scope, flight.scope)) {
      log("PANEL_ACTION_STALE", {});
      retire(flight);

      return;
    }

    // Both arms release the claim: a refusal is the reader's chance to press
    // again, and a success has nothing left to dedupe against.
    if (flights.get(flight.key) === flight) flights.delete(flight.key);

    if (reply.state === "refused") log("PANEL_ACTION_REFUSED", { code: reply.code });

    finish(flight, (joined) => ({
      state: reply.state,
      owner: flight.owner,
      joined,
      target: flight.target,
      ...(reply.state === "refused" ? { code: reply.code } : {}),
    }));
  }

  function submit(
    request: WorkspaceActionRequest,
    send: (target: WorkspaceActionTarget) => Promise<WorkspaceActionReply>,
  ): Promise<WorkspaceActionResult> {
    const scope = currentScope();

    // No live activation: there is nothing to submit into, and pretending a
    // submission happened would hide the disconnection from the page.
    if (scope === null) {
      return Promise.resolve({
        state: "stale",
        owner: request.instanceId,
        joined: false,
        target: {
          home: "",
          agentId: request.target.agentId,
          conversationId: request.target.conversationId,
        },
      });
    }

    const key = actionKey(scope, request);
    const existing = flights.get(key);

    if (existing !== undefined) {
      if (sameScope(existing.scope, scope)) {
        return new Promise<WorkspaceActionResult>((resolve) => {
          existing.waiters.push({ resolve, joined: true });
        });
      }

      // A leftover claim from an activation that moved: it can never be answered
      // for this page, so drop it before starting the new activation's claim.
      retire(existing);
    }

    const flight: Flight = {
      key,
      scope,
      target: {
        home: scope.home,
        agentId: request.target.agentId,
        conversationId: request.target.conversationId,
      },
      owner: request.instanceId,
      waiters: [],
      retired: false,
    };

    flights.set(key, flight);

    const answer = new Promise<WorkspaceActionResult>((resolve) => {
      flight.waiters.push({ resolve, joined: false });
    });

    void run(flight, send);

    return answer;
  }

  return {
    submit,

    get pending(): number {
      return flights.size;
    },
  };
}
