/**
 * Assembling one page's directions.
 *
 * Why this is its own module
 *   A page's link is not one object but five, built in a fixed order that exists
 *   for one reason: the frame subscription has to exist before the child is ever
 *   started, because a frame that arrives with nothing subscribed is lost. That
 *   order is the most delicate thing in the assembly, and keeping it beside the
 *   forty other things the assembly does is how it gets reordered by accident.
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

import { createWorkflowExecutionsReader, readMessageAttachments } from "@haruyuki/core";
import type { ConversationTarget, MessageAttachments } from "@haruyuki/core";
import type { PageId, SendOutcome } from "@haruyuki/ui";

import type { PanelCommandDispatch } from "../shared/panel-command-messages.js";
import {
  authorizeReload,
  createCommandPath,
  createFrameForwarder,
  createOutbox,
} from "./command-path.js";
import type { HostOutbox } from "./command-path.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createContextLimitChannel } from "./context-limit-channel.js";
import { createContextPendingChannel } from "./context-pending-channel.js";
import { createTopicChannel } from "./topic-channel.js";
import { createPanelSessionChannel } from "./session-channel.js";
import { createUsageChannel } from "./usage-channel.js";
import type { CoreHost } from "./core-host.js";
import { createLinkDraftConsumption } from "./draft-consumption-wiring.js";
import { connectPageAvailableSkills, createPageFrameTap } from "./page-available-skills.js";
import { createDraftPageChannel } from "./draft-page-channel.js";
import type { DraftActivation, DraftReader, PanelDraftSync } from "./draft-sync.js";
import { createPageLinkActions } from "./page-link-actions.js";
import { createPanelCommandRunner } from "./panel-command-runner.js";
import type { WorkspaceActionFence } from "./workspace-conversation-action-fence.js";
import type { PanelLink } from "./panel.js";
import type { PagePosters } from "./page-posters.js";
import { instanceSlot } from "./page-posters.js";
import { createPageDirections } from "./page-directions.js";
import type { SearchHitWiring } from "./search-hit-wiring.js";
import type { SearchScopeWiring } from "./search-scope-wiring.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import type { ShellLog } from "./log.js";
import type { DisplayPrefsPublished, StatusMessage } from "./panel-messages.js";
import { createModelChannel } from "./model-channel.js";
import type { PanelModelSync } from "./model-sync.js";
import { reloadStateOf, type PanelReloadSync } from "./reload-sync.js";
import type { TopicPageSaveFile } from "./topic-page-export.js";
import { isKind, readSendCallId, readSendRequest } from "./chat-messages.js";
import { createWorkflowExecutionsSend } from "./workflow-runs-read.js";
import { createWorkflowRunsChannel } from "./workflow-runs.js";

/** What the assembly hands over; none of it belongs to one page. */
export interface PageLinkDeps {
  /** The child every frame and reply travels through. */
  readonly core: CoreHost;
  /** Answers a history request with the conversation the shell settled on. */
  readonly conversation: Parameters<typeof createConversationChannel>[0]["feed"];
  /** The preferences a display change writes into. */
  readonly prefs: { readonly set: (key: string, value: string) => void };
  /** The shell's diagnostic sink. */
  readonly log: ShellLog;
  /** The status posters, so this page's poster can be installed and dropped. */
  readonly statusPosters: PagePosters<StatusMessage>;
  /** The preference posters, same rule. */
  readonly prefsPosters: PagePosters<DisplayPrefsPublished>;
  /**
   * The links by page, then by instance, so this document's entry can be
   * registered and dropped without touching another document of the same page.
   */
  readonly links: Map<PageId, Map<string, PanelLink>>;
  /** Re-post the settled display preferences to every open document. */
  readonly publishDisplayPrefs: () => void;
  /** The last status any page heard, for the document that just appeared. */
  readonly lastStatus: () => StatusMessage | null;
  /** Record that a page heard a status, so a later page is told on arrival. */
  readonly rememberStatus: (message: StatusMessage) => void;
  /** The actions a page's button can ask for. */
  readonly handleAction: (action: string) => void;
  /**
   * The one dispatcher for the command actions a page may run.
   *
   * Injected by the composition root, which owns the session verbs and the
   * settings routes: this module checks the binding and the action whitelist, and
   * the dispatcher does the work. Absent means this build has no action route, and
   * every ask is refused with a sentence rather than left waiting.
   */
  readonly commands?: PanelCommandDispatch;
  /**
   * The chat half: send one message, stop a turn, and the draft it is typing.
   *
   * Absent means this build has no engine to talk to, and the page's own verbs
   * refuse; every branch above still posts an answer, so the reader sees why.
   */
  readonly draftSync?: PanelDraftSync;
  /**
   * The reload state shared by every document showing one conversation.
   *
   * Absent means this build has no shared receipt, and a reload then runs without
   * one: the page still gets its own reply, and no mirror is told about it.
   */
  readonly reloadSync?: PanelReloadSync;
  /**
   * The window's one model write table, when this page can change a model.
   *
   * Absent means this build exposes no model control: the page's transport offers
   * none, and nothing here answers a model message that could only half work.
   */
  readonly modelSync?: PanelModelSync;
  /**
   * The engine activation this document's link belongs to, or `null` once the
   * home it was opened against is no longer the one this host serves.
   *
   * The draft mirror files this document's text under the same activation, and
   * the three action paths read it as the answer to "may this document still
   * act": a document left over from an old home must not stop, answer or compact
   * anything in the engine that replaced it.
   *
   * Absent is the legacy single-home build, where every document is current.
   */
  readonly draftActivation?: () => DraftActivation | null;
  /**
   * The one fence every document of this window submits its actions through.
   *
   * Two documents can show one conversation, so one press of "stop", one answer
   * to one approval request and one compaction step are each a single action
   * however many buttons asked for it. The fence decides that before the command
   * is built.
   *
   * Absent is the legacy build: each path takes the route it had before two
   * documents could press the same action at once.
   */
  readonly actionFence?: WorkspaceActionFence;
  /**
   * The file write the topic page's export uses.
   *
   * The editor owns the save dialog, the modal confirmation and the filesystem,
   * so the topic link asks for a write through this port rather than reaching
   * for them. Injected by the composition root so a test can observe an export
   * without an editor; absent means this build uses the editor's own adapter.
   */
  readonly topicSaveFile?: TopicPageSaveFile;
  /**
   * The window's search-result opener and the pointer channel it publishes into.
   *
   * One value because the two are one decision: an opener without the channel would
   * prove a message and open a tab nobody can be moved in. Absent means this build
   * has no open route, and the search page answers every activation with a sentence.
   */
  readonly searchHits?: SearchHitWiring;
  /**
   * The window's search-scope policy, when this build has one.
   *
   * It travels beside the opener because they answer one question together: what a
   * search may cover, and which row of it may open. Absent, a search covers the
   * panel's own agent and a stated widening keeps its refusal.
   */
  readonly searchScope?: SearchScopeWiring;
  /** The memory page's reset backup location, when this build has one. */
  readonly memoryResetBackup?: MemoryResetBackupHost;
  readonly writable?: () => boolean;
  readonly chat?: {
    send(
      text: string,
      attachments?: MessageAttachments,
    ): Promise<SendOutcome & { readonly attachmentStored?: boolean }>;
    stop(): void;
    readDraft(): Promise<string | null>;
    writeDraft(text: string): Promise<void>;
  };
}

/** Checks the conversation-only dependencies added through a conditional spread. */
export type ConversationPageLinkDeps = Pick<
  PageLinkDeps,
  | "draftSync"
  | "draftActivation"
  | "actionFence"
  | "reloadSync"
  | "modelSync"
  | "writable"
  | "commands"
>;

/**
 * The two message readers this module needs, injected for the same reason.
 */
export interface PageLinkReaders {
  /** Read the announcement a document posts after every `boot`. */
  readonly announcementOf: (raw: unknown) => { appVersion: string; bridgeVersion: string } | null;
  /**
   * Apply one display-preference message the reader validated.
   *
   * Two messages of one family arrive here: a document asking for the settled
   * preference re-publishes it, and a document naming a change has it applied.
   * The pair lands in a file this host owns through a synchronous store, while
   * the formula switch lives in the editor's state and its write is confirmed
   * before it is answered -- which is why the two callbacks travel with the call:
   * the publish is what tells every open document, and the post is what answers
   * the one that asked.
   */
  readonly applyDisplayPrefsChange: (
    raw: unknown,
    prefs: PageLinkDeps["prefs"],
    publish: () => void,
    post: (message: DisplayPrefsPublished) => void,
    log: (code: string, detail?: Record<string, unknown>) => void,
  ) => void;
  /** Read the action a message names, when it names one. */
  readonly actionOf: (raw: unknown) => string | null;
}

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
  concrete: Parameters<PanelLink["receive"]>[0] & {
    webview: { postMessage(message: unknown): void };
  },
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

  /**
   * The reload attempts this document started, by the call id it will hear about.
   *
   * Per link, not per host: an attempt belongs to the document that asked for it,
   * and this map is what lets that document's replies become the one shared state
   * -- and what lets its teardown mark its own attempt as having no answer without
   * touching an attempt the successor started.
   */
  const attempts = new Map<
    string,
    { readonly target: ConversationTarget; readonly token: string }
  >();

  let closed = false;

  const pathLog = (code: string, detail?: Record<string, unknown>): void => {
    deps.log.event(code, detail);
  };

  // 1. Where frames and replies leave this host.
  //
  // Wrapped rather than used directly: the reload receipt has to be updated from
  // the same reply the page receives, and the reply is the only place the two facts
  // meet. Every other message goes through untouched, which keeps this wrapper a
  // single narrow concern instead of a second outbox.
  const replies = createOutbox(post, pathLog);

  const outbox: HostOutbox = {
    postFrame: (channel, payload) => {
      replies.postFrame(channel, payload);
    },
    postReply: (callId, reply) => {
      const attempt = attempts.get(callId);

      if (attempt !== undefined) {
        attempts.delete(callId);
        // The receipt is published to every document showing the binding before the
        // sender's own reply goes out, so a mirror cannot observe the reply first
        // and the receipt second.
        deps.reloadSync?.settle(attempt.target, attempt.token, reloadStateOf(reply));
      }

      // The sender's draft is still settled by this reply, on its own id: the
      // receipt is a mirror-facing fact and never a substitute for the answer.
      replies.postReply(callId, reply);
    },
  };

  // 2. The frames, subscribed before the child is ever started -- the
  //    constraint this whole path exists for.
  const frames = createPageFrameTap(deps.core);
  const forwarder = createFrameForwarder({ host: frames.port, outbox, log: pathLog });

  // The skills reading this document shows: one subscription per binding, read
  // through the child's session channel and posted as its own frame. Bound on the
  // document's announcement, released with the link.
  const skills = connectPageAvailableSkills({ ...deps, frames, log: pathLog }, post);

  // 3. The page's own messages, answered over the same core and outbox.
  const commandPath = createCommandPath({
    host: deps.core,
    outbox,
    log: pathLog,
    authorize: (call) => authorizeReload(call, deps.conversation.identity),
  });

  // 4. The conversation feed: the identity it resolved and one page per request.
  const conversationChannel = createConversationChannel({
    feed: deps.conversation,
    post,
    log: pathLog,
  });

  // 4b. The workflow-run read. A request names no pair: the channel answers from
  //     the binding this link confirmed, and drops an answer whose binding or
  //     activation moved while the read was in flight. The shared read in core
  //     owns the capability and the decoding; this link supplies the sender over
  //     the child's command route and the document's own post function. The
  //     activation is the one number this link already carries -- the draft
  //     activation's generation, which a home move clears -- and a legacy build
  //     without one treats every document as current.
  const workflowRunsChannel = createWorkflowRunsChannel({
    binding: () => deps.conversation.identity,
    generation: () => deps.draftActivation?.()?.generation ?? 0,
    read: createWorkflowExecutionsReader({
      send: createWorkflowExecutionsSend((call) => deps.core.invoke(call)),
    }),
    post,
    log: pathLog,
  });

  // 5. The session channel: the request family the page sends, carried to the
  //    child that owns the store. Its answers come back as control frames
  //    through the forwarder above, so this is the only new direction.
  const sessionChannel = createPanelSessionChannel({
    send: (payload) => deps.core.sessionRequest(payload),
    log: deps.log,
    // The advertisement is about a runtime, so its subscription is scoped from
    // this link's confirmed binding rather than from what the page names.
    identity: () => deps.conversation.identity,
  });

  // 5b. The usage read. A page asks by message kind and the child answers from
  //     the aggregate the session store holds there; the answer travels back as
  //     a control frame through the forwarder above.
  const usageChannel = createUsageChannel({
    request: (payload) => deps.core.sessionRequest(payload),
    log: pathLog,
  });

  // A child that was replaced has an empty store, so every subscription this
  // document holds has to be said again to the new process. The transition into
  // `ready` is that moment; a `ready` that does not follow a start (a repeated
  // report of the same phase) is not a new child and is not replayed.
  let lastPhase: string | null = null;
  const unstatus = deps.core.onStatus?.((status) => {
    const phase = status.phase;
    const wasReady = lastPhase === "ready";

    lastPhase = phase;

    if (phase !== "ready" || wasReady) return;

    sessionChannel.replay();

    // The child that just started has an empty usage store too, so the reading
    // this document was drawing is not a fact about it. Asking again is what
    // replaces it instead of leaving the previous child's numbers on screen.
    usageChannel.replay();
  });

  // 6. The topic route. A capability rather than a selector, so it cannot ride
  //    on the session channel above, and it names a conversation explicitly
  //    rather than the settled one, so it cannot ride on the conversation
  //    channel either.
  const topicChannel = createTopicChannel({
    invoke: (call) => deps.core.invoke(call),
    post,
    log: pathLog,
  });

  // 6b. The page directions this document owns: the search, memory, topic, dream
  //     and schedule families, plus the conversation page's inbound pointer. Built
  //     by `./page-directions.js`, which states the per-page rules; this link owns
  //     where the result is used and when it is released.
  const { searchPage, memoryPage, topicPage, dreamPage, schedulePage, revealPage, contextPage } =
    createPageDirections({
      pageId,
      post,
      invoke: (call) => deps.core.invoke(call),
      binding: () => deps.conversation.identity,
      onBindingChange: (listener) => deps.conversation.subscribe(listener),
      log: pathLog,
      ...(deps.topicSaveFile === undefined ? {} : { saveFile: deps.topicSaveFile }),
      ...(deps.searchHits === undefined ? {} : { searchHits: deps.searchHits }),
      ...(deps.searchScope === undefined ? {} : { searchScope: deps.searchScope }),
      ...(deps.memoryResetBackup === undefined
        ? {}
        : { memoryResetBackup: deps.memoryResetBackup }),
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

  /**
   * Answer a send this host will not pass to the engine.
   *
   * The page that minted a call id is waiting for the answer that carries it and
   * cannot leave its `sending` state without one, so a refusal that drops the id
   * disables the box for good. The id is therefore echoed whenever it can be read,
   * and the reader's text is never touched here: a message that did not leave is
   * still theirs to retry.
   *
   * An ask with no readable id is answered without one. That is the order-based
   * wire this message had before ids existed; inventing an id would answer an ask
   * the page never made.
   *
   * @param callId the ask this refusal answers, when it can be named
   * @param reason the sentence the page shows the reader
   */
  function refuseSend(callId: string | null, reason: string): void {
    post({
      kind: "conversation.send.result",
      ...(callId === null ? {} : { callId }),
      outcome: { kind: "failed", reason },
    });
  }

  /**
   * Answer the chat half of the page's vocabulary.
   *
   * Every branch posts something: a page whose send silently produced nothing
   * would leave the reader looking at a disabled button with no reason. That is
   * the one failure this section exists to prevent.
   *
   * A refusal is a branch of its own rather than a fall-through to the rest of
   * the vocabulary, because a send whose text cannot leave is still a send and
   * still owes its ask an answer.
   */
  function chat(raw: unknown): void {
    // The draft family answers its own messages -- including the reads it cannot
    // pair -- before the send half reads the same message as something else.
    if (draftChannel.receive(raw)) return;

    const send = readSendRequest(raw);

    if (send?.kind === "refused") {
      refuseSend(readSendCallId(raw), send.reason);

      return;
    }

    if (send?.kind === "conversation.send") {
      // Read once, before any refusal: every answer below names the ask it
      // settles, or the page cannot tell which send it belongs to.
      const callId = readSendCallId(raw);
      const answer = callId === null ? {} : { callId };

      if (deps.chat === undefined) {
        refuseSend(callId, "This build has no engine to send the message to.");

        return;
      }

      if (deps.writable?.() === false) {
        refuseSend(callId, "Focus this conversation to send its draft.");

        return;
      }

      // The files are validated here, on the side that turns them into engine
      // content. A page that sent a shape this build cannot read is refused with
      // the same sentence an empty message gets: the text and the files are one
      // message, so neither leaves alone.
      let files: MessageAttachments | undefined;

      if (send.attachments !== undefined) {
        const read = readMessageAttachments({ attachments: send.attachments });

        if (read === null) {
          refuseSend(callId, "This message's attachments could not be read.");

          return;
        }

        files = read;
      }

      const target = deps.conversation.identity;
      const finish = deps.draftSync?.beginSend(target);

      void deps.chat
        .send(send.text, files)
        .then((result) => {
          const pair = target ?? deps.conversation.identity;
          const outcome: SendOutcome =
            result.kind === "failed"
              ? { kind: "failed", reason: result.reason }
              : { kind: result.kind };

          finish?.(outcome.kind === "failed" ? null : pair);

          if (!closed)
            post({
              kind: "conversation.send.result",
              ...answer,
              outcome,
              ...(result.attachmentStored === undefined
                ? {}
                : { attachmentStored: result.attachmentStored }),
            });
        })
        .catch(() => {
          finish?.(null);
          if (!closed)
            post({
              kind: "conversation.send.result",
              ...answer,
              outcome: {
                kind: "failed",
                reason: "The message could not be sent.",
              },
            });
        });

      return;
    }

    if (isKind(raw, "conversation.stop")) {
      actions.stopTurn();

      return;
    }
  }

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
        : (): boolean => lastPhase === null || lastPhase === "ready",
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

  /**
   * Decide whether this document sends the reload it just asked for.
   *
   * One attempt per conversation, across every document showing it. The decision
   * has to happen here, before the command path, because passing a losing press on
   * and refusing it afterwards would have already sent the command -- which is the
   * duplicate this exists to prevent.
   *
   * The binding is the one this link's feed resolved, never the pair the message
   * carries: a page states what it believes it is showing, and the host replies on
   * the binding it can vouch for.
   *
   * Why there is no second check on the call id
   *   A repeated id cannot reach the command path. An attempt on the conversation
   *   is in flight, `begin` answers `busy`, and the press is answered here before
   *   anything is sent -- which is exactly the "never send it twice" rule. Adding
   *   an id check would give one fact two refusals, and a reader debugging a
   *   refused reload would have to find out which of the two said no.
   *
   * Why the attempt map is per link
   *   An attempt belongs to the document that started it: this map is what lets one
   *   document's teardown mark its own attempt as unanswered without touching the
   *   attempt a neighbour started. A host-wide map would let either document close
   *   the other's command.
   *
   * @param raw the inbound message
   * @returns whether this message is finished with (a losing press, answered here)
   */
  function claimReload(raw: unknown): boolean {
    const sync = deps.reloadSync;

    if (sync === undefined) return false;
    if (typeof raw !== "object" || raw === null) return false;

    const record = raw as Record<string, unknown>;

    if (record["kind"] !== "reload.invoke") return false;

    const callId = record["callId"];

    // A message with no usable id is the command path's to refuse: it has its own
    // wording for a malformed intent, and answering one here would mean two readers
    // of the same message disagreeing about which ids are usable.
    if (typeof callId !== "string" || callId === "") return false;

    const target = deps.conversation.identity;

    // No confirmed binding means no attempt: the command path refuses this on its
    // own, with the sentence that says the target could not be checked.
    if (target === null) return false;

    const begun = sync.begin(target);

    if (begun.kind === "busy") {
      outbox.postReply(callId, {
        ok: false,
        code: "REJECTED",
        detail: "a reload of this conversation is already running",
      });

      return true;
    }

    attempts.set(callId, { target, token: begun.token });

    return false;
  }

  const handle: PanelLink = {
    receive(raw: unknown): void {
      // The reload intent is intercepted before the command path sees it, because
      // the single-flight rule has to decide whether this document sends at all.
      // A press that loses that decision must not reach the command path: letting
      // it through and refusing afterwards would have already sent the command.
      if (claimReload(raw)) return;

      // The command action family decides its own refusal: a document that asked
      // for an action this link cannot vouch for is answered here, before the
      // command path could claim the message.
      if (panelCommands.receive(raw)) return;

      // The command path answers `ignored` for the message families it does not
      // own instead of refusing them, which is what leaves the rest to the
      // dispatch below.
      commandPath.receive(raw);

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
        sessionChannel.declareReloadInterest();

        // A document that just spoke is the one thing a publish is sure to
        // reach: first load, reload and reveal all arrive here.
        deps.publishDisplayPrefs();
        conversationChannel.publish();

        // The state after the pair it is filed under: a document that hears the
        // skills before it knows which conversation it shows would have to hold
        // them until it is told. This is the first copy a fresh document gets,
        // and the host does not repeat it until something changes, so the order
        // is what keeps the first frame from arriving behind the binding it
        // cannot be read without.
        skills.bind();

        // The scope this page reads under, said again for the same reason: a
        // document that reloaded never heard the first statement, and the
        // conversation the host confirms can settle after the panel was built.
        memoryPage?.publishBinding();
        dreamPage?.publishBinding();
        schedulePage?.publishBinding();
      }

      // The one family here that changes what this host stores. The pair lands in
      // the file this host owns; the formula switch is written by the owner that
      // holds it and answers the value the store read back.
      readers.applyDisplayPrefsChange(raw, deps.prefs, deps.publishDisplayPrefs, post, pathLog);

      // A page asks for its conversation's history; the channel answers its kind.
      conversationChannel.receive(raw);

      // A page asks for its conversation's retained workflow runs -- the footer
      // strip's reading. The request names no pair, so this answer is about the
      // binding above and nothing else.
      workflowRunsChannel.receive(raw);

      // A page asks for session state it is not being pushed: the request goes to
      // the child, and the answer comes back as a frame through the forwarder.
      sessionChannel.receive(raw);

      // A page asks for one agent's usage, which the child's session store holds.
      usageChannel.receive(raw);

      // A page asks for one conversation's topic boundaries: a capability's
      // answer, which only this process may name.
      topicChannel.receive(raw);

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

      // This document's own in-flight attempts, and only those: it is the link that
      // carried them that is gone, so nothing will ever answer them. A successor's
      // attempt has a different token and is therefore untouched.
      for (const attempt of attempts.values()) {
        deps.reloadSync?.fail(attempt.target, attempt.token);
      }

      attempts.clear();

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

      skills.dispose();
      forwarder.dispose();
      commandPath.dispose();
      conversationChannel.dispose();
      workflowRunsChannel.dispose();
      unstatus?.();
      sessionChannel.dispose();
      modelChannel?.dispose();
      contextPendingChannel.dispose();
      contextLimitChannel.dispose();
      searchPage?.dispose();
      memoryPage?.dispose();
      topicPage?.dispose();
      dreamPage?.dispose();
      schedulePage?.dispose();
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

  return handle;
}
