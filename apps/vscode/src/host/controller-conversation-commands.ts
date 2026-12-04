/**
 * The panel channel's dispatcher for the paths the controller alone can answer.
 *
 * Why these paths are answered here
 *   `compact.select-topic` needs the child's topic reader, `session id` and
 *   `messages history` answer from the conversation this link resolved, and
 *   `/clear` needs a backend proof plus the composed dispatcher. None of them is
 *   an engine command a page may issue on its own, and none of them belongs to
 *   the session verbs, whose module owns the create and resume paths.
 *
 * Why `/clear` re-decides instead of trusting the page
 *   The page advertises the command from the status message's proof, and a
 *   reconnect can replace that proof between the advertisement and the ask. The
 *   host therefore asks the same seam again before it acts: a run that no longer
 *   has the evidence is refused with the seam's own reason, so a stale
 *   advertisement cannot run the create-and-open path against an unmeasured
 *   engine. The action the verdict names is the shell's ordinary navigation, so
 *   the run is the same `new` the session dispatcher carries -- the word the
 *   reader typed is never rewritten, and no second action is invented here.
 *
 * Why the history read is the answer
 *   `/messages history` has no destination beyond the transcript the page already
 *   draws. The reading itself is what proves the command acted on the
 *   conversation the reader is looking at, so a page of blocks is the completion
 *   and the engine's own sentence is the refusal.
 */

import type { CommandReply } from "@haruyuki/core";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { CoreStatusSnapshot } from "../core/ipc.js";
import type { ConversationFeed } from "./conversation-feed.js";
import type { CoreHost } from "./core-host.js";
import { decideLocalClear } from "./local-backend-clear.js";
import { readTopicSelection } from "./topic-commands.js";

/** Everything this dispatcher answers from; all of it already exists. */
export interface ControllerConversationCommandDeps {
  /** The live child, for the topic reader this host answers with. */
  readonly core: Pick<CoreHost, "invoke">;
  /** The feed this link resolved, for the history the reading command reads. */
  readonly conversation: Pick<ConversationFeed, "history">;
  /**
   * The child's last status snapshot, read at the decision.
   *
   * A function rather than a value: a reconnect is a new backend, and a proof
   * captured when the page opened is not evidence about the engine serving now.
   */
  readonly status: () => CoreStatusSnapshot | undefined;
  /** The composed dispatcher for the paths this module does not own. */
  readonly current: (() => PanelCommandDispatch | undefined) | undefined;
}

/**
 * The answer to one `/messages history`.
 *
 * @param deps the feed and the binding the host verified
 * @param scope the conversation the host confirmed this panel shows
 * @returns a completion when a page was read, the engine's sentence when refused
 */
async function runMessagesHistory(
  deps: ControllerConversationCommandDeps,
  scope: PanelCommandScope,
): Promise<CommandReply> {
  const page = await deps.conversation.history(null, scope.conversationId);

  if (page.error !== null) {
    return { ok: false, code: "REJECTED", detail: page.error };
  }

  return { ok: true, completion: "answered", data: { output: null } };
}

/**
 * The answer to one `/clear`.
 *
 * @param deps the proof reader and the composed dispatcher
 * @param scope the binding the host verified
 * @returns the navigation's own answer, or the seam's refusal reason
 */
async function runClear(
  deps: ControllerConversationCommandDeps,
  scope: PanelCommandScope,
): Promise<CommandReply> {
  const verdict = decideLocalClear(deps.status());

  if (!verdict.ok) {
    return {
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: `the local clear path is not proven here (${verdict.reason})`,
    };
  }

  const dispatch = deps.current?.();

  if (dispatch === undefined) {
    return {
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: "no session dispatcher is wired for the clear navigation",
    };
  }

  // The verdict names this navigation; the word the reader typed stays theirs.
  return dispatch.run(scope, "new", "");
}

/**
 * Build the dispatcher the panel channel reaches for these paths.
 *
 * @param deps the child, the feed, the proof reader and the composed dispatcher
 * @returns the dispatcher the page link installs
 */
export function controllerConversationCommands(
  deps: ControllerConversationCommandDeps,
): PanelCommandDispatch {
  return {
    async run(scope, path, args) {
      if (path === "compact.select-topic") {
        const number = Number(args);
        if (!/^\d+$/.test(args) || !Number.isSafeInteger(number) || number < 1) {
          return { ok: false, code: "COMMAND_BAD_PAYLOAD" };
        }
        const selected = await readTopicSelection(
          (call) => deps.core.invoke(call),
          scope.conversationId,
          scope.agentId,
          number,
        );
        return selected.kind === "selected"
          ? { ok: true, completion: "answered", data: selected.selection }
          : {
              ok: false,
              code: "REJECTED",
              detail: selected.failure.engineText ?? selected.failure.code,
            };
      }

      if (path === "session id") {
        return { ok: true, completion: "answered", data: { output: scope.conversationId } };
      }

      if (path === "messages history") return runMessagesHistory(deps, scope);

      if (path === "clear") return runClear(deps, scope);

      return (
        deps.current?.()?.run(scope, path, args) ?? {
          ok: false,
          code: "COMMAND_CAPABILITY_UNAVAILABLE",
        }
      );
    },
  };
}
