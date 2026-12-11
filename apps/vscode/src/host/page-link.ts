/**
 * Assembling one page's directions.
 *
 * Why this is its own module
 *   A page's link is not one object but five, built in a fixed order that exists
 *   for one reason: the frame subscription has to exist before the child is ever
 *   started, because a frame that arrives with nothing subscribed is lost. That
 *   order is the most delicate thing in the assembly, so the transport channels
 *   that carry it live in `./page-link-wire.ts`, the chat vocabulary in
 *   `./page-link-chat.ts`, the reload receipt in `./page-link-reload.ts` and the
 *   dependencies it is all built from in `./page-link-contract.ts`. What is left
 *   here is the order itself and the document's lifetime.
 *
 * Why the dependencies are passed in rather than reached for
 *   This file owns no state: which core to subscribe to, which feed to answer
 *   from, which store holds the preferences, and which map to register in all
 *   belong to the assembly's lifetime, not to one page's.
 *
 * Why disposal drops by identity
 *   A rebuild disposes the previous page's link *after* the new one exists, so an
 *   unconditional clear would wipe the document that just replaced it. The same
 *   rule applies to the page map and to both poster families.
 *
 * Why the key is the page plus its instance
 *   A page id names a page, and the host can now show two documents of one page.
 *   Keying this file's map and both poster families by the page alone made the
 *   second document dispose the first one's link -- and the first tab then stayed
 *   on screen with no forwarders and no posters, which is a panel that looks
 *   connected and hears nothing. The slot is therefore the panel host's own
 *   instance key, threaded through the factory rather than re-derived here, and
 *   the same slot helper keys every collection that answers "which document".
 */

import type { PageId } from "@haruyuki/ui";

import { createOutbox } from "./command-path.js";
import type { HostOutbox } from "./command-path.js";
import { createContextLimitChannel } from "./context-limit-channel.js";
import { createContextPendingChannel } from "./context-pending-channel.js";
import { createDraftPageChannel } from "./draft-page-channel.js";
import { createLinkDraftConsumption } from "./draft-consumption-wiring.js";
import type { DraftReader } from "./draft-sync.js";
import { createModelChannel } from "./model-channel.js";
import { createPageDirections } from "./page-directions.js";
import { createPageLinkActions } from "./page-link-actions.js";
import { createPageLinkChat } from "./page-link-chat.js";
import type {
  ConversationPageLinkDeps,
  PageLinkDeps,
  PageLinkDocument,
  PageLinkReaders,
} from "./page-link-contract.js";
import { createPageLinkReload } from "./page-link-reload.js";
import { createPageLinkWire } from "./page-link-wire.js";
import type { PanelLink } from "./panel.js";
import { createPanelCommandRunner } from "./panel-command-runner.js";
import type { StatusMessage } from "./panel-messages.js";
import { instanceSlot } from "./page-posters.js";

export type {
  ConversationPageLinkDeps,
  PageLinkDeps,
  PageLinkReaders,
} from "./page-link-contract.js";

/**
 * Build one page's link.
 *
 * The return value is registered in `deps.links` before it is returned, so the
 * page that is about to render is already findable by the teardown that may
 * arrive first.
 *
 * @param deps the assembly's lifetime objects
 * @param readers the two message readers
 * @param concrete the panel the document lives in
 * @param pageId which page this link serves
 * @param instanceKey which document of that page, exactly as the panel host
 *   computed it; `null` for a page that has only one
 * @returns the link, already registered
 */
export function createPageLink(
  deps: PageLinkDeps,
  readers: PageLinkReaders,
  concrete: PageLinkDocument,
  pageId: PageId,
  instanceKey: string | null,
): PanelLink {
  const post = (message: unknown): void => {
    concrete.webview.postMessage(message);
  };

  /**
   * This document's slot in the page map and in the action fence.
   *
   * The panel host's own instance key, threaded through the factory rather than
   * re-derived here; `null` for a page that has only one.
   */
  const slot = instanceSlot(instanceKey);

  // The mirror writes this document's text under the activation the assembly
  // supplies, and tracks it by the panel host's own instance key: the activation
  // is what keeps two homes' drafts apart, and the key is what lets a closing
  // document flush only the text it accepted.
  const draftReader: DraftReader = {
    target: () => deps.conversation.identity,
    post,
    ...(instanceKey === null ? {} : { instanceId: instanceKey }),
    ...(deps.draftActivation === undefined ? {} : { activation: deps.draftActivation }),
  };
  const undraft = deps.draftSync?.connect(draftReader);

  // The draft half of the page's chat vocabulary: the mirror when this build has
  // one, the engine's own store when it does not, and an answer to every ask.
  const draftChannel = createDraftPageChannel({
    post,
    closed: () => closed,
    identity: () => deps.conversation.identity,
    writable: () => deps.writable?.() !== false,
    ...(deps.draftSync === undefined ? {} : { draftSync: deps.draftSync, draftReader }),
    ...(deps.chat === undefined ? {} : { chat: deps.chat }),
  });

  // A navigating command consumes the draft it was typed into, and only this
  // side still knows that draft once the document that typed it is gone.
  const draftConsumption =
    deps.draftSync === undefined || deps.draftActivation === undefined
      ? null
      : createLinkDraftConsumption({
          host: deps.links,
          instance: slot,
          sync: deps.draftSync,
          identity: () => deps.conversation.identity,
          activation: deps.draftActivation,
          active: () => deps.writable?.() !== false,
          log: (code, detail) => deps.log.event(code, detail),
        });

  // The reload receipt this document listens for. Connected before anything can
  // post, so a document opened while a reload is running is told so on arrival
  // rather than drawing an idle command. Its reader is the same pair of facts as
  // the draft mirror's; only the messages it is handed differ.
  const unreload = deps.reloadSync?.connect({
    target: () => deps.conversation.identity,
    post,
  });

  let closed = false;

  const pathLog = (code: string, detail?: Record<string, unknown>): void => {
    deps.log.event(code, detail);
  };

  // 1. Where frames and replies leave this host.
  //
  // Wrapped rather than used directly: the reload receipt has to be updated from
  // the same reply the page receives, and the reply is the only place the two
  // facts meet. Every other message goes through untouched, which keeps this
  // wrapper a single narrow concern instead of a second outbox.
  const replies = createOutbox(post, pathLog);
  const reload = createPageLinkReload({
    ...(deps.reloadSync === undefined ? {} : { reloadSync: deps.reloadSync }),
    binding: () => deps.conversation.identity,
  });

  const outbox: HostOutbox = {
    postFrame: (channel, payload) => {
      replies.postFrame(channel, payload);
    },
    postReply: (callId, reply) => {
      // The receipt is published to every document showing the binding before the
      // sender's own reply goes out, so a mirror cannot observe the reply first
      // and the receipt second.
      reload.settle(callId, reply);

      // The sender's draft is still settled by this reply, on its own id: the
      // receipt is a mirror-facing fact and never a substitute for the answer.
      replies.postReply(callId, reply);
    },
  };

  // 2-6. The transport channels, in the order the contract requires. Built by
  //      `./page-link-wire.ts`, which states why each one exists and what the
  //      subscription discipline is; this file owns where the results are used
  //      and when they are released.
  const wire = createPageLinkWire({
    core: deps.core,
    conversation: deps.conversation,
    post,
    outbox,
    shellLog: deps.log,
    log: pathLog,
    ...(deps.draftActivation === undefined ? {} : { draftActivation: deps.draftActivation }),
  });

  // 6b. The page directions this document owns: the search, memory, topic, dream
  //     and schedule families, plus the conversation page's inbound pointer and
  //     the context page's quota reading. Built by `./page-directions.js`, which
  //     states the per-page rules; this link owns where the result is used and
  //     when it is released.
  const {
    searchPage,
    memoryPage,
    topicPage,
    dreamPage,
    schedulePage,
    concurrencyPage,
    revealPage,
    contextPage,
  } = createPageDirections({
    pageId,
    post,
    invoke: (call) => deps.core.invoke(call),
    binding: () => deps.conversation.identity,
    onBindingChange: (listener) => deps.conversation.subscribe(listener),
    // The concurrent-work page's two lists are subscriptions: the child's store
    // holds the engine's queue and run list, and the link's own frame tap is the
    // one subscription every reading behind it already shares.
    sessionRequest: (payload) => deps.core.sessionRequest(payload),
    frames: wire.frames.port,
    // A replaced child has no subscriptions, so the page that subscribes for
    // itself is told when a new one reaches `ready`.
    onStatus: (listener) =>
      deps.core.onStatus?.((status) => listener({ phase: status.phase })) ?? (() => undefined),
    log: pathLog,
    ...(deps.topicSaveFile === undefined ? {} : { saveFile: deps.topicSaveFile }),
    ...(deps.searchHits === undefined ? {} : { searchHits: deps.searchHits }),
    ...(deps.searchScope === undefined ? {} : { searchScope: deps.searchScope }),
    ...(deps.scheduleOpen === undefined ? {} : { scheduleOpen: deps.scheduleOpen }),
    ...(deps.memoryResetBackup === undefined ? {} : { memoryResetBackup: deps.memoryResetBackup }),
    ...(deps.documentVisible === undefined ? {} : { visible: deps.documentVisible }),
    ...(deps.observeSchedule === undefined ? {} : { observeSchedule: deps.observeSchedule }),
    ...(deps.observeDream === undefined ? {} : { observeDream: deps.observeDream }),
  });

  // 7. The three actions two documents can press at once, and the summarizer's
  //    channel in front of which the fence sits. Its own channel rather than the
  //    command path because the three steps share a handle: `prepare` mints it and
  //    `commit` or `cancel` spends it -- and because the family's ceiling is three
  //    minutes, well past the command path's own. The stop, the approval answer and
  //    the compaction step each submit through the one shared fence before any
  //    command is built.
  const actions = createPageLinkActions({
    ...(deps.actionFence === undefined ? {} : { fence: deps.actionFence }),
    ...(deps.draftActivation === undefined ? {} : { activation: deps.draftActivation }),
    target: () => deps.conversation.identity,
    instanceId: slot,
    invoke: (call) => deps.core.invoke(call),
    stop: () => deps.chat?.stop(),
    post,
    log: pathLog,
  });

  // 8. The model family: a reading, the catalogue, and one write per binding.
  //
  // Only when the window supplied the shared write table. The command path is
  // deliberately not used for these: the model catalogue and the conversation
  // read are settings-route capabilities a generic dispatch would refuse, and the
  // write has to be single-flight across every mirror of the conversation, which
  // is what the table decides before any command is built.
  const modelChannel =
    deps.modelSync === undefined
      ? null
      : createModelChannel({
          invoke: (call) => deps.core.invoke(call),
          target: () => deps.conversation.identity,
          ...(deps.draftActivation === undefined ? {} : { activation: deps.draftActivation }),
          sync: deps.modelSync,
          post,
          log: pathLog,
        });

  // 9. The pending-prefix family: one read per request, asked from the pair this
  //    link's feed resolved and fenced by the activation the link belongs to. No
  //    shared table: two documents asking is two reads, and neither blocks the
  //    other.
  const contextPendingChannel = createContextPendingChannel({
    invoke: (call) => deps.core.invoke(call),
    target: () => deps.conversation.identity,
    ...(deps.draftActivation === undefined ? {} : { activation: deps.draftActivation }),
    post,
    log: pathLog,
  });

  // 10. The context-window write: its own channel for the same reason as the
  //     pending read, and because the pair it acts on is this link's binding. The
  //     engine write is the shared core call, so the two shells cannot disagree
  //     about which entity a window belongs to; the session store's filing is the
  //     core child's, beside the other completions it already files.
  const contextLimitChannel = createContextLimitChannel({
    invoke: (call) => deps.core.invoke(call),
    target: () => deps.conversation.identity,
    ...(deps.draftActivation === undefined ? {} : { activation: deps.draftActivation }),
    post,
    log: pathLog,
  });

  // Released BEFORE the new poster is installed, because the previous handle's
  // `dispose` clears its own poster as part of letting go. The other order looks
  // identical and silently leaves every later status with nowhere to go.
  //
  // Only THIS document's handle: the previous link of the same page and the same
  // instance is replaced, and a different instance of that page keeps its own.
  // Replacing by page alone disposed a second conversation's neighbour and left
  // the first tab connected-looking and deaf.
  deps.links.get(pageId)?.get(slot)?.dispose();

  // The one message the outbox's shape has no room for. Bound per document: a
  // poster kept from a closed document writes nowhere.
  const mine = (message: StatusMessage): void => {
    deps.rememberStatus(message);
    post(message);
  };

  deps.statusPosters.set(pageId, instanceKey, mine);
  deps.prefsPosters.set(pageId, instanceKey, post);

  // The chat half: send, stop and the draft the page is typing into. Built by
  // `./page-link-chat.ts`, which states why every branch owes the page an answer.
  const chat = createPageLinkChat({
    post,
    draftChannel,
    stopTurn: () => actions.stopTurn(),
    binding: () => deps.conversation.identity,
    ...(deps.chat === undefined ? {} : { chat: deps.chat }),
    ...(deps.writable === undefined ? {} : { writable: deps.writable }),
    ...(deps.draftSync === undefined ? {} : { draftSync: deps.draftSync }),
    isClosed: () => closed,
  });

  /**
   * The command action family: the checks a run passes and the fence its answer
   * passes.
   *
   * Kept in its own module because the chain of refusals and the in-flight set
   * are what a test can drive without a webview; this link supplies only what the
   * runner cannot know -- the feed it resolved, the dispatcher, the activation it
   * was opened under, whether the child is serving and the draft a run consumes.
   */
  const panelCommands = createPanelCommandRunner({
    dispatch: () => deps.commands,
    target: () => deps.conversation.identity,
    activation: deps.draftActivation,
    connected:
      deps.draftActivation === undefined
        ? undefined
        : (): boolean => {
            const phase = wire.lastPhase();

            return phase === null || phase === "ready";
          },
    writable: deps.writable,
    post,
    log: pathLog,
    draft:
      draftConsumption === null
        ? undefined
        : {
            begin: (nonce, runPath): void => {
              draftConsumption.begin({ nonce, path: runPath });
            },
            settle: (nonce, reply): void => {
              draftConsumption.settle(nonce, reply);
            },
          },
  });

  const handle: PanelLink = {
    receive(raw: unknown): void {
      // The reload intent is intercepted before the command path sees it, because
      // the single-flight rule has to decide whether this document sends at all.
      // A press that loses that decision must not reach the command path: letting
      // it through and refusing afterwards would have already sent the command --
      // which is the duplicate `./page-link-reload.ts` exists to prevent.
      const reloadClaim = reload.claim(raw);

      if (reloadClaim.kind === "busy") {
        outbox.postReply(reloadClaim.callId, reloadClaim.reply);

        return;
      }

      // The command action family decides its own refusal: a document that asked
      // for an action this link cannot vouch for is answered here, before the
      // command path could claim the message.
      if (panelCommands.receive(raw)) return;

      // The command path answers `ignored` for the message families it does not
      // own instead of refusing them, which is what leaves the rest to the
      // dispatch below.
      wire.commandPath.receive(raw);

      // A document announces itself after every `boot`, and the answer has to
      // come from the process that owns the bridge version. Without this the
      // announcement reached nothing: the command path ignores it and it names no
      // action, so the one message that says "a page is here" was dropped.
      const announced = readers.announcementOf(raw);

      if (announced !== null) {
        deps.core.announce(announced.appVersion, announced.bridgeVersion);

        // A document that just spoke is showing this link's conversation, so its
        // runtime is one the host can vouch for. Declared here rather than left
        // to the page's own subscription: the advertisement has to exist before
        // the page asks for it, or a second document of the same conversation
        // would open on "unknown" until something clicked.
        wire.sessionChannel.declareReloadInterest();

        // A document that just spoke is the one thing a publish is sure to
        // reach: first load, reload and reveal all arrive here.
        deps.publishDisplayPrefs();
        wire.conversationChannel.publish();

        // The state after the pair it is filed under: a document that hears the
        // skills before it knows which conversation it shows would have to hold
        // them until it is told. This is the first copy a fresh document gets,
        // and the host does not repeat it until something changes, so the order
        // is what keeps the first frame from arriving behind the binding it
        // cannot be read without.
        wire.skills.bind();

        // The scope this page reads under, said again for the same reason: a
        // document that reloaded never heard the first statement, and the
        // conversation the host confirms can settle after the panel was built.
        memoryPage?.publishBinding();
        dreamPage?.publishBinding();
        schedulePage?.publishBinding();
        concurrencyPage?.publishBinding();
        concurrencyPage?.publishBinding();
      }

      // The one family here that changes what this host stores. The pair lands in
      // the file this host owns; the formula switch is written by the owner that
      // holds it and answers the value the store read back.
      readers.applyDisplayPrefsChange(raw, deps.prefs, deps.publishDisplayPrefs, post, pathLog);

      // A page asks for its conversation's history; the channel answers its kind.
      wire.conversationChannel.receive(raw);

      // A page asks for its conversation's retained workflow runs -- the footer
      // strip's reading. The request names no pair, so this answer is about the
      // binding above and nothing else.
      wire.workflowRunsChannel.receive(raw);

      // A page asks for session state it is not being pushed: the request goes to
      // the child, and the answer comes back as a frame through the forwarder.
      wire.sessionChannel.receive(raw);

      // A page asks for one agent's usage, which the child's session store holds.
      wire.usageChannel.receive(raw);

      // A page asks for one conversation's topic boundaries: a capability's
      // answer, which only this process may name.
      wire.topicChannel.receive(raw);

      // The search page's requests and opens. Only that page built the link, so
      // every other document hands this to `null` and nothing changes.
      searchPage?.receive(raw);

      // The conversation page's one inbound pointer. Only that page attached to the
      // channel, and only after the pair it draws was confirmed.
      revealPage?.receive(raw);

      // The memory page's reads. Only that page built the link, so every other
      // document hands this to `null` and nothing changes.
      memoryPage?.receive(raw);

      // The topic page's list reads and marker writes. Only that page built the
      // link, so every other document hands this to `null` and nothing changes.
      topicPage?.receive(raw);

      // The dream page's reads and writes. Only that page built the link, so
      // every other document hands this to `null` and nothing changes.
      dreamPage?.receive(raw);

      // The schedule page's reads and writes. Only that page built the link, so
      // every other document hands this to `null` and nothing changes.
      schedulePage?.receive(raw);

      // The concurrent-work page's readings, its one write and its transcript
      // read. Only that page built the link, so every other document hands this
      // to `null` and nothing changes.
      concurrencyPage?.receive(raw);

      // The context page's plan quota and memory statistics. Only that page built
      // the link, so every other document hands this to `null` and nothing
      // changes.
      contextPage?.receive(raw);

      // A page asks to compact a conversation: prepare, then commit or cancel.
      // The fence in front of the channel decides which document submits it.
      actions.receiveCompaction(raw);

      // A page asks about the model this conversation uses, or writes it.
      modelChannel?.receive(raw);

      // A page asks what its frozen prefix registered but did not apply.
      contextPendingChannel.receive(raw);

      // A page asks to write this conversation's context window.
      contextLimitChannel.receive(raw);

      // Then the chat half: send, stop and the draft it is typing into.
      chat(raw);

      // One waiting request answered. It is routed through the same command
      // path the rest of the page's calls use, so the answer travels as the
      // envelope the engine reads rather than as a second wire vocabulary.
      void actions.answerApproval(raw);

      const action = readers.actionOf(raw);

      if (action !== null) deps.handleAction(action);
    },
    dispose(): void {
      closed = true;
      undraft?.();
      void draftConsumption?.close();
      unreload?.();

      // This document's own in-flight reload attempts, and only those: it is the
      // link that carried them that is gone, so nothing will ever answer them.
      reload.failAll();

      // The actions this document started have no document left to hear their
      // answers, so the ids are dropped rather than left to refuse a later ask
      // that happens to mint the same name.
      panelCommands.dispose();

      // This document's own entry, and only while it is still the one holding
      // the slot: a replace installs the successor before the predecessor lets
      // go, and a stale handle must not unregister the live one.
      const byInstance = deps.links.get(pageId);

      if (byInstance?.get(slot) === handle) {
        byInstance.delete(slot);

        if (byInstance.size === 0) deps.links.delete(pageId);
      }

      // Only the posters this handle installed, and only for its own document:
      // a rebuild disposes the previous link after the new one exists.
      deps.statusPosters.drop(pageId, instanceKey, mine);
      deps.prefsPosters.drop(pageId, instanceKey, post);

      wire.dispose();
      modelChannel?.dispose();
      contextPendingChannel.dispose();
      contextLimitChannel.dispose();
      searchPage?.dispose();
      memoryPage?.dispose();
      topicPage?.dispose();
      dreamPage?.dispose();
      schedulePage?.dispose();
      concurrencyPage?.dispose();

      // The context page's own reading, released like every other direction: the
      // quota and statistics channels hold subscriptions a closed document must
      // not keep alive.
      contextPage?.dispose();

      revealPage?.dispose();
      actions.compaction.dispose();
    },
  };

  const registeredByInstance = deps.links.get(pageId) ?? new Map<string, PanelLink>();
  registeredByInstance.set(slot, handle);
  deps.links.set(pageId, registeredByInstance);
  deps.log.event("HOST_LINK_READY", {});

  // Everything this host already knows, said to the document that just appeared.
  // A page reopened after a close is a fresh webview with an empty store, and
  // nothing else will repeat a phase that was settled a while ago.
  const settled = deps.lastStatus();
  if (settled !== null) deps.statusPosters.post(settled);

  // The same statement for a panel whose document is already listening: a
  // restored panel builds its link after the document has announced itself, so
  // the announcement inside `receive` has already happened and would never be
  // repeated.
  memoryPage?.publishBinding();
  dreamPage?.publishBinding();
  schedulePage?.publishBinding();
  concurrencyPage?.publishBinding();

  return handle;
}
