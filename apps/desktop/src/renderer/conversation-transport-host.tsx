/**
 * The desktop shell's answer to "can this page talk?".
 *
 * Why the conversation id and its owner are props and not read here
 *   The identity the runtime settled on lives in the composition root's own
 *   external store, beside the one `ConversationFeedHost` already reads. Reading
 *   it here as well would mean two subscriptions to one fact, and the feed and the
 *   composer could then disagree about which conversation the page is showing:
 *   the reader would see one conversation and send into another.
 *
 * Why the four verbs are built here rather than passed down
 *   They are three IPC channels. Handing that shape down from the composition root
 *   would put channel names in the file this shell keeps small on purpose.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import type { CommandReply } from "@haruyuki/core";
import {
  parseCompactionCancelReply,
  parseCompactionCommitReply,
  parseCompactionPrepareReply,
  type CompactionPhase,
} from "@haruyuki/core/compaction";
import {
  ConversationTransportProvider,
  createConversationAttachments,
  NO_CONTEXT_VIEW_SUBSCRIPTION,
  UNAVAILABLE_TRANSPORT,
  useFrameContextView,
  type CompactionTransport,
  type ContextLimitTransport,
  type ContextLimitWriteResult,
  type ConversationTransport,
  type ReloadCommandResult,
  type ReloadTransport,
  type SendOutcome,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { CONTEXT_PENDING_CHANNEL } from "../shared/channels/context-pending.js";
import { draftKeyOfForScope, parseDraftHomeRendererKey } from "../shared/draft-home.js";
import type { RuntimeDraftHome } from "../shared/runtime.js";
import { workspaceDraftKey } from "../shared/workspace-draft-key.js";
import { conversationModelBridge } from "./conversation-model-bridge.js";
import { useAgentCommandDirectorySink } from "./agent-command-directory-sink.js";
import { useAvailableSkillsSection } from "./available-skills-transport.js";
import type { PaneCommandInput } from "./agent-command-pane-wiring.js";
import { usePaneCommandSlot } from "./conversation-command-slot.js";
import { useWorkspaceModCommandWiring } from "./workspace-mod-command-wiring.js";
import type { WorkspaceSupportedCommands } from "./workspace-supported-commands.js";
import { selectTopicBlock } from "./conversation-topic-selection.js";
import { claimPane, releasePane, runReload } from "./reload-command.js";
import { engineReady } from "./runtime-wiring.js";
import { UNKNOWN_READING, type ReloadAvailabilityStore } from "./reload-availability.js";
import { abortTurn } from "./turn-abort.js";
import {
  sessionCommandPortsForPane,
  type SessionCommandPorts,
} from "./workspace-session-command-transport.js";

/** One pending-prefix answer, as the page's transport carries it. */
type PendingAnswer = Awaited<
  ReturnType<NonNullable<ConversationTransport["contextPending"]>["ask"]>
>;

/** The report inside the one answer arm that carries one. */
type PendingReport = Extract<PendingAnswer, { readonly kind: "report" }>["report"];

/** The bridge surface this boundary needs. */
export interface TransportBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** Props of {@link ConversationTransportHost}. */
export interface ConversationTransportHostProps {
  /** The preload bridge, when this window has one. */
  readonly bridge: TransportBridge | null;
  /** The conversation the runtime settled on, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * The agent that owns the conversation this window shows, or `null` before the
   * runtime resolved it.
   *
   * A prop for the same reason the conversation id is one: the page cannot know
   * which agent owns the conversation it draws, and the composition root is the
   * one subscriber to the pair. A compaction needs the owner, so this shell
   * supplies it rather than asking the page to learn it.
   */
  readonly agentId: string | null;
  /**
   * The engine home the window is reading drafts from.
   *
   * `null` is "no ready runtime has named one yet": the page keys its draft the
   * way it did before homes existed, and the main process refuses to store it
   * rather than guessing which home the text belongs to.
   */
  readonly draftHome?: RuntimeDraftHome | null;
  /** An explicitly chosen conversation carries its identity on writes and commands. */
  readonly selected?: boolean;
  /**
   * This pane's own id.
   *
   * Needed because a claim is per pane: every pane of one window arrives over the
   * same sender, so the id a claim is filed under has to come from the pane.
   */
  readonly tabId?: string;
  /**
   * The reload advertisement this pane follows, or absent when it follows none.
   *
   * Absent is a real state -- a window without a bridge, or a pane this build
   * does not give the command to -- and it draws no reload action at all rather
   * than one that refuses when pressed.
   */
  readonly reload?: ReloadAvailabilityStore;
  /**
   * The window's session-command verbs, when this pane may run one.
   *
   * Absent is a real state: a window mounted outside its composition root, or a
   * build without the routes, offers the page no session command at all, and the
   * shared layer then draws its own "not wired here" sentence rather than a
   * completion nobody produced.
   */
  readonly sessionCommands?: SessionCommandPorts | null;
  /**
   * This pane's reading of the remote commands its runtime advertised.
   *
   * Absent is a real state: a window mounted outside its composition root has no
   * such subscription, so the maintenance commands are not wired at all and the
   * page draws its own "not wired" sentence.
   */
  readonly supportedCommands?: WorkspaceSupportedCommands | null;
  /** The runtime's subagent runs; and the topic re-read a stored mark asks for. */
  readonly subagents?: PaneCommandInput["subagents"];
  readonly refreshTopics?: PaneCommandInput["refreshTopics"];
  /** Open the settings page at its toolset control, when the window can. */
  readonly focusToolset?: () => void;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Read one reply's failure, in the engine's own words when it wrote any.
 *
 * @param reply an untrusted answer
 * @returns the sentence a reader can act on, or `null` when the reply was fine
 */
function failureOf(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return "the shell answered nothing";

  const record = reply as {
    readonly ok?: boolean;
    readonly code?: string;
    readonly detail?: string;
    readonly engineText?: string;
  };

  if (record.ok === true) return null;

  // The engine's sentence first, then this side's log line, then the code: the
  // reader can paste a code even when nobody wrote prose.
  return record.engineText ?? record.detail ?? record.code ?? "the shell refused the request";
}

/**
 * Whether the main process refused the request rather than answering it.
 *
 * @param reply an untrusted answer
 * @returns whether the answer is a refusal
 */
export function isDraftRefusal(reply: unknown): boolean {
  return typeof reply === "object" && reply !== null && (reply as { ok?: unknown }).ok === false;
}

/**
 * Read one draft reply.
 *
 * The channel answers `LayoutChannel.handleDraftGet`'s own shape -- `{ text }` at
 * the top level -- because the IPC handler passes it through untouched. A reader
 * that expected a command reply's `data` wrapper answered `null` for every
 * conversation, which looked exactly like "this conversation has no draft".
 *
 * @param reply an untrusted answer
 * @returns the stored text, or `null` when there is none
 */
export function readDraftReply(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null) return null;

  const text = (reply as { text?: unknown }).text;

  return typeof text === "string" ? text : null;
}

/**
 * Read one send reply.
 *
 * `SendResult` is `{ ok, disposition }` or `{ ok: false, code, engineText }`.
 * Looking for a `completion` field reported every successful send as "queued",
 * so a message that started answering told the reader to try again later.
 *
 * @param reply an untrusted answer
 * @returns what happened to the message
 */
export function readSendReply(reply: unknown): SendOutcome {
  const failure = failureOf(reply);

  if (failure !== null) return { kind: "failed", reason: failure };

  const disposition = (reply as { disposition?: unknown }).disposition;

  return disposition === "queued" ? { kind: "queued" } : { kind: "accepted" };
}

/**
 * Read one context-window reply.
 *
 * The channel answers the window it wrote, or the sentence that says why it wrote
 * none. Anything else is a shell that does not speak this route yet, and it is a
 * refusal rather than a silent success: the page must not clear the reader's line
 * on an answer it could not read.
 *
 * @param reply the untrusted answer
 * @returns what the page draws, and decides the draft by
 */
function readContextLimitReply(reply: unknown): ContextLimitWriteResult {
  if (typeof reply !== "object" || reply === null) {
    return { kind: "refused", reason: "the shell answered nothing" };
  }

  const record = reply as { readonly ok?: boolean; readonly reason?: unknown };

  if (record.ok === true) return { kind: "applied" };

  return {
    kind: "refused",
    reason:
      typeof record.reason === "string" && record.reason !== ""
        ? record.reason
        : "the shell refused the write",
  };
}

/**
 * Read one pending-prefix reply.
 *
 * The main process narrowed the engine's report before it crossed, so this layer
 * checks the envelope and forwards the report untouched. Deciding what an empty
 * report means belongs to the page, which is the only place that can tell a
 * missing frozen prefix from a clean one -- and an answer this layer cannot read
 * is `no-answer` rather than an empty report, because a report nobody produced
 * must not be drawn as "nothing is waiting".
 *
 * @param reply the untrusted answer
 * @returns the answer the page classifies
 */
function readContextPendingReply(reply: unknown): PendingAnswer {
  if (typeof reply !== "object" || reply === null) {
    return { kind: "no-answer", reason: "the shell answered nothing" };
  }

  const record = reply as {
    readonly kind?: unknown;
    readonly reason?: unknown;
    readonly unsupported?: unknown;
    readonly report?: unknown;
  };

  if (record.kind === "no-answer") {
    return {
      kind: "no-answer",
      reason:
        typeof record.reason === "string" && record.reason !== ""
          ? record.reason
          : "the pending report could not be read",
    };
  }

  if (record.kind === "refused") {
    return {
      kind: "refused",
      reason:
        typeof record.reason === "string" && record.reason !== ""
          ? record.reason
          : "the engine refused the pending report",
      unsupported: record.unsupported === true,
    };
  }

  if (record.kind === "report" && typeof record.report === "object" && record.report !== null) {
    return { kind: "report", report: record.report as PendingReport };
  }

  return { kind: "no-answer", reason: "the shell answered nothing readable" };
}

/**
 * Provide the conversation page's transport for this window.
 *
 * @param props the bridge, the conversation and the subtree
 * @returns the provider element
 */
/** The phase a step answers when this window cannot ask at all. */
function unavailableCompaction(thrown?: unknown): CompactionPhase {
  const reason =
    thrown instanceof Error
      ? thrown.message
      : typeof thrown === "string"
        ? thrown
        : "this window has no bridge to compact on";

  return { kind: "failed", failure: { kind: "unknown", commandCode: null, engineText: reason } };
}

/**
 * The reply an answer this layer cannot read becomes.
 *
 * A refusal code and a sentence saying so: the compaction parsers classify a
 * reply with no recognisable engine sentence as `unknown`, which is a state the
 * reader can retry from, and no `data` is invented to fill a preview with.
 *
 * @returns a reply the parsers read as a failure
 */
function unusableReply(): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the compaction channel answered nothing usable" };
}

/**
 * Read a bridge reply as the command layer's own shape.
 *
 * The bridge hands back whatever crossed the pipe, so the verdict is a value and
 * not a fact. Only a real boolean counts: `"true"`, `1` and `{}` are what a
 * malformed answer looks like, and reading one of them as success would report a
 * failed command as a finished one with no data -- the reader would get a preview
 * built from nothing and no way to tell it from a real one. `"false"` is not a
 * refusal either; it is the same unreadable answer, and this layer has no verdict
 * to act on.
 *
 * The engine client already takes this position on the frames it reads
 * (`verdictOf` accepts a boolean and nothing else). The bridge is a second wire,
 * so its answer needs the same rule rather than a truthiness test.
 *
 * @param reply the value the bridge answered
 * @returns the reply as the command type, or a shape the parsers read as unknown
 */
function asCommandReply(reply: unknown): CommandReply {
  if (typeof reply !== "object" || reply === null) return unusableReply();

  const record = reply as Record<string, unknown>;

  if (typeof record["ok"] !== "boolean") return unusableReply();

  // A refusal without a code is the other shape this layer cannot branch on: the
  // parsers keep the code for the failure, and passing `undefined` where the type
  // promises a value would be a lie nothing downstream can correct.
  if (record["ok"] === false && typeof record["code"] !== "string") return unusableReply();

  return reply as CommandReply;
}

const conversationFiles = createConversationAttachments();

export function ConversationTransportHost(props: ConversationTransportHostProps): ReactElement {
  const { bridge, conversationId, agentId, sessionCommands, supportedCommands } = props;
  // The runtime-declared mod commands this pane was given by its boundary, and
  // the projection the command slot is built from. `null` when the host mounted
  // outside the window's composition (a bare test page).
  const { wiring: modCommands, view: modCommandView } = useWorkspaceModCommandWiring();

  const send = useCallback(
    async (text: string): Promise<SendOutcome> => {
      if (bridge === null) {
        return { kind: "failed", reason: "this window has no bridge to send on" };
      }

      if (props.selected === true && (agentId === null || conversationId === null)) {
        return { kind: "failed", reason: "The selected conversation has no runtime identity." };
      }

      try {
        const target =
          props.selected === true && agentId !== null && conversationId !== null
            ? { agentId, conversationId }
            : undefined;
        const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationSend, {
          text,
          ...(target === undefined ? {} : { target }),
        });

        // The question is not drawn here. The engine echoes every user message
        // on the stream as a `user_message` frame, so a page that also drew what
        // it sent showed the reader their own sentence twice.
        return readSendReply(reply);
      } catch (thrown: unknown) {
        return {
          kind: "failed",
          reason: thrown instanceof Error ? thrown.message : String(thrown),
        };
      }
    },
    [agentId, bridge, conversationId, props.selected],
  );

  const files = useMemo<ConversationTransport["files"]>(() => {
    if (bridge === null || agentId === null || conversationId === null) return undefined;
    return {
      memory: conversationFiles,
      async send(text, attachments) {
        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationSend, {
            text,
            attachments,
            clientMessageId: crypto.randomUUID(),
            target: { agentId, conversationId },
          });
          return {
            outcome: readSendReply(reply),
            stored:
              typeof reply === "object" &&
              reply !== null &&
              "attachmentStored" in reply &&
              reply.attachmentStored === true,
          };
        } catch (error) {
          return { outcome: { kind: "failed", reason: String(error) }, stored: false };
        }
      },
    };
  }, [agentId, bridge, conversationId]);

  const stop = useCallback((): void => {
    if (bridge === null || conversationId === null || agentId === null) return;

    // Through the abort module rather than a channel of its own: stopping a turn
    // is a capability call, and that module is the one place allowed to name it.
    // Fire and forget, because the state changes when the turn ends.
    void abortTurn(
      {
        invoke: (capability, body) =>
          bridge.invoke(BRIDGE_CHANNEL_NAMES.commandInvoke, {
            capability,
            body: { run_id: body["run_id"] },
            runtime: { agent_id: agentId, conversation_id: conversationId },
          }),
      },
      conversationId,
    );
  }, [agentId, bridge, conversationId]);

  /**
   * The request one draft key stands for.
   *
   * The page's key carries the activation it was composed under, and the main
   * process needs the two halves apart: the conversation the store has always
   * keyed, and the home that decides which copy of it. A late write therefore
   * still names the home its text belongs to, instead of the one now in force.
   *
   * @param id the page's key
   * @returns the IPC body
   */
  const draftRequest = useCallback((id: string): Record<string, unknown> => {
    const split = parseDraftHomeRendererKey(id);

    return split === null
      ? { conversationId: id }
      : { conversationId: split.hostKey, draftHome: split.scope };
  }, []);

  const readDraft = useCallback(
    async (id: string): Promise<string | null> => {
      if (bridge === null) return null;

      let reply: unknown;

      try {
        reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftRead, draftRequest(id));
      } catch {
        // No draft is the ordinary case for a new conversation; a failed read
        // must not stop the page from opening.
        return null;
      }

      // A scope the main process could not place is not "this conversation has
      // no draft": recording an answer here would make the slot permanently
      // empty, so the read fails and the page keeps it unread.
      if (isDraftRefusal(reply)) throw new Error("the draft scope was refused");

      return readDraftReply(reply);
    },
    [bridge, draftRequest],
  );

  const writeDraft = useCallback(
    async (id: string, text: string): Promise<void> => {
      if (bridge === null) return;

      await bridge.invoke(BRIDGE_CHANNEL_NAMES.draftWrite, { ...draftRequest(id), text });
    },
    [bridge, draftRequest],
  );

  // The three compaction steps. Each one posts the conversation the page draws
  // and the handle or row the step needs, then reads the reply into the phase the
  // store holds. The page cannot know the owner, so this shell resolves the
  // window's pair: an empty owner from the caller means "use the window's", and
  // this component's `agentId` prop is what that resolves to. A prepare is not
  // posted at all without an owner, because the main process refuses an ownerless
  // one and that refusal names a different cause than the real one.
  const compact = useMemo<CompactionTransport>(
    () => ({
      prepare: async (target) => {
        if (bridge === null) return unavailableCompaction();

        // The caller's id wins when it has one: a page is allowed to know its
        // owner, and it is plainly not wrong about a fact it stated. Otherwise
        // the window's own pair answers.
        const owner =
          target.agentId === undefined || target.agentId === "" ? agentId : target.agentId;

        if (owner === null || owner === "") {
          return unavailableCompaction(
            target.conversationId === ""
              ? "this window has no bound conversation to compact"
              : "this window has no resolved owner for the conversation it shows",
          );
        }

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "prepare",
            conversationId: target.conversationId,
            agentId: owner,
          });

          return parseCompactionPrepareReply(asCommandReply(reply));
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
      commit: async (target) => {
        if (bridge === null) return unavailableCompaction();

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "commit",
            conversationId: target.conversationId,
            prepareId: target.prepareId,
            ...(target.blockIndex === undefined ? {} : { blockIndex: target.blockIndex }),
          });

          return parseCompactionCommitReply(asCommandReply(reply), target.blockIndex ?? null);
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
      cancel: async (target) => {
        if (bridge === null) return unavailableCompaction();

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.compaction, {
            operation: "cancel",
            conversationId: target.conversationId,
            prepareId: target.prepareId,
          });

          return parseCompactionCancelReply(asCommandReply(reply));
        } catch (thrown: unknown) {
          return unavailableCompaction(thrown);
        }
      },
    }),
    [bridge, agentId],
  );

  // The claim this pane currently holds, and the pair it was made for.
  //
  // A ref rather than state: pressing reload closes over whatever the current
  // binding is, and a claim that arrives after the component last rendered must
  // still be the one the press uses. The pair is kept beside the token so an
  // action captured for one conversation cannot post the scope of another.
  const activation = JSON.stringify([props.draftHome?.home, props.draftHome?.generation]);
  const claimRef = useRef<{
    readonly token: string;
    readonly agentId: string;
    readonly conversationId: string;
    readonly activation: string;
  } | null>(null);
  const [modelClaim, setModelClaim] = useState<typeof claimRef.current>(null);

  /**
   * Whether an engine is reachable, as the shell's own status watch reports it.
   *
   * The claim effect depends on this value, and that is the whole reason it is read
   * here: a claim is a record in the main process, and that process drops every
   * record when the engine behind them goes away. A pane does not move when that
   * happens -- its agent and conversation are the same before and after -- so
   * without a dependency that *does* change, the effect would never run again and
   * the pane would keep a null claim forever, refusing a reload it can no longer
   * bind. The flag moves false and then true across a restart, which is exactly the
   * pair of moments this pane has to react to.
   *
   * It is a signal, not an authorisation: the main process verifies the pair again
   * on the new claim, so a stale window cannot restore the old record by saying so.
   */
  const engineUp = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);

  const reloadStore = props.reload;

  // The advertisement is read through the store so a mount that happens after the
  // frame arrived draws the right menu on its first render.
  const reloadReading = useSyncExternalStore(
    useCallback(
      (listener: () => void) => reloadStore?.subscribe(listener) ?? ((): void => undefined),
      [reloadStore],
    ),
    () => reloadStore?.get() ?? UNKNOWN_READING,
    () => UNKNOWN_READING,
  );

  // Follow this pane's agent. The pair changing means a different runtime, whose
  // answer to "do you offer reload" is a different fact.
  useEffect(() => {
    if (reloadStore === undefined) return;

    reloadStore.watch(agentId);

    return () => {
      reloadStore.unwatch();
    };
  }, [agentId, reloadStore]);

  // Claim the conversation this pane shows, and drop the claim when the pane
  // leaves or the pair changes.
  //
  // Fire-and-forget with a cancellation flag rather than await-then-set: a claim
  // that answers after the pane moved on must not become the current binding,
  // which is the same race the release below closes from the other side.
  useEffect(() => {
    if (bridge === null) return;
    if (agentId === null || conversationId === null) return;

    const tabId = props.tabId;

    if (tabId === undefined) return;

    let live = true;

    void claimPane(bridge, { tabId, agentId, conversationId }).then((outcome) => {
      if (!live) {
        // The pane moved on while the main process was verifying: release what it
        // granted instead of leaving a record for a pair this pane no longer shows.
        if (outcome.kind === "claimed") releasePane(bridge, outcome.token);

        return;
      }

      claimRef.current =
        outcome.kind === "claimed"
          ? { token: outcome.token, agentId, conversationId, activation }
          : // Not ready, or refused: there is no binding, and the action reports
            // that rather than falling back to the window's conversation.
            null;
      setModelClaim(claimRef.current);
    });

    return () => {
      live = false;

      const held = claimRef.current;

      if (held !== null) {
        claimRef.current = null;
        releasePane(bridge, held.token);
      }
    };
    // `engineUp` is in the dependency list for the reason the field above explains:
    // a restart revokes this pane's claim without moving the pane.
  }, [activation, agentId, bridge, conversationId, props.tabId, engineUp]);

  const model = useMemo(
    () =>
      bridge !== null &&
      engineUp &&
      modelClaim !== null &&
      modelClaim.activation === activation &&
      modelClaim.agentId === agentId &&
      modelClaim.conversationId === conversationId
        ? conversationModelBridge(
            bridge,
            modelClaim.token,
            JSON.stringify([activation, agentId, conversationId]),
          )
        : undefined,
    [activation, agentId, bridge, conversationId, engineUp, modelClaim],
  );

  // The reload action, as the composer sees it.
  //
  // Panes share the same command state for a home, connection and conversation.
  const reload = useMemo<ReloadTransport | undefined>(() => {
    if (reloadStore === undefined || bridge === null) return undefined;

    return {
      scopeKey: JSON.stringify([activation, reloadReading.epoch, agentId, conversationId]),
      availability: reloadReading.availability,
      run: async (): Promise<ReloadCommandResult> => {
        const held = claimRef.current;
        const epoch = reloadStore.get().epoch;

        if (
          held === null ||
          held.activation !== activation ||
          held.agentId !== agentId ||
          held.conversationId !== conversationId ||
          epoch !== reloadReading.epoch
        ) {
          return {
            kind: "refused",
            reason: "This pane has not finished binding to its conversation.",
          };
        }

        const reply = await runReload(bridge, held);
        if (claimRef.current !== held || reloadStore.get().epoch !== epoch) {
          return { kind: "unknown" };
        }
        return reply;
      },
    };
  }, [activation, agentId, bridge, conversationId, reloadReading, reloadStore]);

  // The model catalogue's own window, when the page's reading names it.
  //
  // The context view says which layer supplied the limit; when that layer is the
  // catalogue the limit *is* the model's default, which is the number a reset
  // restores. Any other source hides it -- an override or an agent's setting says
  // what this conversation uses, not what the model offers -- and the page then
  // refuses a reset rather than guessing one.
  const frameContext = useFrameContextView();

  const defaultWindow = useSyncExternalStore(
    frameContext?.subscribe ?? NO_CONTEXT_VIEW_SUBSCRIPTION,
    (): number | null => {
      const view = frameContext?.get() ?? null;

      return view !== null && view.source === "model-catalog" && view.limit !== null
        ? view.limit
        : null;
    },
    (): number | null => null,
  );

  // The context-window write, as the composer sees it.
  //
  // The pair posted is this pane's: the conversation the page draws, and the agent
  // the window's owner is resolved from. An agent this shell has not resolved is a
  // refusal rather than a write against the default one, because a window filed
  // under the wrong owner is a number the context page would then draw for a
  // conversation nobody changed.
  //
  // The presentation is the pane's claim as well. The pair alone is an assertion
  // the main process cannot attribute to a pane -- every tab of one window arrives
  // over the same sender -- so the route resolves the token this pane was issued
  // and refuses a write whose claim names another conversation or another window.
  // The token is read at write time, like the reload's, because the claim may
  // arrive after this component last rendered.
  const contextLimit = useMemo<ContextLimitTransport | undefined>(() => {
    if (bridge === null) return undefined;

    return {
      ...(defaultWindow === null ? {} : { defaultWindow }),
      write: async (conversationId, change) => {
        if (agentId === null) {
          return {
            kind: "refused",
            reason: "This window has not resolved the agent that owns its conversation.",
          };
        }

        const held = claimRef.current;

        if (held === null) {
          return {
            kind: "refused",
            reason: "This pane has not finished binding to its conversation.",
          };
        }

        try {
          const reply = await bridge.invoke(BRIDGE_CHANNEL_NAMES.contextLimit, {
            conversationId,
            agentId,
            token: held.token,
            tokens: change.tokens,
            reset: change.reset,
            override: change.override,
          });

          return readContextLimitReply(reply);
        } catch (thrown: unknown) {
          return {
            kind: "refused",
            reason: thrown instanceof Error ? thrown.message : String(thrown),
          };
        }
      },
    };
  }, [agentId, bridge, defaultWindow]);

  // Selecting a numbered topic block, as the compaction panel asks for it. The
  // rules live beside this file so they can be tested without a page: the host
  // supplies the bridge, the claim it holds and the pair it bound.
  const selectBlock = useCallback(
    (number: number) =>
      selectTopicBlock({
        bridge,
        claim: () => claimRef.current,
        conversationId,
        agentId,
        channel: BRIDGE_CHANNEL_NAMES.topicSelection,
        number,
      }),
    [agentId, bridge, conversationId],
  );

  const compaction = useMemo<CompactionTransport>(
    () => ({ ...compact, selectBlock }),
    [compact, selectBlock],
  );

  // The pending-prefix question, as the composer's caller asks it.
  //
  // Absent until this window has resolved the agent that owns the conversation:
  // the report mixes the conversation's frozen snapshot with the owning agent's
  // memory repository, and the engine keys its implicit `default` conversation by
  // agent, so the same conversation id under the wrong owner answers a different
  // report instead of failing. A page that posted half a pair would draw somebody
  // else's prefix as its own.
  const contextPending = useMemo<ConversationTransport["contextPending"]>(() => {
    if (bridge === null || agentId === null) return undefined;

    const owner = agentId;

    return {
      ask: async (id: string) => {
        try {
          const reply = await bridge.invoke(CONTEXT_PENDING_CHANNEL, {
            conversationId: id,
            agentId: owner,
          });

          return readContextPendingReply(reply);
        } catch (thrown: unknown) {
          // A call that threw is a question nobody answered, not a missing
          // capability: the engine may be too old to know the command, which
          // sends no frame at all rather than a "not supported".
          return {
            kind: "no-answer" as const,
            reason: thrown instanceof Error ? thrown.message : String(thrown),
          };
        }
      },
    };
  }, [agentId, bridge]);

  /**
   * The pane's conversation write verbs, built over the claim its bind was issued.
   *
   * The token is read at call time rather than captured: the claim is verified by
   * the main process after this component first renders, and a write presents the
   * token the route issued instead of restating a pair any caller could repeat.
   * The factory is the window's, so this file never learns which channel a write
   * travels over; the verbs it returns are mapped to the command port shapes below.
   */
  const conversationIo = useMemo(
    () => sessionCommands?.conversationIo?.(() => claimRef.current?.token ?? null),
    [sessionCommands],
  );

  // A released pane takes its write handle with it.
  useEffect(() => () => conversationIo?.dispose(), [conversationIo]);

  // The pane's target fact rides with the verbs: `selected` is the same statement
  // as "this pane does not follow the window", so its commands act on the pane's
  // own binding instead of waiting on the window's agent.
  const effectiveSessionCommands = useMemo(
    () =>
      sessionCommands === null || sessionCommands === undefined
        ? undefined
        : sessionCommandPortsForPane(sessionCommands, conversationIo, props.selected !== true),
    [conversationIo, props.selected, sessionCommands],
  );

  /** The window's rail sink for an agent-directory refresh, when it has one. */
  const agentDirectorySink = useAgentCommandDirectorySink();

  /** The skills declaration this pane contributes to its command slot. */
  const skills = useAvailableSkillsSection();
  const commandSections = useMemo(() => [skills], [skills]);
  // Read at press time, stable across renders: the token moves on a re-bind, and
  // a section that captured it would present the token of the binding before it.
  const claimToken = useCallback(() => claimRef.current?.token ?? null, []);

  /**
   * The pane's command slot, assembled by the shared composition helper.
   *
   * The helper owns the families and the receipt key; this host states only the
   * facts it alone holds -- the bridge, the confirmed pair, the home and its
   * activation, the claim token and the directory sink.
   */
  const commands = usePaneCommandSlot({
    session: effectiveSessionCommands,
    bridge,
    agentId,
    conversationId,
    home: props.draftHome?.home ?? null,
    generation: props.draftHome?.generation ?? null,
    claim: claimToken,
    supportedCommands,
    modCommands,
    modCommandView,
    sections: commandSections,
    ...(props.subagents === undefined ? {} : { subagents: props.subagents }),
    ...(props.refreshTopics === undefined ? {} : { refreshTopics: props.refreshTopics }),
    ...(props.focusToolset === undefined ? {} : { focusToolset: props.focusToolset }),
    ...(agentDirectorySink === null ? {} : { onDirectory: agentDirectorySink }),
  });

  /**
   * The key mapping one activation's drafts are stored under.
   *
   * With no scope yet the page keys its draft the way it always did; the main
   * process refuses to store an unscoped request, and the scope arrives with the
   * first ready status. Once it does, the key names the home and activation, so
   * two homes' slots and a reloaded home's slots are three different things.
   */
  const draftKeyOf = useMemo(
    () =>
      props.draftHome === null || props.draftHome === undefined
        ? workspaceDraftKey
        : draftKeyOfForScope(props.draftHome),
    [props.draftHome],
  );

  const value = useMemo<ConversationTransport>(
    () => ({
      conversationId,
      ...(agentId === null ? {} : { agentId }),
      draftKeyOf,
      ...(model === undefined ? {} : { model }),
      ...(files === undefined ? {} : { files }),
      send,
      stop,
      readDraft,
      writeDraft,
      compact: compaction,
      ...(reload === undefined ? {} : { reload }),
      ...(contextLimit === undefined ? {} : { contextLimit }),
      ...(contextPending === undefined ? {} : { contextPending }),
      ...(commands === undefined ? {} : { commands }),
    }),
    [
      conversationId,
      agentId,
      draftKeyOf,
      model,
      files,
      send,
      stop,
      readDraft,
      writeDraft,
      compaction,
      reload,
      contextLimit,
      contextPending,
      commands,
    ],
  );
  // A window with no bridge is a page that can read and not write: the refusing
  // value already says so in the shape each verb owns, and it costs no provider.
  if (bridge === null) {
    return (
      <ConversationTransportProvider value={UNAVAILABLE_TRANSPORT}>
        {props.children}
      </ConversationTransportProvider>
    );
  }

  return (
    <ConversationTransportProvider value={value}>{props.children}</ConversationTransportProvider>
  );
}
