/**
 * The handles the services assembly publishes, and the late-bound cells beside
 * them.
 *
 * Two callbacks outlive the composition root's own scope: the runtime shell
 * reports the conversation it bound, and the live content path needs that
 * conversation before it can address a frame to a page. A cell that the
 * assembly fills is what those callbacks read, because neither of them can be
 * handed a returned handle.
 *
 * The diagnostic sink sits here for the same reason. The runtime shell's own
 * assembly calls `serviceDeps` after the composition root returns, so a
 * fragment it hands back cannot close over that scope; the sink is a plain
 * function with no state, so the newest one is enough.
 */

import type { LayoutWiring } from "../layout/wiring.js";
import type { CommandLifecycle } from "../command/lifecycle.js";
import type { SettingsActions } from "../runtime/settings-actions.js";
import type { DesktopSessionWiring } from "../session/wiring.js";
import type { ContentStream } from "../runtime/content-stream.js";
import type { CurrentConversation } from "../runtime/current-conversation.js";
import type { PaneBindingRegistry } from "../runtime/conversation.js";

/** What the composition root keeps for the app's lifetime. */
export interface ShellServices {
  /** Null when the layout document could not be assembled. */
  readonly layout: LayoutWiring | null;
  readonly command: CommandLifecycle;
  /** The selector frames' shell half: control-frame consumer and change sink. */
  readonly session: DesktopSessionWiring;
  /**
   * The live content path: merged changes in, drawable blocks out.
   *
   * Exposed rather than kept private because the send path writes the
   * conversation into it, and the renderer reads the frames that come out.
   */
  readonly content: ContentStream;
  /** The one cell naming the conversation the page is showing. */
  readonly conversation: CurrentConversation;
  /** The claims that say which conversation each pane of the window shows. */
  readonly bindings: PaneBindingRegistry;
  /** The production verbs the shared settings page is injected with. */
  readonly settings: SettingsActions;
  /** Whether an agent was created but has not completed its first verified bind. */
  readonly isAgentPending: (agentId: string) => Promise<boolean>;
}

/**
 * The diagnostic sink, kept beside the services.
 *
 * @see the file comment for why a cell and not a captured parameter
 */
const sink: { log: (code: string, detail?: Record<string, unknown>) => void } = {
  log: (): void => undefined,
};

/**
 * The services this app built, reachable from callbacks that outlive them.
 *
 * @see the file comment for why a cell rather than a returned handle
 */
const built: { current: ShellServices | null } = { current: null };

/**
 * Install the sink the shell's bookkeeping writes through.
 *
 * @param log the composition root's diagnostic sink
 */
export function setDiagnosticSink(
  log: (code: string, detail?: Record<string, unknown>) => void,
): void {
  sink.log = log;
}

/**
 * Publish the assembled services for the callbacks that cannot be handed them.
 *
 * @param services the services this app built
 */
export function recordServices(services: ShellServices): void {
  built.current = services;
}

/**
 * The services this app built, or `null` before they exist.
 */
export function currentServices(): ShellServices | null {
  return built.current;
}

/** Record the conversation the send path bound, for the live frame path. */
export function noteConversation(conversationId: string): void {
  built.current?.conversation.set(conversationId);
}

/**
 * The shell dependencies that only exist once the services do.
 *
 * A function rather than fields at the call site because `exactOptionalPropertyTypes`
 * forbids passing `undefined` for an absent member: the spread is the only shape
 * that omits a key rather than clearing it.
 *
 * @returns the two dep fragments the runtime shell takes optionally
 */
export function serviceDeps(): {
  readonly onConversation: (pair: { readonly conversationId: string }) => void;
  readonly resolveApproval?: (requestId: string, approved: boolean) => boolean;
  readonly isAgentPending?: (agentId: string) => Promise<boolean>;
  /**
   * The first-conversation hand-off a normal entry's new conversation needs.
   *
   * The settings actions own the only route to the bind action
   * (`CONVERSATION_ACTION_CAPABILITIES.bind`), so this is the same path the
   * settings page's explicit bind takes.
   */
  readonly initializeConversation?: SettingsActions["initializeConversation"];
  readonly drafts?: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
  };
} {
  const layout = built.current?.layout ?? null;

  return {
    onConversation: (pair) => noteConversation(pair.conversationId),
    ...(layout === null ? {} : { drafts: layout.channel }),
    // An answered approval leaves the live set now, not whenever the engine next
    // stops listing it. Absent while no services were built: the answer still
    // goes out.
    ...(built.current === null
      ? {}
      : {
          isAgentPending: (agentId: string): Promise<boolean> =>
            built.current?.isAgentPending(agentId) ?? Promise.resolve(false),
          initializeConversation: (agentId, conversationId, zeroHistory) => {
            const held = built.current;

            return held === null
              ? Promise.resolve({ ok: false as const, detail: "the settings route is unavailable" })
              : held.settings.initializeConversation(agentId, conversationId, zeroHistory);
          },
          resolveApproval: (requestId: string, approved: boolean): boolean => {
            const held = built.current;

            if (held === null) return false;

            const entity = held.session.settleApproval(requestId);

            // A press that resolves nothing is worth one line, and only then: it
            // means the page drew a bar for a request this side could not find, so
            // the answer reached the engine and the card cannot move. It is silent
            // otherwise because a healthy press is the common case.
            if (entity === null) {
              sink.log("approval.unresolved", {
                approved,
                waiting: held.session.pendingApprovals().length,
              });
            }

            if (entity === null) return false;

            // The block has to leave the approval gate here, because the engine
            // sends nothing between an answer and the result: no "started" frame,
            // and a tool that prints nothing sends no interim one either. Without
            // this the card and the turn both keep saying "waiting for approval"
            // for as long as the tool runs -- which is what a real run reported,
            // and why a restart appeared to fix it (history carries the answer).
            //
            // The claim is the shell's, not the engine's: it names the call and
            // the verdict, and any real status that arrives afterwards replaces it.
            if (entity.toolCallId !== null) {
              held.content.applyApprovalAnswers([{ toolCallId: entity.toolCallId, approved }]);
            }

            return true;
          },
        }),
  };
}
