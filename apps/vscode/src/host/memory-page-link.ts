/**
 * The memory page's host half, as this shell builds it.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/memory` draws one
 * `MemoryPageInjection` and owns no transport. Its panel side
 * (`../webview/memory-page-container.tsx`) posts one request per read and draws
 * the answer it is handed under the id it asked with. This module is the host
 * end of that pair: it holds the panel's channel, the conversation the host
 * confirmed for it, and the shared memory action; it reads the request the
 * document posted, refuses or forwards it, and posts exactly one answer for it.
 *
 * ## Why the page link builds it, not the panel skeleton
 *
 * `createPageLink` is the one point that holds a panel, the conversation the
 * host confirmed for it and the core pipe. `./panel-assembly.ts` runs before any
 * of those exist: it receives a finished link from its caller and owns only the
 * document, the frame path and the inbound subscription. Memory is a page
 * direction like the topic or search channel, so it is built beside them and
 * released by the same `dispose`.
 *
 * ## Why the scope is the host's, never the frame's
 *
 * A memory request names one read -- the folder listing, one file, or one
 * file's history -- and, for the last two, the path it wants. The agent comes
 * from the pair the host confirmed for this panel, the same pair the command
 * path trusts. A panel with no confirmed pair is told so and answers no read at
 * all: a read sent without an agent would be refused by the engine and cost a
 * round trip to learn a fact the host already knew.
 *
 * ## Why the binding is stated rather than inferred
 *
 * The document has no way to see the host's confirmed conversation, so this
 * module posts it: once when the direction is built, and again whenever the
 * document announces itself, because a document that reloaded never saw the
 * first message. A stated scope is what lets the panel draw its own
 * missing-binding surface before anything is read, and it is the stamp every
 * answer carries, so an answer for a scope the panel has left is dropped by the
 * panel rather than painted under the current one.
 *
 * ## Why the memory action is composed here
 *
 * `createMemoryActions` is the shared data plane: it validates the request,
 * sends through the injected transport and decodes the answer. Composing it
 * here rather than re-implementing a request means this panel and any other
 * memory surface cannot disagree about what one read is. The action's list read
 * settles on the chunk the command layer answered; a later chunk of the same
 * request is not routed here, which is why a folder the engine split across
 * several frames is marked as partial instead of being presented as whole.
 *
 * ## Why the sender classifies command failures
 *
 * The command layer and the engine client each have a failure vocabulary, and
 * the action's port accepts only the engine client's. The five command-layer
 * codes are translated here -- an unavailable channel is disconnected, an
 * unknown capability is a build problem, a refusal is rejected -- and the
 * layer's own sentence travels beside the code, never parsed.
 *
 * ## Why the reading is projected here
 *
 * The panel may not value-import the engine client and may not know a wire id.
 * The action's view is engine-shaped (`size` is a byte count, a chunk flag is
 * called `done`); the page's reading is the shape the body draws, and the
 * projection between the two belongs to the one side allowed to read an engine
 * answer.
 */

import {
  createMemoryActions,
  memoryGraphOf,
  type CommandCall,
  type CommandReply,
  type EngineClientError,
  type MemoryActions,
  type MemoryCommitView,
  type MemoryFailure,
  type MemoryFileReading,
  type MemoryHistoryReading,
  type MemoryListReading,
  type MemorySend,
} from "@haruyuki/core";
import type {
  MemoryCommit,
  MemoryFailure as PageFailure,
  MemoryFailureKind,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryListReading as PageListReading,
  MemoryScope,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import {
  answerMemoryLifecycleRequest,
  MEMORY_LIFECYCLE_CAPABILITIES_KIND,
  type MemoryLifecycleCapabilitiesMessage,
} from "./memory-lifecycle-link.js";

/* ------------------------------------------------------------------------- */
/* What the document posts                                                   */
/* ------------------------------------------------------------------------- */

/** The three reads this page may ask for. Nothing here writes. */
export type MemoryPageRead = "list" | "file" | "history";

/**
 * Webview to host: one read, named so its answer can be matched.
 *
 * `path` is the folder-relative path the reader selected; it is absent for the
 * listing and required for the other two. The page never names an agent, a home
 * or a conversation: the host holds those, and a scope in the payload would be
 * a second claim about whose memory is being read.
 */
export interface MemoryPageRequestMessage {
  readonly kind: "memory.page.request";
  /** This document's id for the read; unique within the page's lifetime. */
  readonly requestId: string;
  /** Which read is wanted. */
  readonly action: MemoryPageRead;
  /** The file the reader selected; present only for `file` and `history`. */
  readonly path?: string;
}

/* ------------------------------------------------------------------------- */
/* What this module answers                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Host to webview: the scope every later answer is read under, or none.
 *
 * `scope` is `null` when the host has no confirmed conversation for this panel,
 * and `reason` then carries the host's own sentence. The panel draws its
 * missing-binding surface from that; it sends nothing while it stands.
 */
export interface MemoryPageBindingMessage {
  readonly kind: "memory.page.binding";
  readonly scope: MemoryScope | null;
  /** Why no scope is confirmed; absent when a scope is stated. */
  readonly reason?: string;
}

/** Host to webview: one finished folder listing, in the shape the body draws. */
export interface MemoryPageListAnswer {
  readonly kind: "memory.page.list";
  readonly requestId: string;
  /** The scope the listing was read under. */
  readonly scope: MemoryScope;
  readonly reading: PageListReading;
}

/** Host to webview: one finished file read. */
export interface MemoryPageFileAnswer {
  readonly kind: "memory.page.file";
  readonly requestId: string;
  readonly scope: MemoryScope;
  /** The path this read answered for. */
  readonly path: string;
  readonly file: MemoryFileContent;
}

/** Host to webview: one finished history read. */
export interface MemoryPageHistoryAnswer {
  readonly kind: "memory.page.history";
  readonly requestId: string;
  readonly scope: MemoryScope;
  /** The path whose history this is. */
  readonly path: string;
  readonly commits: readonly MemoryCommit[];
  /** Whether the engine held older commits than the ones returned. */
  readonly truncated: boolean;
}

/** Host to webview: no reading, and the classified failure saying why. */
export interface MemoryPageFailedAnswer {
  readonly kind: "memory.page.failed";
  readonly requestId: string;
  /** The scope the read was attempted under. */
  readonly scope: MemoryScope;
  readonly failure: PageFailure;
}

/** Every answer this module posts, as one closed union. */
export type MemoryPageAnswer =
  MemoryPageListAnswer | MemoryPageFileAnswer | MemoryPageHistoryAnswer | MemoryPageFailedAnswer;

/* ------------------------------------------------------------------------- */
/* What the link is handed                                                   */
/* ------------------------------------------------------------------------- */

/** What one memory page link is built from. */
export interface MemoryPageLinkDeps {
  /** Post one answer or one binding statement to this panel's document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /**
   * Observe the conversation the host is on, when this build can say.
   *
   * A panel opened before the window settled its pair has nothing to read yet;
   * the settlement is what gives it one. Without this the page would keep its
   * missing-binding surface until the reader reloaded the panel, because the
   * document announces itself once and the host has no second occasion to speak.
   */
  readonly onBindingChange?: (listener: () => void) => () => void;
  /**
   * The backup location and store, when this build can reset with a backup.
   *
   * Absent means the page's reset verbs are not mounted: the direction
   * announces no reset capability, and the document draws no reset control.
   */
  readonly backup?: MemoryResetBackupHost;
  /** Diagnostic sink: codes and ids, never a path or a body. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one memory page needs, with the panel's lifetime. */
export interface MemoryPageLink {
  /**
   * Take one raw message from the document.
   *
   * @param raw whatever reached the panel's inbound subscription
   */
  receive(raw: unknown): void;
  /**
   * State the scope the host currently has, or that it has none.
   *
   * Idempotent: the document compares the scope with the one it is drawing, so
   * a repeated statement changes nothing.
   */
  publishBinding(): void;
  /** Stop listening and stop answering. Idempotent. */
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A read that arrived before the panel had a confirmed conversation. */
const NO_BINDING_TEXT = "This memory page has no confirmed conversation, so nothing was read.";

/** A request whose members could not be read. */
const UNREADABLE_REQUEST_TEXT = "The memory request could not be read.";

/** A read this module could not answer, which is its own fault rather than the engine's. */
const READ_FAILED_TEXT = "The memory read could not be answered.";

/* ------------------------------------------------------------------------- */
/* Reading one request                                                       */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/**
 * Read one value as a non-blank string.
 *
 * @param value any value @returns the string, or `null` when it is not one
 */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** One request, read far enough to say what to do with it. */
type RequestRead =
  | {
      readonly kind: "read";
      readonly requestId: string;
      readonly action: "list";
    }
  | {
      readonly kind: "read";
      readonly requestId: string;
      readonly action: "file" | "history";
      readonly path: string;
    }
  | { readonly kind: "refused"; readonly requestId: string };

/**
 * Read one panel message as a memory read.
 *
 * The kind is checked first so another family's message is returned as `null`
 * and reaches the channels below untouched. A frame that names the kind but
 * carries no readable request id is ignored rather than answered: an answer
 * needs an id to travel under, and inventing one would answer an ask the page
 * never made. A readable id with an unreadable action or path is `refused` so
 * the page hears back instead of waiting.
 *
 * No field falls back: a blank path is a missing path, and substituting the
 * selected file would read something the reader did not ask for.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the read, the refusal, or `null` when this message is not a request
 */
function readRequest(raw: unknown): RequestRead | null {
  const record = readRecord(raw);

  if (record === null || record["kind"] !== "memory.page.request") return null;

  const requestId = readId(record["requestId"]);

  if (requestId === null) return null;

  const action = record["action"];

  if (action === "list") return { kind: "read", requestId, action };

  if (action !== "file" && action !== "history") return { kind: "refused", requestId };

  const path = readId(record["path"]);

  return path === null ? { kind: "refused", requestId } : { kind: "read", requestId, action, path };
}

/* ------------------------------------------------------------------------- */
/* Projecting an action answer onto the page's reading                       */
/* ------------------------------------------------------------------------- */

/**
 * Project one list entry onto the row the body draws.
 *
 * The entry's body and mime type are not carried: the reader shows the
 * authoritative file read, and a list snapshot is not it. The entry's resolved
 * `references` are consumed by {@link listReadingOf} into the graph, not carried
 * as a raw field: a link reaches the webview as a checked graph edge, and the
 * engine's own resolution rules stay in one place.
 *
 * @param entry the action's row
 * @returns the page's row
 */
function entryOf(entry: MemoryListReading["entries"][number]): MemoryFileEntry {
  return {
    path: entry.path,
    isSystem: entry.isSystem,
    description: entry.description,
    sizeBytes: entry.size,
    kind: entry.kind,
  };
}

/**
 * Project one list reading onto the shape the body draws.
 *
 * `done` is the inverse of the action's truncation flag, which the action sets
 * both when the engine had more chunks and when a host stopped assembling early.
 * A read that is not known to be complete therefore says so, and the body draws
 * its partial notice instead of the whole-folder count.
 *
 * @param reading the action's reading
 * @returns the page's reading
 */
function listReadingOf(reading: MemoryListReading): PageListReading {
  return {
    entries: reading.entries.map(entryOf),
    done: !reading.truncated,
    total: reading.total,
    memfsEnabled: reading.memfsEnabled,
    memfsInitialized: reading.memfsInitialized,
    // Shaped from this same reading, whose entries carry the resolved
    // references the read asked for. An answer read without the flag states no
    // entry's links, and the reader reports that as unreadable rather than as a
    // store with no links.
    graph: memoryGraphOf(reading),
  };
}

/**
 * Project one file reading onto the shape the body draws.
 *
 * `truncated` is `false` rather than a guess: the action does not cap a read, so
 * the content it returned is the file. A read answer carries no byte count and
 * the host counts no characters, which the page states as "not reported".
 *
 * @param reading the action's reading
 * @returns the page's content
 */
function fileContentOf(reading: MemoryFileReading): MemoryFileContent {
  return {
    path: reading.path,
    content: reading.content,
    encoding: reading.encoding,
    truncated: false,
    sizeBytes: null,
    returnedChars: null,
  };
}

/**
 * Project one history reading onto the page's commit rows.
 *
 * @param commit the action's commit
 * @returns the page's commit
 */
function commitOf(commit: MemoryCommitView): MemoryCommit {
  return {
    sha: commit.sha,
    message: commit.message,
    timestamp: commit.timestamp,
    authorName: commit.authorName,
  };
}

/* ------------------------------------------------------------------------- */
/* Classifying a failure                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The page's failure kind for one action code.
 *
 * The action's vocabulary is wider than the page's, so the classes are stated
 * once, here. An unclassified code is `unsupported` rather than `engine`: it
 * means this surface could not use the answer, not that the engine refused.
 *
 * `scope-mismatch` is never produced here -- that arm is the panel's own
 * statement about a reading for a scope it has left, and the host has no
 * standing to claim it.
 *
 * @param code one action failure code
 * @returns the page's kind
 */
function failureKindOf(code: string): MemoryFailureKind {
  switch (code) {
    case "permission-denied":
      return "permission-denied";
    case "not-found":
      return "not-found";
    case "timeout":
    case "transport-failed":
    case "TIMEOUT":
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return "transport";
    case "refused":
    case "invalid-request":
    case "outside-root":
    case "REJECTED":
      return "engine";
    default:
      return "unsupported";
  }
}

/**
 * Turn one classified action failure into the page's failure.
 *
 * The action's own sentence is relayed untouched: it is the engine's text when
 * the engine wrote one and the action's account otherwise, and the page draws it
 * verbatim below its heading. An empty message is kept empty rather than filled
 * with a sentence of this module's, because the page replaces only an empty one
 * with its fallback.
 *
 * @param failure the action's failure
 * @returns the page's failure
 */
function pageFailureOf(failure: MemoryFailure): PageFailure {
  return { kind: failureKindOf(failure.code), message: failure.message };
}

/* ------------------------------------------------------------------------- */
/* The engine port                                                           */
/* ------------------------------------------------------------------------- */

/**
 * Classify one command failure for the memory action's port.
 *
 * The engine client's codes pass through unchanged; the five command-layer
 * codes have no meaning on the memory port, so each is mapped onto the client
 * code that names the same fact. The command layer's own sentence is kept as
 * `detail`, and the engine's `engineText` travels beside it when it exists.
 *
 * @param reply the failed command reply
 * @returns the classified failure the port reports
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the memory read",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the memory request");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the action's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the memory request");
  }
}

/**
 * Build the action's sender over the host's command invoker.
 *
 * The binding is the one read for this request, not a second read of the same
 * getter: the body and the envelope then name the same agent, and a conversation
 * that moved between two reads of the getter could not split them.
 *
 * @param invoke the command route to the child
 * @param binding the pair the host confirmed for this panel
 * @returns the port the shared action sends through
 */
function createSender(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  binding: TrustedBinding,
): MemorySend {
  return async (request) => {
    const body = readRecord(request.body);

    // The action builds a record body for every read it sends, so a body that is
    // not one is this module's own bug rather than a request the engine could
    // answer. Refusing it here keeps the envelope's two fields from disagreeing
    // about what was sent.
    if (body === null) {
      return {
        ok: false,
        error: { code: "REJECTED", detail: "the memory read carried no request body" },
      };
    }

    const reply = await invoke({
      capability: request.capability,
      body,
      runtime: { agent_id: binding.agentId, conversation_id: binding.conversationId },
    });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    // The memory capabilities are request/response, so `accepted` is a contract
    // violation, not a result: nothing arrived that the action could decode.
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : {
          ok: false,
          error: {
            code: "MALFORMED_RESPONSE",
            detail: "the memory command reported acceptance where an answer was owed",
          },
        };
  };
}

/* ------------------------------------------------------------------------- */
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Build the host half of one memory page.
 *
 * @param deps the panel channel, the trusted binding, the settlement to follow
 *   and the command route
 * @returns the directions the page link drives and releases
 */
export function createMemoryPageLink(deps: MemoryPageLinkDeps): MemoryPageLink {
  /** `true` after disposal, so a late answer posts into a released panel. */
  let closed = false;

  /**
   * Post one message, without letting a released panel throw into a read. A
   * disposed panel refuses every message; there is nothing to retry.
   *
   * @param message the message to post
   */
  function post(
    message: MemoryPageAnswer | MemoryPageBindingMessage | MemoryLifecycleCapabilitiesMessage,
  ): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the message has nowhere to
      // go, and the failure is not one a read can act on.
    }
  }

  /**
   * The scope one confirmed pair is drawn under.
   *
   * The agent is the pair's own. The home and the connection generation are the
   * values the shared page's definition uses for a mount that has read nothing
   * yet: a memory panel is saved by page id alone, so its restore identity
   * carries neither, and this module will not invent a home or a generation it
   * was not told. A reconnect therefore does not clear this page -- the reader's
   * refresh is the re-read -- which is a stated limitation of the page's current
   * restore identity rather than a fact this module could change.
   *
   * @param binding the pair the host confirmed
   * @returns the page's scope
   */
  function scopeOf(binding: TrustedBinding): MemoryScope {
    return { homeId: "", agentId: binding.agentId, generation: 0 };
  }

  /**
   * Build the action for one request, over the binding the host vouches for now.
   *
   * Built per request rather than once: the action keeps no state, and a sender
   * composed from the pair read for this request cannot carry another pair.
   *
   * @param binding the pair the host confirmed
   * @returns the action's seven verbs
   */
  function actionsFor(binding: TrustedBinding): MemoryActions {
    return createMemoryActions({ send: createSender(deps.invoke, binding) });
  }

  /**
   * Post one failure the host itself decided, under the scope it was read for.
   *
   * @param requestId the id the read named
   * @param scope the scope the read was attempted under
   * @param message the non-empty sentence the page draws
   */
  function answerLocally(requestId: string, scope: MemoryScope, message: string): void {
    deps.log("MEMORY_PAGE_ANSWERED_LOCALLY", {});

    post({
      kind: "memory.page.failed",
      requestId,
      scope,
      failure: { kind: "unsupported", message },
    });
  }

  /**
   * Answer one read that produced no reading.
   *
   * @param requestId the id the read named
   * @param scope the scope the read ran under
   * @param failure the action's failure arm
   */
  function answerFailure(requestId: string, scope: MemoryScope, failure: MemoryFailure): void {
    post({ kind: "memory.page.failed", requestId, scope, failure: pageFailureOf(failure) });
  }

  /**
   * Run one folder listing for the panel's scope.
   *
   * @param requestId the id the read named
   * @param binding the pair the host confirmed
   * @param scope the scope the read runs under
   */
  async function runList(
    requestId: string,
    binding: TrustedBinding,
    scope: MemoryScope,
  ): Promise<void> {
    // Ask for the resolved references: the graph is derived from this answer,
    // and without the flag the answer states no file's links at all.
    const settled = await actionsFor(binding).list({
      agentId: binding.agentId,
      includeReferences: true,
    });

    if (!settled.ok) {
      answerFailure(requestId, scope, settled.failure);

      return;
    }

    post({
      kind: "memory.page.list",
      requestId,
      scope,
      reading: listReadingOf(settled.value),
    });
  }

  /**
   * Run one file read for the panel's scope.
   *
   * @param requestId the id the read named
   * @param path the file the reader selected
   * @param binding the pair the host confirmed
   * @param scope the scope the read runs under
   */
  async function runFile(
    requestId: string,
    path: string,
    binding: TrustedBinding,
    scope: MemoryScope,
  ): Promise<void> {
    const settled = await actionsFor(binding).readFile({ agentId: binding.agentId, path });

    if (!settled.ok) {
      answerFailure(requestId, scope, settled.failure);

      return;
    }

    post({
      kind: "memory.page.file",
      requestId,
      scope,
      path,
      file: fileContentOf(settled.value),
    });
  }

  /**
   * Run one history read for the panel's scope.
   *
   * The engine's default window is what the read asks for: this page draws the
   * newest commits and states that the history was cut when it was.
   *
   * @param requestId the id the read named
   * @param path the file whose history is wanted
   * @param binding the pair the host confirmed
   * @param scope the scope the read runs under
   */
  async function runHistory(
    requestId: string,
    path: string,
    binding: TrustedBinding,
    scope: MemoryScope,
  ): Promise<void> {
    const settled = await actionsFor(binding).history({
      agentId: binding.agentId,
      filePath: path,
    });

    if (!settled.ok) {
      answerFailure(requestId, scope, settled.failure);

      return;
    }

    const reading: MemoryHistoryReading = settled.value;

    post({
      kind: "memory.page.history",
      requestId,
      scope,
      path,
      commits: reading.commits.map(commitOf),
      truncated: reading.truncated,
    });
  }

  /**
   * Answer one read the request reader accepted.
   *
   * The binding is read once, before anything is sent: a panel whose
   * conversation the host no longer vouches for is told so, and no read leaves.
   *
   * @param request the read
   */
  function start(request: Extract<RequestRead, { readonly kind: "read" }>): void {
    const binding = deps.binding();

    if (binding === null) {
      publishBinding();
      deps.log("MEMORY_PAGE_UNBOUND", { action: request.action });

      return;
    }

    const scope = scopeOf(binding);

    let running: Promise<void>;

    if (request.action === "list") {
      running = runList(request.requestId, binding, scope);
    } else if (request.action === "file") {
      running = runFile(request.requestId, request.path, binding, scope);
    } else {
      running = runHistory(request.requestId, request.path, binding, scope);
    }

    void running.catch(() => {
      // The action answers every failure instead of throwing, so a rejection is
      // this module's own bug. The page still hears back, with a sentence it can
      // draw, rather than waiting on a read nobody will answer.
      deps.log("MEMORY_PAGE_READ_FAILED", { action: request.action });
      answerLocally(request.requestId, scope, READ_FAILED_TEXT);
    });
  }

  /**
   * State the scope the host has now, or that it has none.
   *
   * Called when the direction is built and again on every announcement the
   * document makes: a reloaded document never saw the first statement, and the
   * conversation the host confirmed can settle after the panel was created.
   */
  function publishBinding(): void {
    if (closed) return;

    // What this build can do, said beside the scope it can do it to: a document
    // that reloaded never heard the earlier statement, and a reset control is
    // drawn only when the host announced one. The backup root is not named here
    // — the reset plan states it when the reader opens the confirmation, and a
    // capability statement before that would be a path nobody asked for.
    post({
      kind: MEMORY_LIFECYCLE_CAPABILITIES_KIND,
      reset: deps.backup !== undefined,
    });

    const binding = deps.binding();

    if (binding === null) {
      post({ kind: "memory.page.binding", scope: null, reason: NO_BINDING_TEXT });

      return;
    }

    post({ kind: "memory.page.binding", scope: scopeOf(binding) });
  }

  // The settlement of the pair this panel follows, when this build can observe
  // one. Released with the direction so a page that closed cannot be woken.
  const unlisten = deps.onBindingChange?.(() => {
    publishBinding();
  });

  return {
    receive(raw: unknown): void {
      if (closed) return;

      // The store-lifecycle direction owns its own message kind. It is asked
      // first so a lifecycle message is never read as a file request; a message
      // it does not own is answered `false` and falls through unchanged.
      if (
        answerMemoryLifecycleRequest(raw, {
          post: (message) => {
            post(message as MemoryPageAnswer | MemoryPageBindingMessage);
          },
          binding: deps.binding,
          sendFor: (binding) => createSender(deps.invoke, binding),
          ...(deps.backup === undefined ? {} : { backup: deps.backup }),
          log: deps.log,
        })
      ) {
        return;
      }

      const request = readRequest(raw);

      if (request === null) return;

      if (request.kind === "refused") {
        const binding = deps.binding();

        if (binding === null) {
          publishBinding();

          return;
        }

        answerLocally(request.requestId, scopeOf(binding), UNREADABLE_REQUEST_TEXT);

        return;
      }

      start(request);
    },
    publishBinding,
    dispose(): void {
      if (closed) return;

      closed = true;
      unlisten?.();
    },
  };
}
