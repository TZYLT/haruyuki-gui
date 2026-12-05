/**
 * What the page needs from its shell in order to talk.
 *
 * Why a context and not `PageProps`
 *   `params` is persisted in the host's layout document and handed back on
 *   restore, so anything put there becomes part of what the host writes to disk:
 *   a function would be dropped, and a handle would be a lie about what survives a
 *   reload. The verbs below are session state, which is exactly what the
 *   feed and display-preference contexts already carry.
 *
 * Why the shell supplies the conversation id
 *   The page does not know which conversation it is showing. The shell resolved
 *   that when it bound a runtime, and the id is the key the draft store and the
 *   live path are both looked up by. A page that guessed would read somebody
 *   else's draft.
 *
 * Why the fallback answers rather than throws
 *   The panel mounts this page before a runtime exists, by design. Sending then
 *   has to fail in a way the composer can show, and a throw during render would
 *   take the whole page down for a state the page already draws.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { CompactionFailure, CompactionPhase } from "@haruyuki/core/compaction";

import type { CommandSupport } from "./conversation-commands.js";
import type { ConversationModelTransport } from "./conversation-model.js";
import type { DraftKeyOf } from "./drafts/workspace-drafts.js";
import type {
  AttachmentPayload,
  ConversationAttachments,
} from "./pages/conversation-attachments.js";
import type { SendOutcome } from "./use-composer.js";

/**
 * The three compaction steps a page may ask its host for.
 *
 * One interface rather than a member on each command name: the compaction store
 * takes exactly this shape, and the two shells answer it in their own way, so a
 * page never learns which shell it is running in.
 */
export interface CompactionTransport {
  selectBlock?(number: number): Promise<
    | {
        readonly ok: true;
        readonly selection: { readonly number: number; readonly boundaryMessageId: string };
      }
    | { readonly ok: false; readonly reason: string }
  >;
  prepare(target: {
    readonly conversationId: string;
    /**
     * The owner, when the page has one.
     *
     * The page usually does not: the pair belongs to the window's binding. An
     * empty string therefore means "this side cannot say" and the host resolves
     * it; a real id here is a caller that does know, and the host uses it.
     */
    readonly agentId?: string;
  }): Promise<CompactionPhase>;
  commit(target: {
    readonly conversationId: string;
    readonly prepareId: string;
    readonly blockIndex?: number;
  }): Promise<CompactionPhase>;
  cancel(target: {
    readonly conversationId: string;
    readonly prepareId: string;
  }): Promise<CompactionPhase>;
}

/**
 * The phase a step answers when this window has no engine to run it.
 *
 * `unknown` rather than a throw: a page is drawn before a runtime exists, and an
 * exception on the way to its first paint would take the window down for a state
 * the page already knows how to draw.
 */
function unavailableCompaction(reason: string): CompactionPhase {
  const failure: CompactionFailure = { kind: "unknown", commandCode: null, engineText: reason };

  return { kind: "failed", failure };
}

/** A reply from the host for the conversation that initiated the command. */
export type ReloadCommandResult =
  | {
      readonly kind: "completed";
      readonly output: string | null;
      readonly reference?: "mods";
      /**
       * One follow-up the receipt offers, when the host has one the reader can
       * take without retyping the command.
       *
       * The page draws exactly one button for it and never interprets it: the
       * label is the host's own words (English machine text, like the receipt
       * beside it) and `run` is a host verb that touches nothing this page owns.
       * A receipt without this member is drawn exactly as it was before, which is
       * why it is optional: a host that has no follow-up says nothing.
       */
      readonly action?: {
        readonly label: string;
        readonly run: () => void;
      };
    }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unknown" };

export type ReloadCommandState = { readonly kind: "pending" } | ReloadCommandResult;

/** The reload action and the availability advertised for its current binding. */
export interface ReloadTransport {
  /** Identifies the binding in shared view state and is stable across mirrors. */
  readonly scopeKey: string;
  readonly availability: CommandSupport;
  /** The host's shared receipt when each pane runs in its own document. */
  readonly receipt?: { readonly state: ReloadCommandState | null };
  /** Capture the host's current binding when creating the action. */
  readonly run: () => Promise<ReloadCommandResult>;
}

/** One context-window write, as the page asks its host for it. */
export interface ContextLimitWrite {
  /** The window the reader asked for, already judged against the floor. */
  readonly tokens: number;
  /** Whether the number is the model's own default rather than one they typed. */
  readonly reset: boolean;
  /** Whether the reader lifted the floor themselves with `--override`. */
  readonly override: boolean;
}

/**
 * What the host did with one context-window write.
 *
 * `refused` carries a sentence for the same reason a reload's does: the engine's
 * own words are the only thing that can say why a write it was asked for did not
 * land, and a page has no engine vocabulary to translate a code with. An `applied`
 * answer is the host saying the engine took it and the store now holds it, which
 * is the only pair that may leave the reader's line looking accepted.
 */
export type ContextLimitWriteResult =
  { readonly kind: "applied" } | { readonly kind: "refused"; readonly reason: string };

/**
 * The context-window setting verb, when the host wired one.
 *
 * `defaultWindow` is the model catalogue's own window, which is the host's fact:
 * a page has never seen a catalogue, a model listing or an agent record. Absent,
 * the page refuses a reset and skips the model ceiling rather than guessing a
 * window nobody named -- the same rule the local action applies to a missing
 * write.
 *
 * One write, two entities: whether a window belongs to the agent or to the
 * conversation is a fact about this engine's model of a conversation, so the host
 * decides it. A page that could tell would be a second copy of that rule.
 */
export interface ContextLimitTransport {
  /** The window the model is configured with, when this host can name it. */
  readonly defaultWindow?: number;
  /** Perform one write against the conversation the reader typed into. */
  write(conversationId: string, change: ContextLimitWrite): Promise<ContextLimitWriteResult>;
}

/**
 * The part of one pending-prefix report this page reads.
 *
 * Four flags, because "empty" means more than one thing: `hasSnapshot: false` is
 * a conversation with no frozen prefix rather than a clean one; `memoryReachable:
 * false` is the report admitting its memory half could not be read; `dirty` is
 * the uncommitted working tree, which is deliberately not part of `hasPending`;
 * and the tool names travel because a changed declaration can keep every name.
 *
 * The host narrows the engine's report to exactly these before it crosses, so
 * this is the shape a page can reason about and nothing wider.
 */
export interface ContextPendingReport {
  readonly hasSnapshot: boolean;
  readonly hasPending: boolean;
  readonly memoryReachable?: boolean;
  readonly dirty: boolean;
  readonly tools: {
    readonly changed: boolean;
    readonly added: readonly string[];
    readonly removed: readonly string[];
  };
}

/**
 * What the host answered when the page asked what is registered but not applied.
 *
 * Three arms, and the difference between the last two is the point: `refused` is
 * the engine answering (and `unsupported` says it answered "this backend cannot
 * serve the read"), while `no-answer` is nobody answering -- a timeout, a dropped
 * frame, a call that threw. Worded as one sentence, a timeout would claim
 * something about the engine that nothing measured.
 */
export type ContextPendingReply =
  | { readonly kind: "refused"; readonly reason: string; readonly unsupported: boolean }
  | { readonly kind: "no-answer"; readonly reason: string }
  | { readonly kind: "report"; readonly report: ContextPendingReport };

/**
 * The pending-prefix question, when the host has a route to it.
 *
 * Optional for the same reason the context-window write is: a host without the
 * route still satisfies the interface, and the command then reports that this
 * build cannot answer rather than drawing an empty list nobody produced.
 */
export interface ContextPendingTransport {
  /** Ask one conversation what its frozen prefix registered but did not apply. */
  ask(conversationId: string): Promise<ContextPendingReply>;
}

/**
 * The settings entry a host can offer a conversation command that opens settings.
 *
 * Why this rides on the command transport
 *   The settings page is a sibling of the conversation, so the provider that
 *   injects its verbs is not above the conversation page in every shell. A
 *   command like `/config secret` then had no host facts to land on and the menu
 *   drew it as not wired, although the shell had one. The transport is the one
 *   object every conversation page already receives from its host, so the host
 *   states there what it can actually open.
 *
 * Why the pair and the generation are the host's
 *   The settings page authorises every scoped write against the pair it bound and
 *   the generation it serves. A page that stamped its own would disagree with the
 *   host after a reconnect; these are copied from the host's own reading.
 *
 * Why `writeCwd` is a verb and not a section flag
 *   `/cd` is the one settings command that writes instead of navigating. The
 *   verb is the settings page's own write, passed through unchanged, so there is
 *   one write layer and one authorisation path rather than a second one for the
 *   conversation's line.
 */
export interface ConversationSettingsRoute {
  /** The pair the host serves settings for, or `null` before it can name one. */
  readonly scope: {
    readonly agentId: string;
    readonly conversationId: string;
  } | null;
  /** The connection generation the host serves, stamped on every scoped write. */
  readonly generation: number;
  /**
   * The settings sections this host can open.
   *
   * Named by the command's own verbs rather than by the layout's route ids, so a
   * host states what it can reach and the page keeps deciding where a route
   * lives.
   */
  readonly sections: {
    readonly secrets: boolean;
    readonly experiments: boolean;
    readonly compaction: boolean;
  };
  /** The settings page's own working-directory write, when the host has one. */
  readonly writeCwd?: import("./settings-main/index.js").SettingsMainActions["writeCwd"];
}

/** Actions provided by the host for one confirmed conversation binding. */
export interface ConversationCommandTransport {
  readonly scopeKey: string;
  readonly availableSkills?:
    import("./pages/conversation-skill-actions.js").SkillDeclarationReading | null;
  readonly runtimeWords?: readonly import("./conversation-command-tree.js").RuntimeCommandWord[];
  /** The settings entry points this host can open, when it has any. */
  readonly settings?: ConversationSettingsRoute;
  readonly supports: (path: string) => boolean;
  readonly run: (path: string, args: string) => Promise<ReloadCommandResult>;
}

/** The verbs a conversation page calls. */
export interface ConversationTransport {
  readonly commands?: ConversationCommandTransport;
  readonly model?: ConversationModelTransport;
  readonly agentId?: string;
  readonly draftKeyOf?: DraftKeyOf;
  readonly files?: {
    readonly memory: ConversationAttachments;
    send(
      text: string,
      parts: readonly AttachmentPayload[],
    ): Promise<{ outcome: SendOutcome; stored: boolean }>;
  };
  /**
   * The conversation this page shows, or `null` before a runtime is bound.
   *
   * A value rather than a function because it is read during render as the key
   * of two lookups, and a page cannot await one.
   */
  readonly conversationId: string | null;
  /** Send one message into it. */
  readonly send: (text: string) => Promise<SendOutcome>;
  /** Ask the engine to stop the running turn. */
  readonly stop: () => void;
  /** Read the stored draft for one conversation. */
  readonly readDraft: (conversationId: string) => Promise<string | null>;
  /** Write one conversation's draft back. The page debounces. */
  readonly writeDraft: (conversationId: string, text: string) => Promise<void>;
  /** The host receives each committed edit and publishes clears after sends. */
  readonly liveDrafts?: boolean;
  /**
   * The three compaction steps, each answering with the phase it produced.
   *
   * Grouped as one object rather than three verbs so the page can hand it
   * straight to a compaction store: the store's own contract is exactly these
   * three, and a page that had to rename them would be a translation layer with
   * nothing to translate.
   *
   * The owner id is not a parameter. The page knows which conversation it draws,
   * but only the host knows which agent owns it and only the host may name the
   * capability, so a host resolves the pair itself before it sends.
   *
   * Optional so a host that cannot compact yet still satisfies the interface; a
   * page that calls it where it is absent gets a refusal rather than a throw.
   */
  readonly compact?: CompactionTransport;
  readonly reload?: ReloadTransport;
  /**
   * The context-window write `/context-limit` performs, when it has one.
   *
   * Optional so a host without a settings route still satisfies the interface; the
   * command then reports that it is not wired here instead of sending the line as
   * a message the engine would read as prose.
   */
  readonly contextLimit?: ContextLimitTransport;
  /**
   * The pending-prefix report `/context pending` asks for, when it has one.
   *
   * Optional so a host with no route to the frozen prefix still satisfies the
   * interface; the command then answers that this build cannot say, instead of
   * drawing "nothing is waiting" over a question nobody asked.
   */
  readonly contextPending?: ContextPendingTransport;
}

/**
 * The value a page gets when its shell injected nothing.
 *
 * Every verb refuses, in the one shape each already has a branch for: the composer
 * shows the engine's own words, and a draft read answers empty. Nothing throws,
 * because a page mounted without a runtime is an ordinary state.
 */
export const UNAVAILABLE_TRANSPORT: ConversationTransport = Object.freeze({
  conversationId: null,
  send: (): Promise<SendOutcome> =>
    Promise.resolve({ kind: "failed", reason: "this window has no engine to send to yet" }),
  stop: (): void => undefined,
  readDraft: (): Promise<string | null> => Promise.resolve(null),
  writeDraft: (): Promise<void> => Promise.resolve(),
  // Every step refuses in the shape the store already branches on, so a page
  // mounted without a runtime draws "the compaction did not finish" rather than
  // throwing on the way to its first paint.
  compact: Object.freeze({
    prepare: (): Promise<CompactionPhase> =>
      Promise.resolve(unavailableCompaction("this window has no engine to compact with yet")),
    commit: (): Promise<CompactionPhase> =>
      Promise.resolve(unavailableCompaction("this window has no engine to compact with yet")),
    cancel: (): Promise<CompactionPhase> =>
      Promise.resolve(unavailableCompaction("this window has no engine to compact with yet")),
  }),
});

/** The context, private so the hook is the only way in. */
const TransportContext = createContext<ConversationTransport | null>(null);

/** Props of {@link ConversationTransportProvider}. */
export interface ConversationTransportProviderProps {
  /** The shell's verbs. */
  readonly value: ConversationTransport;
  /** The subtree that may use them. */
  readonly children: ReactNode;
}

/**
 * Provide one shell's transport to a page subtree.
 *
 * @param props the value and the subtree
 * @returns the provider element
 */
export function ConversationTransportProvider(
  props: ConversationTransportProviderProps,
): ReactElement {
  return (
    <TransportContext.Provider value={props.value}>{props.children}</TransportContext.Provider>
  );
}

/**
 * Read the transport of the surrounding provider.
 *
 * @returns the shell's verbs, or the explicit refusing ones; never throws
 */
export function useConversationTransport(): ConversationTransport {
  return useContext(TransportContext) ?? UNAVAILABLE_TRANSPORT;
}
