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

import type { PageId, SendOutcome } from "@haruyuki/ui";

import { answerPanelApproval } from "./approval-answer.js";
import { createCommandPath, createFrameForwarder, createOutbox } from "./command-path.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createCompactionChannel } from "./compaction-channel.js";
import { createTopicChannel } from "./topic-channel.js";
import { createPanelSessionChannel } from "./session-channel.js";
import type { CoreHost } from "./core-host.js";
import type { PanelDraftSync } from "./draft-sync.js";
import type { PanelLink } from "./panel.js";
import type { PagePosters } from "./page-posters.js";
import { instanceSlot } from "./page-posters.js";
import type { ShellLog } from "./log.js";
import type { DisplayPrefsPublished, StatusMessage } from "./panel-messages.js";
import { isKind, readDraftWrite, readSendRequest } from "./chat-messages.js";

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
   * The chat half: send one message, stop a turn, and the draft it is typing.
   *
   * Absent means this build has no engine to talk to, and the page's own verbs
   * refuse; every branch above still posts an answer, so the reader sees why.
   */
  readonly draftSync?: PanelDraftSync;
  readonly writable?: () => boolean;
  readonly chat?: {
    send(text: string): Promise<SendOutcome>;
    stop(): void;
    readDraft(): Promise<string | null>;
    writeDraft(text: string): Promise<void>;
  };
}

/** The two message readers this module needs, injected for the same reason. */
export interface PageLinkReaders {
  /** Read the announcement a document posts after every `boot`. */
  readonly announcementOf: (raw: unknown) => { appVersion: string; bridgeVersion: string } | null;
  /** Apply a display preference change the reader validated. */
  readonly applyDisplayPrefsChange: (
    raw: unknown,
    prefs: PageLinkDeps["prefs"],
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

  const draftReader = { target: () => deps.conversation.identity, post };
  const undraft = deps.draftSync?.connect(draftReader);
  let closed = false;

  const pathLog = (code: string, detail?: Record<string, unknown>): void => {
    deps.log.event(code, detail);
  };

  // 1. Where frames and replies leave this host.
  const outbox = createOutbox(post, pathLog);

  // 2. The frames, subscribed before the child is ever started -- the
  //    constraint this whole path exists for.
  const forwarder = createFrameForwarder({ host: deps.core, outbox, log: pathLog });

  // 3. The page's own messages, answered over the same core and outbox.
  const commandPath = createCommandPath({ host: deps.core, outbox, log: pathLog });

  // 4. The conversation feed: the identity it resolved and one page per request.
  const conversationChannel = createConversationChannel({
    feed: deps.conversation,
    post,
    log: pathLog,
  });

  // 5. The session channel: the request family the page sends, carried to the
  //    child that owns the store. Its answers come back as control frames
  //    through the forwarder above, so this is the only new direction.
  const sessionChannel = createPanelSessionChannel({
    send: (payload) => deps.core.sessionRequest(payload),
    log: deps.log,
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

  // 7. The summarizer's three steps. Its own channel rather than the command
  //    path because the three share a handle: `prepare` mints it and `commit` or
  //    `cancel` spends it, so the sequence belongs to one module -- and because
  //    the family's ceiling is three minutes, well past the command path's own.
  const compactionChannel = createCompactionChannel({
    invoke: (call) => deps.core.invoke(call),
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
  const slot = instanceSlot(instanceKey);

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
   * Answer the chat half of the page's vocabulary.
   *
   * Every branch posts something: a page whose send silently produced nothing
   * would leave the reader looking at a disabled button with no reason. That is
   * the one failure this section exists to prevent.
   */
  function chat(raw: unknown): void {
    const send = deps.chat === undefined ? null : readSendRequest(raw);

    if (send !== null && deps.chat !== undefined) {
      if (deps.writable?.() === false) {
        post({
          kind: "conversation.send.result",
          outcome: {
            kind: "failed",
            reason: "Focus this conversation to send its draft.",
          },
        });
        return;
      }

      const target = deps.conversation.identity;
      const finish = deps.draftSync?.beginSend(target);

      void deps.chat
        .send(send.text)
        .then((outcome: SendOutcome) => {
          const pair = target ?? deps.conversation.identity;

          finish?.(outcome.kind === "failed" ? null : pair);

          if (!closed) post({ kind: "conversation.send.result", outcome });
        })
        .catch(() => {
          finish?.(null);
          if (!closed)
            post({
              kind: "conversation.send.result",
              outcome: {
                kind: "failed",
                reason: "The message could not be sent.",
              },
            });
        });

      return;
    }

    if (isKind(raw, "conversation.stop")) {
      deps.chat?.stop();

      return;
    }

    if (isKind(raw, "draft.read")) {
      const target = deps.conversation.identity;
      const reading =
        deps.draftSync === undefined ? deps.chat?.readDraft() : deps.draftSync.read(target);
      void reading
        ?.then((text) => {
          if (!closed) post({ kind: "draft.read.result", text });
        })
        .catch(() => {
          if (!closed) post({ kind: "draft.read.result", text: null });
        });

      return;
    }

    const draft = readDraftWrite(raw);

    if (draft !== null && deps.writable?.() !== false) {
      if (deps.draftSync !== undefined) {
        const target = deps.conversation.identity;
        if (target !== null) deps.draftSync.update(target, draft.text, draftReader);
        return;
      }

      void deps.chat?.writeDraft(draft.text).catch(() => {
        // A draft that cannot be written is a lost draft, not a lost message: the
        // reader still has it on screen, and a second failure notice would bury
        // the one that matters.
      });
    }
  }

  const handle: PanelLink = {
    receive(raw: unknown): void {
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

        // A document that just spoke is the one thing a publish is sure to
        // reach: first load, reload and reveal all arrive here.
        deps.publishDisplayPrefs();
        conversationChannel.publish();
      }

      // The one message here that changes a file this host owns: the reader
      // validates it and refuses a value this build cannot paint.
      readers.applyDisplayPrefsChange(raw, deps.prefs, pathLog);

      // A page asks for its conversation's history; the channel answers its kind.
      conversationChannel.receive(raw);

      // A page asks for session state it is not being pushed: the request goes to
      // the child, and the answer comes back as a frame through the forwarder.
      sessionChannel.receive(raw);

      // A page asks for one conversation's topic boundaries: a capability's
      // answer, which only this process may name.
      topicChannel.receive(raw);

      // A page asks to compact a conversation: prepare, then commit or cancel.
      compactionChannel.receive(raw);

      // Then the chat half: send, stop and the draft it is typing into.
      chat(raw);

      // One waiting request answered. It is routed through the same command
      // path the rest of the page's calls use, so the answer travels as the
      // envelope the engine reads rather than as a second wire vocabulary.
      void answerPanelApproval(
        {
          invoke: (call) => deps.core.invoke(call),
          log: (code, detail) => deps.log.event(code, detail),
        },
        raw,
      );

      const action = readers.actionOf(raw);

      if (action !== null) deps.handleAction(action);
    },
    dispose(): void {
      closed = true;
      undraft?.();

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

      forwarder.dispose();
      commandPath.dispose();
      conversationChannel.dispose();
      sessionChannel.dispose();
      compactionChannel.dispose();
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

  return handle;
}
