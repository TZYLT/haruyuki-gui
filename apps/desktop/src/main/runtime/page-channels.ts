/**
 * The two channels a page uses to talk: send, and the draft it is typing into.
 *
 * Why they are registered here rather than beside the runtime's own channels
 *   Both are answerable before the engine is ready, and both have to be: a page
 *   that mounts before the child is up still has to be able to read its draft,
 *   and a send it makes then must come back as a refusal it can show rather than
 *   as a missing handler. Registering them next to the runtime channels would tie
 *   their availability to the runtime's.
 *
 * Why the draft lives in the layout store's file rather than a new one
 *   The store already owns the four rules a draft needs -- a version, a corrupted
 *   copy, a debounce and a single writer -- because it already keeps the window's
 *   arrangement. A second store over a second file would reimplement them, and
 *   the two would disagree about what a corrupted file looks like.
 */

import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  legacyDefaultDraftVerdict,
  listedConversations,
  listConversationPage,
  UNOWNED_DEFAULT_CONVERSATION,
  type ListedConversationPage,
  type ConversationTarget,
} from "@haruyuki/core";
import type { SessionStore } from "@haruyuki/protocol";

import {
  currentShellConversation,
  type ConversationCommandInvoker,
  type PaneBindingRegistry,
} from "./conversation.js";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import { isDraftHomeScope, type DraftHomeScope } from "../../shared/draft-home.js";
import type { WorkspaceMessageAttachments } from "../../shared/workspace-attachments.js";
import { scopedDefaultDraftOwner } from "../../shared/workspace-draft-key.js";
import { scopedDraftChannelFor } from "./draft-home-runtime.js";
import { readWorkspaceAttachments } from "./workspace-message-attachments.js";

/** What the send channel needs from the runtime. */
export interface ConversationSendDeps {
  readonly ipc: IpcMain;
  /** The controller's own send, or `null` while the runtime is not started. */
  readonly send: (
    text: string,
    target?: ConversationTarget,
    files?: WorkspaceMessageAttachments,
  ) => Promise<unknown>;
}

/**
 * The draft pair's provider.
 *
 * Answering through the layout channel rather than the draft store directly is
 * what keeps one writer: that channel already owns the store's version check and
 * its refusal shapes, and a second reader of the same file would be a second
 * answer to what a readable draft is.
 *
 * The scope argument is the activation the request named. The adapter it is bound
 * to adds the home dimension before anything reaches the store; this module keeps
 * working in the keys the shell has always written, so the implicit `default`
 * adoption below stays a same-home rule.
 */
export interface DraftDeps {
  readonly ipc: IpcMain;
  readonly readOnlyAgentId?: () => Promise<string | null>;
  /** The layout channel's own draft verbs, scoped by the runtime controller. */
  readonly channel: {
    handleDraftGet(conversationId: string): Promise<{ text: string | null }>;
    handleDraftSet(conversationId: string, text: string): Promise<unknown>;
    handleDraftClear?(conversationId: string): Promise<unknown>;
  };
}

/** The refusal a page shows when the thing it needs is not up yet. */
const UNAVAILABLE = Object.freeze({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" });

/**
 * The conversation a request names, or `null`.
 *
 * @param raw the untrusted request body
 * @returns the id, when it is one
 */
function conversationIdOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const id = (raw as Record<string, unknown>)["conversationId"];

  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The text a request carries, or `null`.
 *
 * @param raw the untrusted request body
 * @returns the text, when it is a string; the empty string is legal
 */
function textOf(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;

  const text = (raw as Record<string, unknown>)["text"];

  return typeof text === "string" ? text : null;
}

/**
 * The draft scope a request names.
 *
 * Three answers, not two: a request with no scope is a page that has not learned
 * its scope yet, and it is refused rather than routed to whichever home is in
 * force (a write queued under one activation must not land in the next); a
 * request whose scope is present but unreadable is a page this build cannot
 * place -- writing it anywhere would be writing into a home nobody named.
 *
 * @param raw the untrusted request body
 * @returns the scope, `undefined` when none was sent, or `null` when it is malformed
 */
function draftHomeOf(raw: unknown): DraftHomeScope | undefined | null {
  if (typeof raw !== "object" || raw === null) return undefined;
  if (!("draftHome" in raw)) return undefined;

  const value = (raw as Record<string, unknown>)["draftHome"];

  return isDraftHomeScope(value) ? value : null;
}

/** The refusal for a scope this build cannot read, in the protocol's own code. */
const DRAFT_SCOPE_MALFORMED = Object.freeze({
  ok: false,
  code: "DRAFT_INVALID",
  detail: "the draft scope is malformed",
});

/**
 * Register the send channel.
 *
 * @param deps the runtime's send and the IPC registry
 * @returns an idempotent disposer
 */
export function registerConversationSendIpc(deps: ConversationSendDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.conversationSend, async (_event, raw) => {
    const text = textOf(raw);
    const hasFiles = typeof raw === "object" && raw !== null && "attachments" in raw;
    const files = hasFiles ? readWorkspaceAttachments(raw) : null;
    if (hasFiles && files === null)
      return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the attachments are invalid" };

    // An empty or whitespace-only message is not a message. Refusing it here
    // costs nothing and keeps the engine's queue free of blanks.
    if (text === null || (text.trim() === "" && files === null)) {
      return { ok: false, code: "COMMAND_BAD_PAYLOAD", detail: "the message is empty" };
    }

    try {
      const target = (raw as Record<string, unknown>)["target"];

      if (target === undefined) {
        return files === null ? await deps.send(text) : { ok: false, code: "COMMAND_BAD_PAYLOAD" };
      }

      if (typeof target !== "object" || target === null) {
        return { ok: false, code: "COMMAND_BAD_PAYLOAD" };
      }

      const agentId = (target as Record<string, unknown>)["agentId"];
      const conversationId = conversationIdOf(target);

      if (typeof agentId !== "string" || agentId === "" || conversationId === null) {
        return { ok: false, code: "COMMAND_BAD_PAYLOAD" };
      }

      const scope = { agentId, conversationId };
      return files === null ? await deps.send(text, scope) : await deps.send(text, scope, files);
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.conversationSend);
  };
}

/** What the pane-binding channel needs. */
export interface ConversationBindDeps {
  readonly ipc: IpcMain;
  /** The claims, held in the main process only. */
  readonly bindings: PaneBindingRegistry;
  /** Which window a request came from, and which document generation it is in. */
  readonly ledger: {
    keyOf(sender: unknown): string | null;
    generationOf(sender: unknown): number;
  };
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /**
   * Told the binding a pane now holds, once the claim has been verified.
   *
   * A callback rather than the work itself because what follows a claim is the
   * shell's business rather than this channel's: the channel answers one IPC call,
   * and the shell asks the engine for the device state that pane now needs. It is
   * reported after the claim is recorded, so a consumer may read the claim back.
   */
  readonly onClaimed?: (binding: {
    readonly agentId: string;
    readonly conversationId: string;
  }) => void;
}

/** The three verbs the claim channel answers. */
type BindRequest =
  | {
      readonly kind: "claim";
      readonly tabId: string;
      readonly agentId: string;
      readonly conversationId: string;
    }
  | { readonly kind: "release"; readonly token: string };

/**
 * Read one bind request, or `null` when it is not one.
 *
 * @param raw the untrusted payload
 * @returns the request, when every field it needs is the right kind
 */
function bindRequestOf(raw: unknown): BindRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const kind = record["kind"];

  if (kind === "release") {
    const token = record["token"];

    return typeof token === "string" && token !== "" ? { kind, token } : null;
  }

  if (kind !== "claim") return null;

  const tabId = record["tabId"];
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (typeof tabId !== "string" || tabId === "") return null;
  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { kind, tabId, agentId, conversationId };
}

/**
 * Register the pane-binding channel.
 *
 * Why the pair is verified here rather than accepted
 *   A pane's `agentId`/`conversationId` come from the renderer's own state, which
 *   means they also come from whatever the renderer last wrote to its layout.
 *   Accepting them would make a layout document an authorisation. They are
 *   instead checked against what the engine reports, and the answer is a token
 *   rather than an echo: the token names this process's record, so a later
 *   request cannot restate the pair and be believed.
 *
 * Why `not-ready` is its own answer
 *   A pane that mounts before the engine answers is a normal moment, not a
 *   failure. The caller is told the difference so it can show "not ready yet" and
 *   keep the draft, instead of silently reloading some other conversation.
 *
 * @returns an idempotent disposer
 */
export function registerConversationBindIpc(deps: ConversationBindDeps): () => void {
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.conversationBind, async (event: IpcMainInvokeEvent, raw) => {
    const request = bindRequestOf(raw);

    // A malformed request is refused in the same shape as the substantive
    // refusals: the renderer branches on `ok`, and a throw would surface as an
    // unhandled rejection in a page that is trying to mount.
    if (request === null) return { ok: false, reason: "malformed-request" };

    if (request.kind === "release") {
      deps.bindings.release(request.token);

      return { ok: true };
    }

    const senderKey = deps.ledger.keyOf(event.sender);

    if (senderKey === null) return { ok: false, reason: "unusable-sender" };

    const result = await deps.bindings.claim({
      senderKey,
      generation: deps.ledger.generationOf(event.sender),
      tabId: request.tabId,
      agentId: request.agentId,
      conversationId: request.conversationId,
    });

    if (!result.ok) return { ok: false, reason: result.reason };

    // After the claim is recorded, never before: a consumer that read the claim
    // back would otherwise find nothing, and a throw from here must not turn a
    // successful claim into a refusal the pane cannot explain.
    try {
      deps.onClaimed?.({ agentId: request.agentId, conversationId: request.conversationId });
    } catch {
      log("PANE_BINDING_NOTIFICATION_FAILED", {
        agentId: request.agentId,
        conversationId: request.conversationId,
      });
    }

    return { ok: true, token: result.token };
  });

  return () => {
    log("PANE_BINDING_CHANNEL_CLOSED");
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.conversationBind);
  };
}

/** Read a workspace agent or the existing picker scope through the history command client. */
export function registerConversationListIpc(
  ipc: IpcMain,
  invoke: ConversationCommandInvoker | undefined,
): void {
  ipc.handle(BRIDGE_CHANNEL_NAMES.conversationList, async (_event, request: unknown) => {
    const scoped = typeof request === "object" && request !== null;
    const agentId = scoped && "agentId" in request ? request.agentId : undefined;
    const after = scoped && "after" in request ? request.after : request;
    if (scoped && (typeof agentId !== "string" || agentId.trim() === "")) {
      return { ok: false, reason: "Invalid conversation list agent." };
    }
    if (after !== null && (typeof after !== "string" || after === "")) {
      return { ok: false, reason: "Invalid conversation list cursor." };
    }

    if (invoke === undefined) return { ok: false, reason: "The engine is unavailable." };

    /** The engine's own rows for the page being asked for, before projection. */
    let raw: readonly unknown[] | null = null;

    // Observe the reply, never rewrite it: the wrapped call returns exactly what
    // the command path answered, so the only trace of this is the store's own
    // revision. The rows are captured before the projection renames their fields
    // because the session store keys a conversation by `id` and `agent_id` and
    // keeps the window it states, which the projection does not carry.
    const observed: ConversationCommandInvoker = async (call) => {
      const reply = await invoke(call);
      const rows = listedConversations(reply);

      if (rows !== null) raw = rows;

      return reply;
    };

    const scope = typeof agentId === "string" ? { agentId } : currentShellConversation();
    const page = await listConversationPage(observed, scope, after);
    fileConversationPage(page, raw, typeof agentId === "string" ? agentId : null);

    return page;
  });
}

/**
 * The session store a conversation listing is filed into.
 *
 * A cell rather than a third parameter because the registrar's one call site is
 * the runtime shell, which is already at its size limit and cannot grow another
 * dependency. The composition root installs the store once, before a window can
 * ask; a build that never installs one answers exactly as it did before.
 */
let sessionStore: SessionStore | null = null;

/**
 * Install the store the listing handler files its rows into.
 *
 * @param store the app's session store
 */
export function installConversationListStore(store: SessionStore): void {
  sessionStore = store;
}

/**
 * The store {@link installConversationListStore} installed, or `null` before one.
 *
 * Read by the context-limit filing beside the listing handler: both answer for
 * one app-wide store, so both read the same cell rather than each holding a copy
 * that could be a different store.
 *
 * @returns the installed store, or `null` when nothing installed one
 */
export function installedSessionStore(): SessionStore | null {
  return sessionStore;
}

/**
 * File one listing page into the session store.
 *
 * `next` is the page's own pagination cursor and the only `hasMore` this side may
 * claim: it is computed from the lookahead row the engine answered with, not
 * guessed from the rows. The renderer's answer is the `page` object itself,
 * returned by the caller untouched.
 *
 * @param page the answer about to be returned to the renderer
 * @param rows the raw rows the engine answered with, or `null` for none
 */
function fileConversationPage(
  page: ListedConversationPage,
  rows: readonly unknown[] | null,
  scopedAgentId: string | null,
): void {
  if (sessionStore === null || !page.ok || rows === null) return;

  try {
    // The store narrows every row itself and never throws on one it cannot read,
    // so the assertion only says "these are the untrusted rows it expects".
    const accepted =
      scopedAgentId === null
        ? rows
        : rows.filter(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              "agent_id" in row &&
              row.agent_id === scopedAgentId,
          );
    sessionStore.ingestConversations(accepted as readonly Readonly<Record<string, unknown>>[], {
      hasMore: page.next !== null,
    });
  } catch {
    // A store that refuses a page costs its next frame, not the listing the
    // renderer asked for.
  }
}

/**
 * Register the draft pair.
 *
 * @param deps the store's two verbs and the IPC registry
 * @returns an idempotent disposer
 */
export function registerDraftIpc(deps: DraftDeps): () => void {
  // One adapter for both verbs: the layout channel's keys are the shell's own,
  // and the home dimension is added here, above the store, for every request.
  const channel = scopedDraftChannelFor(deps.channel);

  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.draftRead, async (_event, raw) => {
    const conversationId = conversationIdOf(raw);
    const scope = draftHomeOf(raw);

    if (conversationId === null) return UNAVAILABLE;
    if (scope === null) return DRAFT_SCOPE_MALFORMED;

    try {
      const scoped = await channel.handleDraftGet(conversationId, scope);

      // A scope the ledger refused is not "no draft stored": the page must keep its
      // slot unread rather than record an empty conversation as a fact.
      if (!("text" in scoped)) return scoped;

      if (scoped.text !== null) return scoped;

      // The layout key for an implicit `default` conversation names its owner;
      // a named conversation is stored under its own id and has no unowned
      // ancestor to adopt.
      const owner = scopedDefaultDraftOwner(conversationId);
      if (owner === null) return scoped;

      // `readOnlyAgentId` answers `null` for both "no agent" and "several
      // agents". The verdict treats both as `leave`, so a draft nobody can name
      // stays where it is; a host that lists one agent hands over that list.
      const only = (await deps.readOnlyAgentId?.()) ?? null;
      const verdict = legacyDefaultDraftVerdict({
        conversationId: UNOWNED_DEFAULT_CONVERSATION,
        agentId: owner,
        agents: only === null ? [] : [only],
      });

      if (verdict !== "adopt") return scoped;

      const legacy = await channel.handleDraftGet(UNOWNED_DEFAULT_CONVERSATION, scope);
      const current = await channel.handleDraftGet(conversationId, scope);
      if (!("text" in legacy) || !("text" in current)) return current;
      if (legacy.text === null || current.text !== null) return current;

      const saved = await channel.handleDraftSet(conversationId, legacy.text, scope);
      if (typeof saved !== "object" || saved === null || !("ok" in saved) || saved.ok !== true) {
        return current;
      }
      await channel.handleDraftClear?.(UNOWNED_DEFAULT_CONVERSATION, scope);
      return legacy;
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.draftWrite, async (_event, raw) => {
    const conversationId = conversationIdOf(raw);
    const text = textOf(raw);
    const scope = draftHomeOf(raw);

    if (conversationId === null || text === null) return UNAVAILABLE;
    if (scope === null) return DRAFT_SCOPE_MALFORMED;

    try {
      return channel.handleDraftSet(conversationId, text, scope);
    } catch (thrown: unknown) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.draftRead);
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.draftWrite);
  };
}

/** What the renderer's diagnostic route needs. */
export interface DiagDeps {
  /** The IPC registry. */
  readonly ipc: IpcMain;
  /** The shell's log sink: a code and counters, never content. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Register the renderer's one-way diagnostic route.
 *
 * A page that cannot say anything leaves a defect invisible in the file a support
 * bundle collects: three separate fixes were aimed at the main process because its
 * half was the only half that could be observed, while the fault was in the
 * renderer the whole time. This is that voice, and it is deliberately narrow --
 * a code and a bag of counters, no message text, never awaited.
 *
 * @param deps the log sink and the IPC registry
 * @returns an idempotent disposer
 */
export function registerDiagIpc(deps: DiagDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.diagEvent, (_event, raw) => {
    const record =
      typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
    const code = record?.["code"];

    // A code is the whole point: an entry that cannot be identified in the log is
    // noise, and an unbounded string would let a page write whatever it liked.
    if (typeof code !== "string" || code === "" || code.length > 64) return { ok: false };

    const detail = record?.["detail"];
    const bag = typeof detail === "object" && detail !== null ? (detail as object) : {};

    try {
      deps.log(`renderer.${code}`, bag as Record<string, unknown>);
    } catch {
      // A log sink that throws must not cost the page its listener.
    }

    return { ok: true };
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.diagEvent);
  };
}
