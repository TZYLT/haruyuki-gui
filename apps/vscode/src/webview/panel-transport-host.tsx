/**
 * The panel's answer to "can this page talk?".
 *
 * Why the page does not post directly
 *   A webview's `postMessage` is the raw channel to the extension host, and its
 *   message shapes are the panel's own vocabulary -- the same one the status and
 *   the display preferences travel on. A page that posted these three messages
 *   itself would have to know that vocabulary, and it would be the only page that
 *   did.
 *
 * Why replies are matched by the request ids this page minted
 *   A draft read can outlive a conversation switch, and a later send can
 *   already be waiting when an older answer arrives. Each id names the
 *   request that can consume its reply. A host that answered sends in order
 *   before ids were added can still settle the oldest pending send.
 *
 * Why a missing send answer is still not a timeout
 *   The host may legitimately never answer a send -- the panel can be closed, and
 *   a disposed link has no document left to hear it. A refusal is not that case:
 *   the host answers a message it can name with a failure carrying the same id,
 *   which is what lets the composer leave `sending` and keep the reader's text. A
 *   timeout here would report a failure for a send the engine is still binding a
 *   runtime for.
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

import {
  ConversationTransportProvider,
  createConversationAttachments,
  createDraftShare,
  DraftShareProvider,
  type ConversationTransport,
  type ReloadCommandResult,
  type ReloadCommandState,
  type ReloadTransport,
} from "@haruyuki/ui";
import type { CompactionTransport } from "@haruyuki/ui";
import type { SendOutcome } from "@haruyuki/ui";
import type { CommandReply } from "@haruyuki/core";

import { classifyReloadReply } from "../shared/reload-result.js";
import { webviewApi } from "./bridge.js";
import { useConversationSettingsRoute } from "./conversation-settings-route.js";
import { createPanelCommands } from "./panel-commands.js";
import { createPanelCompaction } from "./panel-compaction.js";
import { createPanelContextLimit } from "./panel-context-limit.js";
import { createPanelContextPending } from "./panel-context-pending.js";
import { createPanelModel } from "./panel-model.js";
import type { SessionViewsSnapshot, SessionViewsStore } from "./session-views.js";
import type { ModCommandsView } from "./mod-commands-view.js";
import { UNSTATED_SKILLS_STATE, type SkillsStateView } from "./skills-state-view.js";
import { webviewTransport } from "./transport.js";

/**
 * The three-word answer the action reads.
 *
 * Spelled here rather than imported: the page contract types this field with its
 * own `CommandSupport`, and a value import of the page's command table would
 * pull the whole completion path into a module that only needs three strings. A
 * reading this build does not recognise is `unknown`, which is the same answer
 * as "nobody has said".
 */
type CommandSupport = "unknown" | "supported" | "unsupported";

/**
 * How long the page waits for a reload's reply.
 *
 * The legs below this one answer in a fixed order: the pipe arms the engine's
 * own family ceiling (the slash commands are the slow family, so 180 s is the
 * real bound, not the pipe's 60 s floor), the host's panel leg waits five
 * seconds longer than the pipe so the pipe's more precise `TIMEOUT` wins, and
 * this page waits a little longer again. Any of them expiring means the command
 * may already have run, which is why the answer is `unknown` rather than a
 * refusal.
 */
const RELOAD_REPLY_WAIT_MS = 190_000;

/**
 * The attachments this document is holding.
 *
 * One store for the whole document, beside the draft share and for the same
 * reason: every page and every re-bind in this panel must see the same list, and
 * a file the reader attached before a reload is still in it. Desktop keeps its
 * store at module scope too, so the two shells hold attachments the same way.
 */
const conversationFiles = createConversationAttachments();

/**
 * What a panel with no views store knows.
 *
 * A stable object, because it is read through `useSyncExternalStore` and a fresh
 * literal on every render would make the subscription re-read forever.
 */
const NO_VIEWS_SNAPSHOT: SessionViewsSnapshot = Object.freeze({
  tabActivity: null,
  pendingApprovals: Object.freeze([]),
  queuedCount: null,
  subagents: null,
  // A panel with no store has no subscription, so its context reading is the
  // page's "this surface cannot read the figures" arm rather than a skeleton.
  context: Object.freeze({ status: "unavailable" }),
  reload: null,
});

/** A store a panel without mod declarations reads: nothing, forever, stably. */
const NO_MOD_COMMANDS: ModCommandsView = {
  getSnapshot: () => null,
  subscribe: () => () => undefined,
  receive: () => undefined,
  watch: () => undefined,
  unwatch: () => undefined,
};

/** A store a panel without a skill reading reads: nothing stated, forever. */
const NO_SKILLS: SkillsStateView = {
  getSnapshot: () => UNSTATED_SKILLS_STATE,
  subscribe: () => () => undefined,
  receive: () => undefined,
  watch: () => undefined,
  unwatch: () => undefined,
};

/** The store shape a missing views store answers with: nothing, forever. */
const NO_VIEWS: Pick<SessionViewsStore, "getSnapshot" | "subscribe"> = {
  getSnapshot: () => NO_VIEWS_SNAPSHOT,
  subscribe: () => () => undefined,
};

/** One message this module posts or hears. */
type ChatMessage =
  | { readonly kind: "conversation.send"; readonly callId: string; readonly text: string }
  | { readonly kind: "conversation.stop" }
  | { readonly kind: "draft.read"; readonly requestId: string }
  | { readonly kind: "draft.write"; readonly text: string }
  | {
      readonly kind: "conversation.send.result";
      readonly callId?: string;
      readonly outcome: SendOutcome;
    }
  | {
      readonly kind: "draft.read.result";
      readonly requestId?: string;
      readonly text?: string | null;
    };

/** Props of {@link PanelTransportHost}. */
export interface PanelTransportHostProps {
  /** The conversation the host resolved, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * The agent whose runtime this page shows, once the host resolved it.
   *
   * Half of the binding the reload action is scoped by; a page that does not
   * know it yet offers no action.
   */
  readonly agentId?: string | null;
  /**
   * The session views store, when this panel has one.
   *
   * The reload advertisement arrives through it, on the same frames everything
   * else the page reads arrives on.
   */
  readonly sessionViews?: SessionViewsStore;
  /**
   * The runtime-declared mod commands, when this panel has their store.
   *
   * A document without one reads no words and offers none: the page then draws
   * only the command tree's own paths.
   */
  readonly modCommandsView?: ModCommandsView;
  /**
   * The runtime-declared skills, when this panel has their store.
   *
   * A document without one draws every skill command as unstated: the page then
   * words the listing as "the runtime has not answered" rather than as an agent
   * that has none.
   */
  readonly skillsStateView?: SkillsStateView;
  /** The page subtree. */
  readonly children: ReactNode;
}

/**
 * Post one message to the extension host, when this page is a webview.
 *
 * @param message the message to post
 */
function post(message: ChatMessage): void {
  postRaw(message);
}

/**
 * Post one message of any vocabulary this document speaks.
 *
 * The model family has its own message shape in `../shared/model-messages.js`;
 * posting it through the chat-typed wrapper would mean casting a value the two
 * modules already agree on, so the raw poster is what that family uses.
 *
 * @param message the message to post
 */
function postRaw(message: unknown): void {
  webviewApi()?.postMessage(message);
}

/**
 * The last number this document gave a draft read.
 *
 * A document's reads are what the names have to be unique among, and the counter
 * outlives a remount of the provider so a name is never handed out twice in the
 * same document -- an answer to the first mount's ask must not settle the second
 * mount's.
 */
let draftReadSeq = 0;

/**
 * Name one draft read.
 *
 * @returns a name no earlier read in this document used
 */
function mintDraftReadId(): string {
  draftReadSeq += 1;

  return `draft-read-${draftReadSeq}`;
}

/**
 * Provide the conversation page's transport inside a panel.
 *
 * @param props the conversation and the subtree
 * @returns the provider element
 */
export function PanelTransportHost(props: PanelTransportHostProps): ReactElement {
  const [share] = useState(createDraftShare);
  const latestRevision = useRef(0);
  /**
   * The sends waiting for the host's word, by the id this page minted for each.
   *
   * A map rather than one slot: the composer can be told to send twice (a queued
   * follow-up is a real thing the engine does), and a single slot would overwrite
   * the first promise, which then never settles and leaves its caller awaiting
   * forever. The id keeps the answers aligned with their asks even when one of
   * them arrives late.
   */
  const pendingSend = useRef(new Map<string, (outcome: SendOutcome, stored: boolean) => void>());

  /** The last id this page minted for a send. */
  const sendSeq = useRef(0);

  /**
   * The draft reads this page is waiting on, by the name each ask gave itself.
   *
   * A map rather than one slot: a restore can still be on the disk when the
   * reader switches conversation, so two asks can be in flight. One slot let the
   * older answer settle the newer ask -- a conversation marked as having no draft
   * because a different one had none, and the newer answer then thrown away
   * because the slot it belonged to was already spent.
   *
   * Both halves are kept because "the host could not read the store" is not
   * "there is no stored draft": the page records the second as a fact about the
   * conversation, and a failure recorded that way would keep a sentence the
   * reader still has on disk from ever being handed back.
   */
  const pendingReads = useRef<
    Map<
      string,
      {
        readonly resolve: (text: string | null) => void;
        readonly reject: (error: Error) => void;
      }
    >
  >(new Map());

  /** The store the advertisement arrives through; a no-op one when absent. */
  const views = props.sessionViews ?? NO_VIEWS;

  const viewsSnapshot = useSyncExternalStore(views.subscribe, views.getSnapshot, views.getSnapshot);

  const agentId = props.agentId ?? null;

  /** This document's one bridge; the receipt is already routed into it. */
  const bridge = webviewTransport().bridge;

  /**
   * The host's reload receipt, as this document hears it.
   *
   * Read through the bridge rather than through a store of its own: the message is
   * already routed there, and a panel that kept a second copy would have two
   * answers to "is this conversation reloading" the moment one of them missed a
   * frame. The bridge hands back the same object until a newer message arrives, so
   * this subscription re-renders exactly once per receipt.
   */
  const hostReloadState = useSyncExternalStore(
    bridge.subscribe,
    bridge.lastReloadState,
    bridge.lastReloadState,
  );

  /**
   * The panel's compaction sender.
   *
   * Built once for the life of the document: it owns the call ids it mints and
   * the timers it set, so a second instance would answer the same reply twice.
   * A post that cannot leave (the panel closed between the click and the write)
   * throws, which the sender turns into a failed phase rather than a wait it
   * can never end.
   */
  const compaction = useMemo(
    () =>
      createPanelCompaction({
        post: (message) => {
          const api = webviewApi();

          if (api === null) throw new Error("this page is not a panel");

          api.postMessage(message);
        },
        // The page cannot know which agent owns the conversation it draws; the
        // session resolved that pair when it adopted the host's identity.
        resolveAgentId: () => webviewTransport().conversation.identity()?.agentId ?? null,
      }),
    [],
  );

  /**
   * This document's model control, once the host resolved a binding.
   *
   * Built per binding rather than per document: a different agent or conversation
   * is a different scope, and a late answer to the previous pair's request must
   * not settle a request made for the new one. With no binding there is no
   * transport, and the page draws no model control rather than one that would
   * have to guess which conversation it acts on.
   */
  const model = useMemo(() => {
    if (agentId === null || props.conversationId === null) return undefined;

    return createPanelModel({
      post: postRaw,
      agentId,
      conversationId: props.conversationId,
    });
  }, [agentId, props.conversationId]);

  useEffect(() => () => model?.dispose(), [model]);

  /**
   * This document's pending-prefix reader, once the host resolved a binding.
   *
   * Built per binding rather than per document for the same reason as the model
   * control: a different agent or conversation is a different scope, and a late
   * answer to the previous pair's request must not settle a request made for the
   * new one. With no binding there is no reader, and the page says it has no
   * route rather than drawing an empty report nobody produced.
   */
  const contextPending = useMemo(() => {
    if (agentId === null || props.conversationId === null) return undefined;

    return createPanelContextPending({
      post: postRaw,
      agentId,
      conversationId: props.conversationId,
    });
  }, [agentId, props.conversationId]);

  useEffect(() => () => contextPending?.dispose(), [contextPending]);

  /**
   * The model catalogue's own window, when the page's reading names it.
   *
   * The context view says which layer supplied the limit; when that layer is the
   * catalogue the limit *is* the model's default, which is the number a reset
   * restores. Any other source hides it -- an override or an agent's setting says
   * what this conversation uses, not what the model offers -- and the page then
   * refuses a reset rather than guessing one. Read as a number through the
   * store's subscription so a frame that does not move it cannot rebuild the
   * transport under a write that is still running.
   */
  const defaultWindow = useSyncExternalStore(
    views.subscribe,
    (): number | null => {
      const reading = views.getSnapshot().context;

      return reading.status === "ready" &&
        reading.view.source === "model-catalog" &&
        reading.view.limit !== null
        ? reading.view.limit
        : null;
    },
    (): number | null => null,
  );

  /**
   * This document's context-window write, once the host resolved a binding.
   *
   * Built per binding rather than per document for the same reason as the model
   * control: a different agent or conversation is a different scope, and a late
   * answer to the previous pair's write must not settle a write made for the new
   * one. With no binding there is no write, and the page reports that it is not
   * wired here rather than sending the line as a message the engine would read as
   * prose.
   */
  const contextLimit = useMemo(() => {
    if (agentId === null || props.conversationId === null) return undefined;

    return createPanelContextLimit({
      post: postRaw,
      agentId,
      conversationId: props.conversationId,
      ...(defaultWindow === null ? {} : { defaultWindow }),
    });
  }, [agentId, props.conversationId, defaultWindow]);

  useEffect(() => () => contextLimit?.dispose(), [contextLimit]);

  /**
   * This document's command channel, once the host resolved a binding.
   *
   * Built per binding rather than per document for the same reason as the model
   * control: a command run belongs to the pair it was issued against, so a reply
   * that arrives after the reader switched away is dropped instead of settling an
   * ask made on the new pair. With no binding there is no channel, and the page
   * then reports that the action is not wired here rather than sending it under a
   * target this page cannot name.
   */
  const commandsEpoch = viewsSnapshot.reload?.epoch;
  // The host's `/clear` verdict, read off the status message it publishes beside
  // the phase: the proof is the host's backend and engine build, so this document
  // only carries the answer. A message this build cannot read is refused by the
  // bridge, which leaves the previous verdict until a newer readable one arrives.
  const bridgeSnapshot = useSyncExternalStore(bridge.subscribe, bridge.snapshot, bridge.snapshot);
  const clearSupported = bridgeSnapshot.status?.clear?.support === "supported";
  const panelCommands = useMemo(() => {
    if (agentId === null || props.conversationId === null) return undefined;

    return createPanelCommands({
      post: postRaw,
      scope: { agentId, conversationId: props.conversationId },
      ...(commandsEpoch === undefined ? {} : { epoch: commandsEpoch }),
      clearSupported,
    });
  }, [agentId, clearSupported, commandsEpoch, props.conversationId]);

  useEffect(() => () => panelCommands?.dispose(), [panelCommands]);

  /**
   * The runtime's own command words: subscribed per binding, because a
   * declaration belongs to one agent's runtime and one conversation. The words
   * arrive on the same frames everything else the page reads arrives on.
   */
  const modView = props.modCommandsView ?? NO_MOD_COMMANDS;
  const modWords = useSyncExternalStore(
    modView.subscribe,
    modView.getSnapshot,
    modView.getSnapshot,
  );

  useEffect(() => {
    if (agentId === null || props.conversationId === null) return;

    modView.watch("mod-commands", agentId, props.conversationId);

    return () => modView.unwatch("mod-commands");
  }, [modView, agentId, props.conversationId]);

  // The settings entry this document offers its command line. The settings page
  // opens in a document of its own and mounts its own providers there, so what a
  // conversation command needs is the host's pair and the routes this build
  // draws -- not the page's verbs.
  const settingsRoute = useConversationSettingsRoute(
    agentId,
    props.conversationId,
    commandsEpoch ?? 0,
  );

  /**
   * The command transport with the runtime's words merged in.
   *
   * The page names a mod command by its id in the command tree; the channel's
   * wire path carries the `mod.` prefix. The merge adds the words and routes a
   * word to that path, and hands every other path to the base transport exactly
   * as before, so this seam cannot change an action it does not own.
   */
  const commandsTransport = useMemo(() => {
    if (panelCommands === undefined) return undefined;

    const words = modWords ?? [];

    const base = { ...panelCommands.transport, settings: settingsRoute };

    if (words.length === 0) return base;

    return {
      ...base,
      runtimeWords: [...(base.runtimeWords ?? []), ...words],
      supports: (path: string): boolean =>
        base.supports(path) || words.some((word) => word.id === path),
      run: (path: string, args: string) =>
        words.some((word) => word.id === path)
          ? base.run(`mod.${path}`, args)
          : base.run(path, args),
    };
  }, [panelCommands, modWords, settingsRoute]);

  // The runtime's declared skills for this binding. The host posts one state per
  // change, so this seam follows the pair and offers every message; the store
  // beside it decides which states belong to the conversation on screen.
  const skillsView = props.skillsStateView ?? NO_SKILLS;
  const skillsState = useSyncExternalStore(
    skillsView.subscribe,
    skillsView.getSnapshot,
    skillsView.getSnapshot,
  );

  useEffect(() => {
    if (agentId === null || props.conversationId === null) return;

    skillsView.watch(agentId, props.conversationId);

    return () => skillsView.unwatch();
  }, [skillsView, agentId, props.conversationId]);

  /**
   * The transported verbs with the runtime's skill declaration attached.
   *
   * The page's `/skill list` reads `availableSkills` off the transport it is
   * handed, so the declaration joins here rather than inside the command
   * channel: the host stays the only reader of the selector, and this is a
   * value carried through, not a second copy of the state. A reading of
   * "nothing stated" attaches nothing, and the page's own fallback words it.
   */
  const commandsWithSkills = useMemo(() => {
    if (commandsTransport === undefined) return undefined;
    if (skillsState.declaration === null) return commandsTransport;

    return { ...commandsTransport, availableSkills: skillsState.declaration };
  }, [commandsTransport, skillsState.declaration]);

  useEffect(() => {
    // The answer to a send, or to a draft read. One listener for both because a
    // panel has one page and the kinds do not overlap. Compaction replies are
    // handed to the sender, which pairs them by the call id it minted.
    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data;

      if (typeof data !== "object" || data === null) return;

      const kind = (data as { kind?: unknown }).kind;

      if (kind === "compaction.reply") {
        compaction.receive(data);

        return;
      }

      // The pending-prefix family names one of its own requests or nothing, so the
      // reader is offered every message and refuses the ones it does not own.
      contextPending?.receive(data);

      // The context-window family does the same; a message of either family is
      // ignored by the other.
      contextLimit?.receive(data);

      // A command's answer names the ask it settles, and the reader refuses the
      // kinds that are not this family. Offered here rather than routed by the
      // bridge: the envelope it knows belongs to commands the page cannot build.
      panelCommands?.receive(data);

      // The skill reading is not offered here. Its store is attached to the
      // document's earliest message listener, before this component mounts, so
      // a state the host posts in answer to the first announcement is held
      // rather than lost; offering the same message twice would be a second
      // reader of the family for no gain.

      if (
        kind === "conversation.model.result" ||
        kind === "conversation.model.writing" ||
        kind === "conversation.model.reset"
      ) {
        model?.receive(data);

        return;
      }

      if (kind === "conversation.send.result") {
        const outcome = (data as { outcome?: unknown }).outcome;
        const callId = (data as { callId?: unknown }).callId;
        const waiting = pendingSend.current;

        // The answer settles the ask it names. An answer with no id is a host
        // from before ids existed, which answered in ask order, so it settles the
        // oldest. Anything else -- a late reply from a send the reader already
        // gave up on -- resolves nothing, which is what keeps it from clearing a
        // box the reader has since typed into.
        const key =
          typeof callId === "string"
            ? waiting.has(callId)
              ? callId
              : undefined
            : waiting.keys().next().value;

        if (key === undefined) return;

        const settle = waiting.get(key);

        waiting.delete(key);
        settle?.(
          readOutcome(outcome),
          (data as { attachmentStored?: unknown }).attachmentStored === true,
        );

        return;
      }

      if (kind === "draft.snapshot") {
        const { conversationId, revision, text } = data as Record<string, unknown>;

        if (
          typeof conversationId === "string" &&
          conversationId !== "" &&
          typeof revision === "number" &&
          revision > latestRevision.current &&
          typeof text === "string"
        ) {
          latestRevision.current = revision;
          share.set(conversationId, text);
        }
        return;
      }

      if (kind === "draft.read.result") {
        const { requestId, text: loaded } = data as {
          readonly requestId?: unknown;
          readonly text?: unknown;
        };

        // An answer that names no ask this document made is not this document's
        // answer: the ask was cancelled by a re-bind, or belongs to a page that is
        // gone. Dropping it is what keeps it from filling the box the reader is
        // typing in now, and is why the name is read before the text is.
        if (typeof requestId !== "string") return;

        const settle = pendingReads.current.get(requestId);

        if (settle === undefined) return;

        pendingReads.current.delete(requestId);

        // A string is the stored text and `null` is a completed read of none.
        // Anything else -- including a message that lost its `text` entirely, or
        // carries a shape this build does not recognise -- is the host saying it
        // could not answer. Rejecting leaves the page's slot unread, which is the
        // truth, and keeps the draft that is still on disk restorable; resolving
        // `null` here would mark the conversation as having no draft at all.
        if (typeof loaded === "string" || loaded === null) settle.resolve(loaded);
        else settle.reject(new Error("the panel could not read the stored draft"));
      }
    };

    // The webview's own channel: the host posts into the document with
    // `postMessage`, which arrives here as a message event.
    globalThis.addEventListener?.("message", onMessage);

    return () => {
      globalThis.removeEventListener?.("message", onMessage);
    };
  }, [compaction, contextLimit, contextPending, model, panelCommands, share]);

  useEffect(() => () => compaction.dispose(), [compaction]);

  const send = useCallback((text: string): Promise<SendOutcome> => {
    const api = webviewApi();

    if (api === null) {
      return Promise.resolve({ kind: "failed", reason: "this page is not a panel" });
    }

    return new Promise<SendOutcome>((resolve) => {
      sendSeq.current += 1;

      const callId = `panel-send-${String(sendSeq.current)}`;

      pendingSend.current.set(callId, (outcome) => {
        resolve(outcome);
      });
      api.postMessage({ kind: "conversation.send", callId, text });
    });
  }, []);

  const stop = useCallback((): void => {
    post({ kind: "conversation.stop" });
  }, []);

  const readDraft = useCallback((): Promise<string | null> => {
    const api = webviewApi();

    // Asked every time rather than served from a copy: the host owns the file, and
    // a page that cached it would show a draft the reader had since cleared in
    // another window.
    if (api === null) return Promise.resolve(null);

    return new Promise<string | null>((resolve, reject) => {
      const requestId = mintDraftReadId();

      // Registered before the ask leaves, so an answer that comes back in the
      // same tick already has its slot.
      pendingReads.current.set(requestId, { resolve, reject });
      api.postMessage({ kind: "draft.read", requestId });
    });
  }, []);

  const writeDraft = useCallback((_id: string, text: string): Promise<void> => {
    post({ kind: "draft.write", text });

    return Promise.resolve();
  }, []);

  /**
   * The files this document may attach, and the send that carries them.
   *
   * The memory store is the shared one, so the attach control, the tray and the
   * send all read the same list. A send names itself like any other, and the
   * host's answer says both what the engine did with the message and whether the
   * files were stored as previewed -- the page clears the list only on the second.
   */
  const files = useMemo<ConversationTransport["files"]>(() => {
    if (agentId === null || props.conversationId === null) return undefined;

    return {
      memory: conversationFiles,
      send: (text, parts) => {
        const api = webviewApi();

        if (api === null) {
          return Promise.resolve({
            outcome: { kind: "failed", reason: "this page is not a panel" },
            stored: false,
          });
        }

        return new Promise((resolve) => {
          sendSeq.current += 1;

          const callId = `panel-files-${String(sendSeq.current)}`;

          pendingSend.current.set(callId, (outcome, stored) => {
            resolve({ outcome, stored });
          });
          api.postMessage({ kind: "conversation.send", callId, text, attachments: parts });
        });
      },
    };
  }, [agentId, props.conversationId]);

  /**
   * The three compaction steps, mapped onto the sender.
   *
   * The page names the conversation and, when it knows one, the agent that owns
   * it. The empty string means "this page cannot say"; it is passed through
   * unchanged rather than guessed, and the sender refuses a prepare without an
   * owner because the engine cannot resolve the conversation without one.
   */
  const compact = useMemo<CompactionTransport>(
    () => ({
      ...(panelCommands === undefined ? {} : { selectBlock: panelCommands.selectTopic }),
      prepare: (target) =>
        compaction.prepare({
          conversationId: target.conversationId,
          agentId: target.agentId ?? "",
        }),
      commit: (target) =>
        compaction.commit({
          conversationId: target.conversationId,
          prepareId: target.prepareId,
          ...(target.blockIndex === undefined ? {} : { blockIndex: target.blockIndex }),
        }),
      cancel: (target) =>
        compaction.cancel({
          conversationId: target.conversationId,
          prepareId: target.prepareId,
        }),
    }),
    [compaction, panelCommands],
  );

  /**
   * The reload action for the binding this panel shows.
   *
   * The scope key names the pair the action is about (agent plus conversation),
   * not the document: two mirrors of one conversation share it, and a switch of
   * either half produces a different one. The `run` closure captures the binding
   * - agent, conversation and the connection generation the advertisement was
   * read in - when it is created, so a reply can never be attributed to a
   * binding that was not the one asking.
   */
  const reading = viewsSnapshot.reload;
  const availability: CommandSupport =
    agentId !== null && reading !== null && reading.agentId === agentId
      ? reading.availability
      : "unknown";
  const scopeKey = `${agentId ?? "no-agent"}:${props.conversationId ?? "no-conversation"}`;

  const runReload = useCallback(async (): Promise<ReloadCommandResult> => {
    const capturedAgent = agentId;
    const capturedConversation = props.conversationId;
    const captured = views.getSnapshot().reload;

    if (capturedAgent === null || capturedConversation === null) {
      return { kind: "refused", reason: "this panel has no conversation to reload" };
    }

    if (captured === null || captured.agentId !== capturedAgent) {
      return { kind: "refused", reason: "the runtime has not answered for this conversation" };
    }

    if (captured.availability !== "supported") {
      return { kind: "refused", reason: "the runtime has not advertised the reload command" };
    }

    // An intent, not a command: the command envelope belongs to a Node package
    // this browser bundle cannot import. The host builds the call from these two
    // ids after checking them against the binding it trusts.
    const reply = await answerWithin(
      webviewTransport().bridge.invokeReload({
        agentId: capturedAgent,
        conversationId: capturedConversation,
      }),
      RELOAD_REPLY_WAIT_MS,
    );

    // The binding may have moved while the command was in flight: a different
    // agent, a different conversation, or a new connection generation. The reply
    // belongs to the binding that asked, so it is dropped rather than written
    // into whatever the reader is looking at now.
    const now = views.getSnapshot().reload;

    if (now === null || now.agentId !== capturedAgent || now.epoch !== captured.epoch) {
      return { kind: "unknown" };
    }

    return resultOf(reply);
  }, [agentId, props.conversationId, views]);

  /**
   * The host's receipt for the binding this panel is showing.
   *
   * `null` when the last receipt the document heard was about another binding: a
   * state for a conversation this panel is not showing is not this panel's state,
   * and drawing it would tell the reader something happened here that did not.
   */
  const receiptState: ReloadCommandState | null =
    hostReloadState !== null &&
    hostReloadState.agentId === agentId &&
    hostReloadState.conversationId === props.conversationId
      ? hostReloadState.state
      : null;

  const reload = useMemo<ReloadTransport>(
    () => ({ scopeKey, availability, receipt: { state: receiptState }, run: runReload }),
    [scopeKey, availability, receiptState, runReload],
  );

  const value = useMemo<ConversationTransport>(
    () => ({
      conversationId: props.conversationId,
      // The trusted owner the host resolved, when it knows one. The page's own
      // params answer for a pane opened on another conversation; this is the
      // ordinary case, where the shell's pair is the page's and the attach
      // control has no params to read.
      ...(agentId === null ? {} : { agentId }),
      send,
      stop,
      readDraft,
      writeDraft,
      compact,
      reload,
      ...(model === undefined ? {} : { model: model.transport }),
      ...(contextPending === undefined ? {} : { contextPending: contextPending.transport }),
      ...(contextLimit === undefined ? {} : { contextLimit: contextLimit.transport }),
      ...(commandsWithSkills === undefined ? {} : { commands: commandsWithSkills }),
      ...(files === undefined ? {} : { files }),
      liveDrafts: true,
    }),
    [
      props.conversationId,
      agentId,
      send,
      stop,
      readDraft,
      writeDraft,
      compact,
      reload,
      model,
      contextPending,
      contextLimit,
      commandsWithSkills,
      files,
    ],
  );

  return (
    <DraftShareProvider share={share}>
      <ConversationTransportProvider value={value}>{props.children}</ConversationTransportProvider>
    </DraftShareProvider>
  );
}

/**
 * Wait for a reply, or answer nothing when the budget runs out.
 *
 * The host may never answer a command: the panel can be closed, the link
 * disposed, or the child gone. A promise that waited forever would leave the
 * caller's button spinning, and a rejection would be a second failure shape for
 * one condition - so the budget resolves `null`, which the caller reads as
 * "unknown".
 *
 * @param answer the bridge's promise
 * @param budgetMs how long to wait
 * @returns the reply, or `null` when none arrived in time
 */
function answerWithin(
  answer: Promise<CommandReply>,
  budgetMs: number,
): Promise<CommandReply | null> {
  return new Promise<CommandReply | null>((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, budgetMs);

    void answer.then(
      (reply) => {
        clearTimeout(timer);
        resolve(reply);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * What the engine said, as the action's result.
 *
 * A timeout or an unreadable reply is `unknown`, not a failure: the command may
 * have run, and claiming it did not is the one thing a reader would act on. A
 * refusal - the shell's, the command layer's or the engine's - is a fact that
 * nothing ran, so it carries the engine's own words when it has them.
 *
 * @param reply the bridge's answer, or `null` when the budget ran out
 * @returns the result the action resolves with
 */
function resultOf(reply: CommandReply | null): ReloadCommandResult {
  // One table, shared with the host's mirror: the page and the receipt it hears
  // must not disagree about what a lost link means.
  return classifyReloadReply(reply);
}

/**
 * Read one send outcome off an untrusted answer.
 *
 * @param value whatever the host posted
 * @returns the outcome, defaulting to a failure that says so
 */
function readOutcome(value: unknown): SendOutcome {
  if (typeof value !== "object" || value === null) {
    return { kind: "failed", reason: "the panel answered nothing" };
  }

  const record = value as { readonly kind?: unknown; readonly reason?: unknown };

  if (record.kind === "accepted" || record.kind === "queued") return { kind: record.kind };

  return {
    kind: "failed",
    reason: typeof record.reason === "string" ? record.reason : "the panel refused the message",
  };
}
