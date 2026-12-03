/**
 * The attachments a conversation is holding, and who is holding them.
 *
 * Why this lives beside the draft share rather than inside a panel
 *   Two panels can show one conversation, and both draw the same composer. If the
 *   attachments lived in a panel's own state, the other panel would draw a box
 *   that looked empty while the first one had four files in it, and the two would
 *   disagree about what a send would carry. The fix is the same one the draft
 *   share uses: one value per conversation, read by every panel that shows it.
 *
 * Why the key carries the agent as well as the conversation
 *   A conversation id is only unique inside the agent that owns it. Two agents
 *   can both have a conversation called `default`, and a table keyed by the
 *   conversation alone would hand one agent's screenshots to the other agent's
 *   send. The key is therefore the pair, and the pair is encoded as one string
 *   only at the moment it is used as a map key, so no caller can pass half of it.
 *
 * Why retention is a set rather than a counter
 *   The page that owns a conversation retains it while it is on screen and
 *   releases it when it goes. A retain that arrives twice -- a re-render, an
 *   effect that ran again, a second panel that wants the same list -- is the same
 *   request, not a second owner: counting it would leave a conversation retained
 *   after the last panel released it, which is the leak this store exists to
 *   avoid. `retain` is therefore idempotent and carries a verdict, not a
 *   multiplicity: the release that takes a key out of the set is the last one,
 *   and it clears the attachments. Repeated `release` calls are no-ops.
 *
 *   The trade is stated rather than hidden: with one retain per key, a second
 *   panel that shows the same conversation shares the state but not a reference,
 *   so the first panel to unmount clears a list the second one is still drawing.
 *   A counter would fix that case and break the idempotent one; the page layer
 *   owns which conversations are on screen, so it is the page layer's job to
 *   retain for as long as any panel shows the conversation. The store refuses to
 *   guess which of two retains is the second panel and which is a repeat.
 *
 * Why a written list survives a release of nothing
 *   A write is accepted whether or not the key is retained. A page that forgot to
 *   retain and then added a file must not have the reader's file silently
 *   disappear; the entry simply lives until the next release or `dispose`. That
 *   is the failure direction this module chooses: a bounded leak beats lost
 *   input. The one exception is a batch that was already reading when the release
 *   landed: it was filling a list that is now gone, so writing would revive a
 *   conversation nobody has on screen. `releaseRevision` is how it learns that
 *   after the fact.
 *
 * Why the notices live here too
 *   A rejection ("this image is 4.1 MiB") and a send failure ("the channel
 *   closed") are facts about one conversation's attachment list, and the panel
 *   that draws the list is the place they must be seen. Keeping them next to the
 *   records means one subscription covers both, and neither can be forgotten by a
 *   second store.
 *
 * Why the store owns no browser API
 *   Reading a `File`, deciding a media type and building a base64 string are the
 *   page layer's work (they need `FileReader` and the attachment rules). This
 *   module only remembers what it was handed, which is what makes it testable in
 *   a plain object and impossible to grow a second copy of the upload rules.
 */

/**
 * The identity one attachment list belongs to.
 *
 * Both fields are required because neither is unique alone: a conversation id is
 * scoped to an agent, and an agent id says nothing about which conversation.
 */
export interface AttachmentKey {
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation inside that agent. */
  readonly conversationId: string;
}

/** The image formats an attachment may carry. */
export type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** The only media type a text attachment may carry. */
export type TextMediaType = "text/plain";

/** One image the reader chose, ready to preview and to send. */
export interface ImageAttachment {
  /** Stable id, unique inside the conversation. */
  readonly id: string;
  readonly kind: "image";
  /** The file name the reader saw when they chose it. No directory, ever. */
  readonly name: string;
  readonly mediaType: ImageMediaType;
  /** Byte size of the decoded image. */
  readonly byteSize: number;
  /**
   * The bytes as a `data:` URL.
   *
   * This is both what the thumbnail draws and what the materialiser puts on the
   * wire, so "the preview" and "what is sent" cannot be two different images.
   */
  readonly dataUrl: string;
  /**
   * Always true: an image has no hidden part. The thumbnail is the whole content,
   * and choosing the file is the reader's statement that this is what they mean.
   */
  readonly confirmed: true;
}

/** One text file the reader chose, decoded, and not yet confirmed. */
export interface TextAttachment {
  readonly id: string;
  readonly kind: "text";
  readonly name: string;
  readonly mediaType: TextMediaType;
  /** Byte size of the decoded UTF-8 text. */
  readonly byteSize: number;
  /**
   * The decoded content, exactly as the preview draws it and exactly as the
   * materialiser sends it. One string, so the two cannot drift.
   */
  readonly text: string;
  /**
   * Whether the reader has read the preview and said to send it.
   *
   * A text file is the only attachment with content that can surprise the reader
   * (a log that mentions a password, a `.env` chosen by mistake), so it starts
   * unconfirmed and the send path refuses until it is confirmed.
   */
  readonly confirmed: boolean;
}

/** Everything a conversation can hold at once. */
export type ConversationAttachment = ImageAttachment | TextAttachment;

/**
 * Why an attachment is not in the list, or why a send kept it.
 *
 * Codes rather than sentences: this module does not translate, and a page that
 * received a sentence could not render it in the reader's locale.
 */
export type AttachmentNoticeCode =
  | "file-empty"
  | "file-unreadable"
  | "file-type-unsupported"
  | "image-count-exceeded"
  | "image-too-large"
  | "image-total-exceeded"
  | "image-type-unsupported"
  | "image-dimensions-exceeded"
  | "image-dimensions-unreadable"
  | "text-count-exceeded"
  | "text-total-exceeded"
  | "text-not-utf8"
  | "text-binary"
  | "text-unconfirmed"
  | "send-rejected"
  | "send-failed"
  | "send-unknown";

/**
 * One structured reason, for the panel to render in the reader's language.
 *
 * The three detail fields are what the sentence needs and nothing more: which
 * file, which limit it crossed, and the sender's own words when the reason came
 * from a send.
 */
export interface AttachmentNotice {
  readonly code: AttachmentNoticeCode;
  /** The file the reason is about, or null when it is about the list or a send. */
  readonly fileName: string | null;
  /** The limit that was crossed -- bytes for a size rule, a count for a cap. */
  readonly limit: number | null;
  /** The sender's own explanation, when the reason came from a send. */
  readonly detail: string | null;
}

/** What one conversation is holding right now. */
export interface AttachmentState {
  readonly attachments: readonly ConversationAttachment[];
  readonly notices: readonly AttachmentNotice[];
}

/**
 * The empty state, shared rather than rebuilt.
 *
 * A caller that compares against this value can tell "nothing attached" from
 * "another list" without reading the arrays, and a released conversation returns
 * exactly this object so a panel re-rendered after the release cannot paint stale
 * entries.
 */
export const NO_ATTACHMENTS: AttachmentState = { attachments: [], notices: [] };

/**
 * The in-memory table of attachment lists, keyed by conversation identity.
 *
 * Methods are closures for the same reason the draft share uses them: they are
 * passed to `useSyncExternalStore` and to plain callbacks, and a method that
 * needed its receiver would break the first time it was destructured.
 */
export interface ConversationAttachmentStore {
  /** Read one conversation's list. Never `undefined`; the empty state instead. */
  readonly get: (key: AttachmentKey) => AttachmentState;

  /**
   * Watch one conversation's list.
   *
   * @returns an idempotent unsubscribe
   */
  readonly subscribe: (key: AttachmentKey, listener: () => void) => () => void;

  /**
   * Mark a conversation as on screen.
   *
   * Idempotent: a repeat retain is the same request, not a second owner.
   */
  readonly retain: (key: AttachmentKey) => void;

  /**
   * Mark a conversation as gone.
   *
   * The release that takes the key out of the retained set clears the
   * conversation's list and notifies its listeners; a release for a key nobody
   * retained is a no-op.
   */
  readonly release: (key: AttachmentKey) => void;

  /** Whether a conversation is currently retained. */
  readonly isRetained: (key: AttachmentKey) => boolean;

  /**
   * How many times a release has cleared this conversation.
   *
   * A reader's file is read asynchronously, so a batch can still be in flight
   * when the last view releases the conversation. The batch reads this value
   * before it starts and compares it before it writes: a difference means the
   * list it was filling is gone, and writing would revive a conversation nobody
   * has on screen. Monotonic and per conversation; a release that clears nothing
   * does not move it.
   */
  readonly releaseRevision: (key: AttachmentKey) => number;

  /**
   * Replace one conversation's list.
   *
   * The updater receives the current state and returns the next one. Returning
   * the same object is a no-op, which is how a caller says "nothing changed"
   * without waking listeners.
   */
  readonly update: (
    key: AttachmentKey,
    change: (state: AttachmentState) => AttachmentState,
  ) => void;

  /** Forget every list, notice, retention and listener. Idempotent and final. */
  readonly dispose: () => void;
}

/**
 * The two verbs a page needs to keep a conversation's attachments alive.
 *
 * Declared separately from the store because the page that wires the composer
 * needs retention and nothing else. Both verbs are no-ops in
 * {@link NO_ATTACHMENT_RETENTION}, so a panel rendered without a store degrades
 * to "the list is only as long as this panel" instead of failing to render.
 */
export interface AttachmentRetentionPort {
  readonly retain: (key: AttachmentKey) => void;
  readonly release: (key: AttachmentKey) => void;
}

/** The port a page uses when it was not handed a store. */
export const NO_ATTACHMENT_RETENTION: AttachmentRetentionPort = {
  retain: () => undefined,
  release: () => undefined,
};

/**
 * Encode a key for use as a map key.
 *
 * The array encoding is unambiguous: two pairs that differ in either field
 * encode to different strings even when the ids contain the separator a naive
 * join would have used. Exported because the page layer keeps per-conversation
 * queues keyed the same way, and two encodings of one identity is one too many.
 *
 * @param key the agent and conversation
 * @returns one string per identity
 */
export function attachmentKeyId(key: AttachmentKey): string {
  return JSON.stringify([key.agentId, key.conversationId]);
}

/**
 * Create one store.
 *
 * @returns a table that starts empty, with nothing retained and no listeners
 */
export function createConversationAttachmentStore(): ConversationAttachmentStore {
  /** Written lists. An absent key means nothing has been attached yet. */
  const states = new Map<string, AttachmentState>();

  /** Conversations some page is showing. */
  const retained = new Set<string>();

  /** How many times a release has cleared each conversation. */
  const releases = new Map<string, number>();

  /** Listeners per conversation, dropped with the last unsubscribe. */
  const listeners = new Map<string, Set<() => void>>();

  /** Whether the owner of this store has gone away. */
  let disposed = false;

  /**
   * Tell one conversation's listeners that its list moved.
   *
   * The set is copied before it is walked: a listener that unsubscribes another
   * one (a panel closing while the page is being torn down) must not change the
   * set being iterated.
   *
   * @param id the encoded conversation identity
   */
  function emit(id: string): void {
    const set = listeners.get(id);

    if (set === undefined) return;

    for (const listener of [...set]) listener();
  }

  return {
    get(key: AttachmentKey): AttachmentState {
      if (disposed) return NO_ATTACHMENTS;

      return states.get(attachmentKeyId(key)) ?? NO_ATTACHMENTS;
    },

    subscribe(key: AttachmentKey, listener: () => void): () => void {
      if (disposed) return () => undefined;

      const id = attachmentKeyId(key);
      let set = listeners.get(id);

      if (set === undefined) {
        set = new Set<() => void>();
        listeners.set(id, set);
      }

      set.add(listener);

      let released = false;

      return () => {
        if (released) return;

        released = true;

        const current = listeners.get(id);

        if (current === undefined) return;

        current.delete(listener);

        if (current.size === 0) listeners.delete(id);
      };
    },

    retain(key: AttachmentKey): void {
      if (disposed) return;

      retained.add(attachmentKeyId(key));
    },

    release(key: AttachmentKey): void {
      if (disposed) return;

      const id = attachmentKeyId(key);

      // Not retained -- already released, or never retained: nothing to clear,
      // and clearing would drop a list a page may still be drawing.
      if (!retained.delete(id)) return;

      // The batch that was filling this list may still be reading a file. The
      // revision is how it learns, after the fact, that its list is gone.
      releases.set(id, (releases.get(id) ?? 0) + 1);

      const hadState = states.delete(id);
      const hadListeners = listeners.has(id);

      if (hadState || hadListeners) emit(id);
    },

    isRetained(key: AttachmentKey): boolean {
      if (disposed) return false;

      return retained.has(attachmentKeyId(key));
    },

    releaseRevision(key: AttachmentKey): number {
      if (disposed) return 0;

      return releases.get(attachmentKeyId(key)) ?? 0;
    },

    update(key: AttachmentKey, change: (state: AttachmentState) => AttachmentState): void {
      if (disposed) return;

      const id = attachmentKeyId(key);
      const current = states.get(id) ?? NO_ATTACHMENTS;
      const next = change(current);

      if (next === current) return;

      states.set(id, next);
      emit(id);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      states.clear();
      retained.clear();
      releases.clear();
      listeners.clear();
    },
  };
}
