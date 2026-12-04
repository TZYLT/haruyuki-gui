/**
 * One document's available-skill reading, connected to the page link it belongs
 * to.
 *
 * Why this is a connector and not part of the link
 *   The link file is the assembly, and it owns the order the frame subscription
 *   is created in. The reading needs three things the link already has -- the
 *   child's frame stream, the binding this process confirmed, and the child's
 *   own request lane -- and nothing the link does not. Keeping that wiring in
 *   one small object leaves the link with one handle to create and one to
 *   release, and leaves the reading's own rules in the reader beside it.
 *
 * Why the frame stream is tapped here
 *   `view.availableSkills` is answered in the core child and arrives as an
 *   ordinary `session.view` control frame, beside the frames the link's
 *   forwarder already carries to the document. The reader refuses every frame
 *   that is not this selector, so the tap decides only that it is a control
 *   frame at all: a data frame can be large, and parsing one to learn it is not
 *   a view answer would be work done for nothing.
 *
 * Why the binding is re-read rather than captured
 *   The pair and the activation behind it are this process's own facts, and
 *   both move while a document stays open: a conversation resolves, a pane
 *   rebinds, a home switch or a child restart moves the activation. The reader
 *   empties the moment either moves, so the one thing this connector must not do
 *   is hand it a value read once.
 *
 * A document that just booted
 *   {@link PageAvailableSkills.bind} is called when the document announces
 *   itself. A fresh webview has an empty store, and a state posted before it was
 *   listening reached no one; the announcement is the first moment a post is
 *   sure to arrive. The same call is harmless on every later announcement: the
 *   reader re-posts what it holds rather than restarting its subscription.
 *
 * What this module does not own
 *   No catalog, no socket, no timer, no poll, no second reading and no second
 *   subscription key: the reader next door is the only source, and the
 *   document's own message channel is the only destination.
 */

import type { ConversationFeed } from "./conversation-feed.js";
import type { CoreHost } from "./core-host.js";
import type { DraftActivation } from "./draft-sync.js";
import type { FramePort } from "./command-path.js";
import type { CoreFrame } from "../core/ipc.js";
import {
  createAvailableSkillsReader,
  type AvailableSkillsIdentity,
  type AvailableSkillsReader,
} from "./available-skills-reader.js";

/** One message to the document; the reader decides what is in it. */
export type PageSkillsPost = (message: unknown) => void;

/** One reader of the child's frame stream. */
export type PageFrameListener = (frame: CoreFrame) => void;

/**
 * The link's one subscription to the child's frame stream.
 *
 * Why this exists
 *   The link already subscribes once, through its forwarder, and the contract
 *   that subscription carries is that it exists before the child is started. A
 *   second subscription for the skill reading would make two listeners on one
 *   stream and leave their ordering an accident -- and a child that emits its
 *   first batch on start would deliver it to whichever listener happened to be
 *   installed first. This tap is the one subscription; the forwarder and the
 *   reading are two readers behind it.
 *
 * When it subscribes
 *   On the first reader and never before, so a link that only forwards frames
 *   still subscribes at the same moment it always did.
 */
export interface PageFrameTap {
  /** The port the link's frame forwarder subscribes through. */
  readonly port: FramePort;
  /** Add one more reader to the same subscription; returns its release. */
  add(listener: PageFrameListener): () => void;
}

/**
 * Build one link's shared frame subscription.
 *
 * @param core the child the frames come from
 * @returns the tap, with no subscription taken until a reader arrives
 */
export function createPageFrameTap(core: Pick<CoreHost, "onFrame">): PageFrameTap {
  const listeners = new Set<PageFrameListener>();
  let off: (() => void) | null = null;

  /** Drop one reader, releasing the child subscription when the last one goes. */
  function release(listener: PageFrameListener): void {
    listeners.delete(listener);

    if (listeners.size > 0) return;

    const current = off;

    off = null;
    current?.();
  }

  /** Add one reader, taking the child subscription when the first one arrives. */
  function add(listener: PageFrameListener): () => void {
    listeners.add(listener);

    if (off === null) {
      off = core.onFrame((frame) => {
        for (const one of [...listeners]) one(frame);
      });
    }

    return () => {
      release(listener);
    };
  }

  return {
    port: { onFrame: add },
    add,
  };
}

/** The parts of the link this connector reads; none of them is copied. */
export interface PageAvailableSkillsDeps {
  /** The child every frame and request travels through. */
  readonly core: Pick<CoreHost, "onFrame" | "onStatus" | "sessionRequest">;
  /** The conversation this document shows, and the events that move it. */
  readonly conversation: Pick<ConversationFeed, "identity" | "subscribe">;
  /** The link's shared frame subscription, when it has one. */
  readonly frames?: Pick<PageFrameTap, "add"> | undefined;
  /** The activation the document is bound to, when the shell can name one. */
  readonly draftActivation?: (() => DraftActivation | null) | undefined;
  /** The link's diagnostic sink, when it has one. */
  readonly log?: ((code: string, detail?: Record<string, unknown>) => void) | undefined;
}

/** The handle one link keeps for one document. */
export interface PageAvailableSkills {
  /**
   * Re-read the binding and let the document hear the state again.
   *
   * Called when the document announces itself; a fresh webview has no copy of
   * the reading this process holds.
   */
  bind(): void;
  /** Release the subscriptions and the reader. Idempotent. */
  dispose(): void;
}

/** @param value one identity @returns a key that changes only when the identity does */
function identityKey(value: AvailableSkillsIdentity | null): string {
  if (value === null) return "";

  return [
    value.agentId,
    value.conversationId,
    value.homeId ?? "",
    value.connectionGeneration ?? "",
  ].join("\u0000");
}

/**
 * Connect one document's skill reading to its link's seams.
 *
 * @param deps what the link already holds
 * @param post the document's own message channel
 * @returns the handle the link keeps, and releases when the document goes
 */
export function connectPageAvailableSkills(
  deps: PageAvailableSkillsDeps,
  post: PageSkillsPost,
): PageAvailableSkills {
  const log = deps.log ?? ((): void => undefined);

  /**
   * The binding this process can vouch for right now, or nothing.
   *
   * A conversation with no activation is not a weaker identity, it is no
   * identity: the home and the child start are what make a declaration a
   * statement about one link, and a reading filed without them could outlive
   * the connection that stated it.
   *
   * @returns the identity a subscription may be filed under, or `null`
   */
  function identity(): AvailableSkillsIdentity | null {
    const target = deps.conversation.identity;
    const activation = deps.draftActivation?.() ?? null;

    if (target === null || activation === null) return null;

    return {
      agentId: target.agentId,
      conversationId: target.conversationId,
      homeId: activation.home === "" ? null : activation.home,
      connectionGeneration: String(activation.generation),
    };
  }

  const reader: AvailableSkillsReader = createAvailableSkillsReader({
    send: (payload) => deps.core.sessionRequest(payload),
    identity,
    post,
    log,
  });

  /** The moment last bound, so an unchanged status is not work. */
  let bound = identityKey(identity());

  let offFrame: (() => void) | null = null;
  let offStatus: (() => void) | null = null;
  let offSettled: (() => void) | null = null;
  let disposed = false;

  /**
   * Bind again only when the moment moved.
   *
   * A restart, a home switch and a resolved conversation all arrive as one of
   * these events, and each makes the reading filed under the previous moment a
   * statement about a link that no longer exists.
   */
  function bindWhenMoved(): void {
    if (disposed) return;

    const next = identityKey(identity());

    if (next === bound) return;

    bound = next;
    reader.bind();
  }

  /**
   * Route one child frame to the reader.
   *
   * The tap above already decided the stream is the link's; only a control frame
   * can carry a `session.view` answer, and a data frame can be large.
   *
   * @param frame one child frame
   */
  function onFrame(frame: CoreFrame): void {
    if (disposed || frame.channel !== "control") return;

    reader.receive(frame.payload);
  }

  offFrame =
    deps.frames === undefined
      ? deps.core.onFrame((frame) => {
          onFrame(frame);
        })
      : deps.frames.add(onFrame);
  offStatus = deps.core.onStatus(() => {
    bindWhenMoved();
  });
  offSettled = deps.conversation.subscribe(() => {
    bindWhenMoved();
  });

  return {
    bind(): void {
      if (disposed) return;

      bound = identityKey(identity());
      reader.bind();
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      try {
        offFrame?.();
      } catch {
        // A sink that cannot be released is the shell's problem, not this
        // document's; the reader still stops posting below.
        log("availableSkills.frameReleaseFailed", {});
      }

      try {
        offStatus?.();
      } catch {
        log("availableSkills.statusReleaseFailed", {});
      }

      try {
        offSettled?.();
      } catch {
        log("availableSkills.settleReleaseFailed", {});
      }

      offFrame = null;
      offStatus = null;
      offSettled = null;
      reader.dispose();
    },
  };
}
