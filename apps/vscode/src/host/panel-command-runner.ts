/**
 * One document's command runs: the checks before a dispatcher sees an ask, and
 * the fence an answer passes before the page hears it.
 *
 * Why this is its own module
 *   The page link assembles a dozen channels and is at the repository's size
 *   limit; this file is one chain of refusals plus one in-flight set, and both are
 *   testable without a webview. The link keeps what a run is filed under -- the
 *   feed it resolved, the dispatcher, the draft a command consumes -- and hands
 *   the runner only the facts it cannot know.
 *
 * Why the activation fence is here
 *   A panel names the conversation it believes it shows, and the host resolves its
 *   own pair; that check is older than this module. The engine home is the newer
 *   half of the same question. A document opened while home A was served must not
 *   act after the shell adopted home B: agent and conversation ids can be the same
 *   in two homes (`default` conversations especially), so a write aimed at one
 *   would land in the other. A run is therefore admitted only while the link still
 *   belongs to the activation it was opened under, and an answer that outlives
 *   that activation is refused instead of reported as this page's result.
 *
 *   The two facts are the link's own reading (`draftActivation` in the controller),
 *   never the page's claim: a browser context cannot name an engine home, and a
 *   page's claim about one would be worth nothing at the gate anyway.
 *
 * Why a stale answer is refused rather than dropped
 *   The page is waiting on the ask's nonce. Dropping the answer leaves its command
 *   surface pending until the reply budget expires; answering "not connected"
 *   settles it with the truth -- nobody can say what the old home did -- and the
 *   reader is told to read the result back. The same arm answers a dispatcher that
 *   threw before it could report anything.
 *
 * What this module deliberately does not do
 *   It does not dispatch, resolve an engine, read a store or decide a policy. It
 *   answers one message family and nothing else.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";

import {
  panelCommandReplyMessage,
  readPanelCommandRun,
  type PanelCommandDispatch,
  type PanelCommandOrigin,
} from "../shared/panel-command-messages.js";
import type { DraftActivation } from "./draft-sync.js";

/** One command's draft capture, when this document was given one. */
export interface PanelCommandDraftConsumption {
  /**
   * Capture the draft a run is about to consume.
   *
   * @param nonce the ask being settled
   * @param path the canonical path the run carries
   */
  begin(nonce: string, path: string): void;
  /**
   * Record how one run ended, from the answer itself.
   *
   * @param nonce the ask being settled
   * @param reply what it came to, or `null` when nobody could say
   */
  settle(nonce: string, reply: CommandReply | null): void;
}

/** What one document's command runs need from the link that owns them. */
export interface PanelCommandRunnerDeps {
  /** The one dispatcher for this channel, read at run time. */
  readonly dispatch: () => PanelCommandDispatch | undefined;
  /** The pair this document's feed resolved, read per ask. */
  readonly target: () => ConversationTarget | null;
  /**
   * The activation this document belongs to, or `null` when it belongs to a home
   * the host no longer serves.
   *
   * Absent is the legacy single-home build, where every document is current and
   * the fence does not exist: that is the behaviour every panel had before the
   * home dimension arrived.
   */
  readonly activation?: (() => DraftActivation | null) | undefined;
  /**
   * Whether the child this document talks to is serving right now.
   *
   * Absent is "this build does not track it", which is also the legacy build. A
   * reader that says `false` refuses new asks while the answer arm still settles
   * runs that were already in flight.
   */
  readonly connected?: (() => boolean) | undefined;
  /** Whether the document is the visible one; absent is "this build does not ask". */
  readonly writable?: (() => boolean) | undefined;
  /** Post into the document's own page. */
  readonly post: (message: unknown) => void;
  /** Diagnostic sink; codes and ids only. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
  /** The draft capture this document was given, when it has one. */
  readonly draft?: PanelCommandDraftConsumption | undefined;
}

/** The family's answer for one document, until the document is gone. */
export interface PanelCommandRunner {
  /**
   * Offer one inbound message to this family.
   *
   * @param raw whatever the page posted
   * @returns whether this message belonged to the command family
   */
  receive(raw: unknown): boolean;
  /** Drop the asks still in flight; a closed document has nobody to answer. */
  dispose(): void;
}

/**
 * The activation a page's answers are filed under.
 *
 * @param activation the link's own reading, or `null` when it has none
 * @returns the origin a reply carries, or `null` when this build cannot name one
 */
function originOf(activation: DraftActivation | null): PanelCommandOrigin | null {
  if (activation === null) return null;

  return { homeId: activation.home, connectionGeneration: String(activation.generation) };
}

/**
 * Whether two activations are the same engine home and the same child start.
 *
 * @param left one activation
 * @param right another
 * @returns whether a run admitted under `left` still belongs to `right`
 */
function sameActivation(left: DraftActivation, right: DraftActivation): boolean {
  return left.home === right.home && left.generation === right.generation;
}

/** The truth a stale answer is settled with: nobody can say what the old home did. */
const STALE_ANSWER_DETAIL = "the engine home or connection changed before this command answered";

/** The refusal for a document that belongs to a home the host no longer serves. */
const STALE_HOME_DETAIL = "this panel belongs to an engine home that is no longer served";

/** The refusal for a document whose child is not serving. */
const DISCONNECTED_DETAIL = "the engine connection is not ready";

/**
 * Build one document's command family.
 *
 * @param deps the link's dispatcher, feed, activation reading and sinks
 * @returns the family, with its in-flight set
 */
export function createPanelCommandRunner(deps: PanelCommandRunnerDeps): PanelCommandRunner {
  /**
   * The asks this document has in flight, by its own nonce.
   *
   * Per document, not per host: an ask belongs to the document that made it, and a
   * second document of the same page mints its own nonces. The set is also what
   * refuses a repeated id before it could run an action twice.
   */
  const running = new Set<string>();
  let disposed = false;

  /** The activation the link belongs to now, or `null` when it cannot name one. */
  function currentActivation(): DraftActivation | null {
    if (deps.activation === undefined) return null;

    return deps.activation();
  }

  /**
   * Answer one ask, unless this document was closed while it ran.
   *
   * @param nonce the ask being answered
   * @param bindingNonce the binding that ask belonged to
   * @param reply what it came to
   * @param origin the activation the answer belongs to, when known
   */
  function answer(
    nonce: string,
    bindingNonce: string,
    reply: CommandReply,
    origin: PanelCommandOrigin | null,
  ): void {
    if (disposed) return;

    try {
      deps.post(panelCommandReplyMessage(nonce, bindingNonce, reply, origin));
    } catch {
      // A disposed panel is the normal case here: the answer is already lost, and
      // this is a log line rather than a rejection nobody would handle.
      deps.log("HOST_WEBVIEW_POST_FAILED", { label: "command.run.reply" });
    }
  }

  /** Refuse one ask after every check this family makes, naming why. */
  function refuse(nonce: string, bindingNonce: string, detail: string): void {
    answer(
      nonce,
      bindingNonce,
      { ok: false, code: "REJECTED", detail },
      originOf(currentActivation()),
    );
  }

  return {
    receive(raw: unknown): boolean {
      const reading = readPanelCommandRun(raw);

      if (reading === null) return false;

      if (!reading.ok) {
        // Refused on names the page gave this side, so the page can settle that
        // ask. A message with no usable nonce has nobody to answer; the log line
        // is the record.
        if (reading.nonce !== null && reading.bindingNonce !== null) {
          refuse(reading.nonce, reading.bindingNonce, reading.reason);
        }

        deps.log("HOST_COMMAND_RUN_REFUSED", { reason: reading.reason });

        return true;
      }

      const run = reading.run;
      const dispatch = deps.dispatch();
      const target = deps.target();

      if (dispatch === undefined) {
        refuse(run.nonce, run.bindingNonce, "this build has no dispatcher for panel commands");

        return true;
      }

      if (target === null) {
        refuse(
          run.nonce,
          run.bindingNonce,
          "the panel's conversation has not been confirmed, so its command cannot be checked",
        );

        return true;
      }

      // The one rule a browser document may not decide for itself: the target is
      // the pair this link resolved, so an ask naming anything else is refused
      // rather than retargeted. No dispatcher is reached in that case.
      if (target.agentId !== run.agentId || target.conversationId !== run.conversationId) {
        refuse(
          run.nonce,
          run.bindingNonce,
          "the command named a conversation this panel is not showing",
        );

        return true;
      }

      if (running.has(run.nonce)) {
        refuse(run.nonce, run.bindingNonce, "this command run is already in flight");

        return true;
      }

      if (deps.writable?.() === false) {
        refuse(run.nonce, run.bindingNonce, "the panel is not active");

        return true;
      }

      // The activation fence, for the builds that can name one. A document left
      // over from a home the shell no longer serves must not reach a dispatcher:
      // its ids may name the same pair in the new home, and the write would land
      // in the wrong engine's conversation.
      const activation = currentActivation();

      if (deps.activation !== undefined && activation === null) {
        refuse(run.nonce, run.bindingNonce, STALE_HOME_DETAIL);
        deps.log("HOST_COMMAND_RUN_STALE_HOME", {});

        return true;
      }

      if (deps.connected !== undefined && !deps.connected()) {
        refuse(run.nonce, run.bindingNonce, DISCONNECTED_DETAIL);
        deps.log("HOST_COMMAND_RUN_DISCONNECTED", {});

        return true;
      }

      running.add(run.nonce);
      deps.draft?.begin(run.nonce, run.path);

      const origin = originOf(activation);
      let settled: Promise<CommandReply>;

      try {
        settled = dispatch.run(
          {
            agentId: run.agentId,
            conversationId: run.conversationId,
            ...(origin === null ? {} : { origin }),
          },
          run.path,
          run.args,
        );
      } catch (error) {
        // The dispatcher contract answers a failure arm rather than rejecting; if
        // that ever regresses, the page still gets an answer instead of a wait.
        settled = Promise.resolve({
          ok: false,
          code: "NOT_CONNECTED",
          detail: describeCommandError(error),
        });
      }

      void settled.then(
        (reply) => {
          running.delete(run.nonce);

          // An answer is only this page's answer while the activation it was
          // admitted under is still the one the link belongs to. A home adoption
          // or a child restart in the meantime makes the result belong to an
          // engine the reader is no longer looking at, so it is settled as the
          // unknown it now is instead of reported as a completed command.
          const live = deps.activation === undefined ? null : currentActivation();

          if (
            activation !== null &&
            deps.activation !== undefined &&
            (live === null || !sameActivation(activation, live))
          ) {
            deps.draft?.settle(run.nonce, null);
            deps.log("HOST_COMMAND_ANSWER_STALE", { path: run.path });
            answer(
              run.nonce,
              run.bindingNonce,
              { ok: false, code: "NOT_CONNECTED", detail: STALE_ANSWER_DETAIL },
              originOf(live),
            );

            return;
          }

          deps.draft?.settle(run.nonce, reply);
          answer(run.nonce, run.bindingNonce, reply, origin);
        },
        () => {
          running.delete(run.nonce);
          deps.draft?.settle(run.nonce, null);
          answer(
            run.nonce,
            run.bindingNonce,
            { ok: false, code: "NOT_CONNECTED", detail: "the command dispatcher did not answer" },
            origin,
          );
        },
      );

      return true;
    },
    dispose(): void {
      disposed = true;
      running.clear();
    },
  };
}

/**
 * Render a thrown dispatcher value as the detail of a failure arm.
 *
 * @param value whatever the dispatcher threw
 * @returns its message when it is an `Error`, else its rendering
 */
function describeCommandError(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
