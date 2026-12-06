/**
 * The memory page's webview half: host readings in, read requests out.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/memory` draws one
 * `MemoryPageInjection` and owns no transport: it asks for a folder listing, one
 * file and that file's history through the verbs it is handed, and draws the
 * states it is given. This module is the half inside a panel document. It holds
 * the host's own statement of which memory it may read, posts one request per
 * read, applies an answer only to the state it belongs to, and builds the
 * injection the body draws.
 *
 * ## Why the scope is stated by the host, never guessed here
 *
 * The document cannot see which conversation the extension host confirmed for
 * this panel, so it does not try: the first message the host posts is the scope
 * every later answer is read under, or the statement that it has none. Until
 * that statement arrives the page draws its own missing-binding surface and
 * posts nothing, because a read sent without a scope is a read of memory nobody
 * named. A panel that has a scope reads exactly once, immediately, so the reader
 * sees the folder rather than a blank page.
 *
 * ## Why an answer carries the scope it was read under
 *
 * A panel's conversation can be replaced while a read is in flight. The scope
 * travels with every answer, and an answer for a scope this document has left is
 * dropped rather than painted under the current one: the reader would otherwise
 * see one Agent's files under another Agent's name for as long as the new read
 * takes. This is the same rule the shared page applies to a reading stamped with
 * another scope, mirrored here so the wrong answer never becomes a reading at
 * all.
 *
 * ## Why an answer names its request
 *
 * A page can have a second read of the same kind in flight before the host owes
 * it the first answer -- a reload pressed twice, or a file reopened. An answer
 * for any other id is not news about what is on screen, so it is dropped. The
 * check is on this side as well as the host's: the two sides can disagree about
 * which read is current for a moment, and an answer applied to the wrong request
 * would move the page backwards.
 *
 * ## Why a failure is drawn, not paraphrased
 *
 * The host classifies a failed read and writes its sentence; the body has one
 * heading per class and prints the sentence below it. This module composes
 * neither. A refusal the engine wrote, a permission denial, a lost channel and a
 * read of nothing are different facts, and the only place allowed to tell them
 * apart is the side that may read the engine's answer.
 *
 * ## What it refuses to own
 *
 * It does not write. The page is mounted without write verbs, which the body
 * draws as its read-only statement, and this document has no message that could
 * save or delete anything. It also does not read an engine payload: a list row,
 * a file body and a commit arrive as the shapes the body draws, and this module
 * checks their members and forwards them unchanged.
 *
 * ## Where the body comes from
 *
 * The body, its injection and the three state projections come from the
 * `@haruyuki/ui` page entry, the same place the definitions and the rest of the
 * shell's vocabulary come from. A deep path into the renderer package's source
 * would break the moment that directory moves and would couple this panel to a
 * file layout rather than to a contract.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import {
  MemoryPage,
  memoryFileStateOf,
  memoryHistoryStateOf,
  memoryListStateOf,
  memoryScopeKeyOf,
  useT,
  type MemoryCommit,
  type MemoryFailure,
  type MemoryFailureKind,
  type MemoryFileContent,
  type MemoryFileEntry,
  type MemoryFileState,
  type MemoryHistoryState,
  type MemoryLink,
  type MemoryListReading,
  type MemoryListState,
  type MemoryPageInjection,
  type MemoryReadActions,
  type MemoryScope,
  type MemoryTranslator,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import { readMemoryGraphReading } from "./memory-graph-reading.js";
import { useMemoryLifecycleChannel } from "./memory-lifecycle-channel.js";

/* ------------------------------------------------------------------------- */
/* The messages this document speaks                                         */
/* ------------------------------------------------------------------------- */

/** The three reads this page may ask for. Nothing here writes. */
export type MemoryPageRead = "list" | "file" | "history";

/**
 * Webview to host: one read, named so its answer can be matched.
 *
 * The document names no agent, home or conversation: the host holds those, and
 * a scope in the payload would be a second claim about whose memory is read.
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

/** Host to webview: the scope every later answer is read under, or none. */
export interface MemoryPageBindingMessage {
  readonly kind: "memory.page.binding";
  readonly scope: MemoryScope | null;
  /** Why no scope is confirmed; absent when a scope is stated. */
  readonly reason?: string;
}

/** Host to webview: one finished folder listing. */
export interface MemoryPageListMessage {
  readonly kind: "memory.page.list";
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly reading: MemoryListReading;
}

/** Host to webview: one finished file read. */
export interface MemoryPageFileMessage {
  readonly kind: "memory.page.file";
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly path: string;
  readonly file: MemoryFileContent;
}

/** Host to webview: one finished history read. */
export interface MemoryPageHistoryMessage {
  readonly kind: "memory.page.history";
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly path: string;
  readonly commits: readonly MemoryCommit[];
  readonly truncated: boolean;
}

/** Host to webview: no reading, and the host's classified failure saying why. */
export interface MemoryPageFailedMessage {
  readonly kind: "memory.page.failed";
  readonly requestId: string;
  readonly scope: MemoryScope;
  readonly failure: MemoryFailure;
}

/** Every answer this document accepts, as one closed union. */
export type MemoryPageAnswerMessage =
  | MemoryPageListMessage
  | MemoryPageFileMessage
  | MemoryPageHistoryMessage
  | MemoryPageFailedMessage;

/** Every message this document accepts, binding statement included. */
export type MemoryPageInboundMessage = MemoryPageBindingMessage | MemoryPageAnswerMessage;

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface MemoryPagePort {
  /** Hand one read request to the extension host. */
  post(message: MemoryPageRequestMessage): void;
  /**
   * Listen for the host's statements and answers.
   *
   * The listener receives whatever reached the window, still unvalidated: the
   * narrowing belongs to this module, next to the state it changes.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

/**
 * The panel's own channel.
 *
 * A document without a host handle posts nothing and hears nothing, which is the
 * honest state for a plain browser: there is no host behind it to answer. The
 * bridge owns the handle, so this module never calls `acquireVsCodeApi` itself.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewMemoryPagePort(): MemoryPagePort {
  return {
    post(message: MemoryPageRequestMessage): void {
      webviewApi()?.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const onMessage = (event: MessageEvent): void => {
        listener(event.data);
      };

      globalThis.addEventListener?.("message", onMessage);

      return () => {
        globalThis.removeEventListener?.("message", onMessage);
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Reading the host's frames                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Read one value as a non-empty string.
 *
 * @param value anything a frame carried
 * @returns the string, or `null` when the frame did not carry one
 */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one value as a count.
 *
 * A count is a non-negative integer. A missing count is not read as zero: "no
 * results were hidden" and "the host did not say" are different facts.
 *
 * @param value anything a frame carried
 * @returns the count, or `null` when the frame did not carry a usable one
 */
function readCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;

  return value;
}

/**
 * Read one value as a flag the host stated, or `null` when it stated none.
 *
 * @param value anything a frame carried
 * @returns the flag, or `null` when the frame did not carry one
 */
function readFlag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Read one value as the scope a read belongs to.
 *
 * @param value anything a frame carried
 * @returns the scope, or `null` when the frame did not carry a usable one
 */
function readScope(value: unknown): MemoryScope | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const homeId = record["homeId"];
  const agentId = record["agentId"];
  const generation = record["generation"];

  if (typeof homeId !== "string" || typeof agentId !== "string") return null;
  if (typeof generation !== "number" || !Number.isInteger(generation)) return null;

  return { homeId, agentId, generation };
}

/**
 * Read one value as a list row.
 *
 * A description the host left out is `null` rather than an empty sentence, and
 * a byte count the host did not state is not read as zero bytes.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any structural member is unreadable
 */
function readEntry(value: unknown): MemoryFileEntry | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const path = readText(record["path"]);
  const isSystem = readFlag(record["isSystem"]);
  const sizeBytes = readCount(record["sizeBytes"]);
  const description = record["description"];
  const kind = record["kind"];

  if (path === null || isSystem === null || sizeBytes === null) return null;
  if (description !== null && typeof description !== "string") return null;
  if (kind !== null && kind !== "markdown" && kind !== "image") return null;

  return { path, isSystem, description, sizeBytes, kind };
}

/**
 * Read one value as the folder listing the body draws.
 *
 * @param value anything a frame carried
 * @returns the reading, or `null` when the frame did not carry a usable one
 */
function readListReading(value: unknown): MemoryListReading | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const rows = record["entries"];
  const done = readFlag(record["done"]);
  const total = record["total"];
  const memfsEnabled = readFlag(record["memfsEnabled"]);
  const memfsInitialized = readFlag(record["memfsInitialized"]);

  if (!Array.isArray(rows) || done === null) return null;
  if (total !== null && readCount(total) === null) return null;

  const entries: MemoryFileEntry[] = [];

  for (const row of rows) {
    const entry = readEntry(row);

    if (entry === null) return null;

    entries.push(entry);
  }

  return {
    entries,
    done,
    total: total === null ? null : readCount(total),
    memfsEnabled,
    memfsInitialized,
    // The graph the host shaped from the same answer; absent means the frame
    // stated no file's links, which the body draws as unreadable.
    graph: readMemoryGraphReading(record["graph"]),
  };
}

/**
 * Read one value as the file body the reader draws.
 *
 * @param value anything a frame carried
 * @returns the content, or `null` when the frame did not carry a usable one
 */
function readFileContent(value: unknown): MemoryFileContent | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const path = readText(record["path"]);
  const content = record["content"];
  const encoding = record["encoding"];
  const truncated = readFlag(record["truncated"]);
  const sizeBytes = record["sizeBytes"];
  const returnedChars = record["returnedChars"];

  if (path === null || typeof content !== "string" || truncated === null) return null;
  if (encoding !== "utf8" && encoding !== "base64") return null;
  if (sizeBytes !== null && readCount(sizeBytes) === null) return null;
  if (returnedChars !== null && readCount(returnedChars) === null) return null;

  return {
    path,
    content,
    encoding,
    truncated,
    sizeBytes: sizeBytes === null ? null : readCount(sizeBytes),
    returnedChars: returnedChars === null ? null : readCount(returnedChars),
  };
}

/**
 * Read one value as a commit row.
 *
 * @param value anything a frame carried
 * @returns the commit, or `null` when any member is unreadable
 */
function readCommit(value: unknown): MemoryCommit | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const sha = readText(record["sha"]);
  const message = record["message"];
  const timestamp = readText(record["timestamp"]);
  const authorName = record["authorName"];

  if (sha === null || typeof message !== "string" || timestamp === null) return null;
  if (authorName !== null && typeof authorName !== "string") return null;

  return { sha, message, timestamp, authorName };
}

/** The failure classes the page branches on. */
const FAILURE_KINDS: readonly MemoryFailureKind[] = [
  "permission-denied",
  "not-found",
  "unsupported",
  "transport",
  "scope-mismatch",
  "engine",
];

/**
 * Read one value as a classified failure.
 *
 * @param value anything a frame carried
 * @returns the failure, or `null` when the frame did not carry a usable one
 */
function readFailure(value: unknown): MemoryFailure | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const kind = record["kind"];
  const message = record["message"];

  if (typeof kind !== "string" || typeof message !== "string") return null;
  if (!FAILURE_KINDS.includes(kind as MemoryFailureKind)) return null;

  return { kind: kind as MemoryFailureKind, message };
}

/**
 * Narrow one window message to a statement or an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the message, or `null` when this message is not one of the family
 */
export function readMemoryPageMessage(raw: unknown): MemoryPageInboundMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;
  const kind = record["kind"];

  if (kind === "memory.page.binding") {
    const scope = record["scope"];
    const reason = record["reason"];

    if (reason !== undefined && typeof reason !== "string") return null;

    if (scope === null) {
      return reason === undefined ? { kind, scope: null } : { kind, scope: null, reason };
    }

    const read = readScope(scope);

    return read === null ? null : { kind, scope: read };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  const scope = readScope(record["scope"]);

  if (kind === "memory.page.list") {
    const reading = readListReading(record["reading"]);

    return reading === null || scope === null ? null : { kind, requestId, scope, reading };
  }

  if (kind === "memory.page.file") {
    const path = readText(record["path"]);
    const file = readFileContent(record["file"]);

    return path === null || scope === null || file === null
      ? null
      : { kind, requestId, scope, path, file };
  }

  if (kind === "memory.page.history") {
    const path = readText(record["path"]);
    const commits = record["commits"];
    const truncated = readFlag(record["truncated"]);

    if (path === null || scope === null || truncated === null) return null;
    if (!Array.isArray(commits)) return null;

    const rows: MemoryCommit[] = [];

    for (const row of commits) {
      const commit = readCommit(row);

      if (commit === null) return null;

      rows.push(commit);
    }

    return { kind, requestId, scope, path, commits: rows, truncated };
  }

  if (kind === "memory.page.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null || scope === null ? null : { kind, requestId, scope, failure };
  }

  return null;
}

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

/**
 * The scope a page with no confirmed binding draws for.
 *
 * Empty rather than invented: the page is mounted before the host has said
 * which memory it may read, and the disconnected link below is what the body
 * draws. The readings carry the same stamp so no value is presented as one read
 * for a scope they were not.
 */
const NO_SCOPE: MemoryScope = Object.freeze({ homeId: "", agentId: "", generation: 0 });

/**
 * The read an answer kind belongs to, or `null` for the failure kind, which
 * belongs to whichever request names its id.
 *
 * @param kind the answer's kind
 * @returns the read, or `null` when the kind is the failure arm
 */
function actionOfAnswer(kind: MemoryPageAnswerMessage["kind"]): MemoryPageRead | null {
  switch (kind) {
    case "memory.page.list":
      return "list";
    case "memory.page.file":
      return "file";
    case "memory.page.history":
      return "history";
    default:
      return null;
  }
}

/** The state of one read this document is waiting on. */
interface PendingRead {
  /** The id the request was posted under. */
  readonly id: string;
  /** The scope key the read belongs to, so an answer for another scope is dropped. */
  readonly scopeKey: string;
  /** The file the read is about, for the two path reads. */
  readonly path: string | null;
}

/** What the page holds between one answer and the next. */
interface MemoryPageView {
  /** The scope the host confirmed, or `null` while it has confirmed none. */
  readonly scope: MemoryScope | null;
  /** Why no scope is confirmed, when the host said why. */
  readonly reason: string | null;
  /** The readings, stamped with the scope they were read for. */
  readonly readings: {
    readonly scope: MemoryScope;
    readonly list: MemoryListState;
    readonly file: MemoryFileState;
    readonly history: MemoryHistoryState;
  };
  /** The path the reader selected, or `null` when they selected none. */
  readonly selected: string | null;
}

/** The state a document starts in: no binding has been stated yet. */
const INITIAL_VIEW: MemoryPageView = Object.freeze({
  scope: null,
  reason: null,
  readings: {
    scope: NO_SCOPE,
    list: { kind: "idle" } as MemoryListState,
    file: { kind: "idle" } as MemoryFileState,
    history: { kind: "idle" } as MemoryHistoryState,
  },
  selected: null,
});

/** The container's props. */
export interface MemoryPageContainerProps {
  /** Injected translator; the body types no sentence of its own. */
  readonly t: MemoryTranslator;
  /**
   * The channel to use, when a document or a test supplies its own.
   *
   * Omitted means the panel's own channel, which is what every real mount uses.
   */
  readonly port?: MemoryPagePort;
}

/**
 * The memory page inside a panel document.
 *
 * @param props injected translator and an optional channel
 * @returns the shared body drawing this document's state
 */
export function MemoryPageContainer({ t, port }: MemoryPageContainerProps): ReactElement {
  const channel = useMemo<MemoryPagePort>(() => port ?? createWebviewMemoryPagePort(), [port]);

  const [view, setView] = useState<MemoryPageView>(INITIAL_VIEW);

  // The store-lifecycle verbs ride the same panel channel under their own message
  // kind. A scope this panel has not been told yet has no store to act on, so the
  // channel is handed `null` and the page draws no lifecycle section.
  const lifecyclePort = useMemo(
    () => ({
      post: (message: unknown): void => {
        channel.post(message as MemoryPageRequestMessage);
      },
      subscribe: (listener: (message: unknown) => void): (() => void) =>
        channel.subscribe(listener),
    }),
    [channel],
  );
  const lifecycle = useMemoryLifecycleChannel({
    port: lifecyclePort,
    scope: view.scope,
  });

  /** The view the async paths read, so a callback sees the committed state. */
  const viewRef = useRef(view);

  viewRef.current = view;

  /** The reads in flight, by the action they answer. */
  const pending = useRef<{
    list: PendingRead | null;
    file: PendingRead | null;
    history: PendingRead | null;
  }>({ list: null, file: null, history: null });

  /** The sequence the next request id is taken from; page-local is enough. */
  const sequence = useRef(0);

  /**
   * Post one read under the scope it belongs to.
   *
   * @param scope the scope the read runs under
   * @param action which read is wanted
   * @param path the selected file, for the two path reads
   */
  const send = useCallback(
    (scope: MemoryScope, action: MemoryPageRead, path?: string): void => {
      sequence.current += 1;

      const requestId = `${action}-${String(sequence.current)}`;

      pending.current[action] = {
        id: requestId,
        scopeKey: memoryScopeKeyOf(scope),
        path: path ?? null,
      };

      channel.post({
        kind: "memory.page.request",
        requestId,
        action,
        ...(path === undefined ? {} : { path }),
      });
    },
    [channel],
  );

  /**
   * Apply the scope the host stated, or its statement that there is none.
   *
   * A repeated statement of the scope already drawn is not a new fact: it is the
   * host answering a reloaded document's announcement, and re-reading on it
   * would throw away what is on screen. A stated scope the page has not drawn is
   * read immediately, so the reader sees the folder rather than a blank page.
   *
   * @param message the binding statement
   */
  const applyBinding = useCallback(
    (message: MemoryPageBindingMessage): void => {
      const current = viewRef.current.scope;

      if (message.scope === null) {
        const reason = message.reason ?? null;

        if (current === null) {
          // Already drawn. The host repeats the statement whenever the document
          // announces itself, and a repeat is not a new fact: the surface on
          // screen stays, and only a changed sentence is posted to it.
          if (viewRef.current.reason === reason) return;

          setView((previous) => ({ ...previous, reason }));

          return;
        }

        pending.current = { list: null, file: null, history: null };

        setView({
          scope: null,
          reason,
          readings: {
            scope: NO_SCOPE,
            list: { kind: "idle" },
            file: { kind: "idle" },
            history: { kind: "idle" },
          },
          selected: null,
        });

        return;
      }

      const scope = message.scope;

      if (current !== null && memoryScopeKeyOf(current) === memoryScopeKeyOf(scope)) return;

      // Only a scope the page has not drawn drops the reads in flight: keeping
      // them across a repeated statement would let an old scope's answer land on
      // the new one, and dropping them on a repeat would lose a read the reader
      // is still waiting for.
      pending.current = { list: null, file: null, history: null };

      setView({
        scope,
        reason: null,
        readings: {
          scope,
          list: { kind: "loading" },
          file: { kind: "idle" },
          history: { kind: "idle" },
        },
        selected: null,
      });

      send(scope, "list");
    },
    [send],
  );

  /**
   * Apply one answer, if it is the answer to a read this document is waiting on.
   *
   * A late answer for a read the page has replaced is dropped rather than
   * painted: the state on screen belongs to the request that is still current,
   * and this message is about one that is not.
   *
   * @param message the answer
   */
  const applyAnswer = useCallback((message: MemoryPageAnswerMessage): void => {
    let action: MemoryPageRead | null = null;
    let expected: PendingRead | null = null;

    for (const candidate of ["list", "file", "history"] as const) {
      const request = pending.current[candidate];

      if (request !== null && request.id === message.requestId) {
        action = candidate;
        expected = request;

        break;
      }
    }

    if (action === null || expected === null) return;

    const settled: MemoryPageRead = action;
    const answered: PendingRead = expected;

    if (answered.scopeKey !== memoryScopeKeyOf(message.scope)) return;

    // An answer for one kind cannot be applied to another read's state, even
    // when its id matches: the host labels its frames, and a frame whose label
    // disagrees with the request it names is not news about that request.
    if (message.kind !== "memory.page.failed" && actionOfAnswer(message.kind) !== settled) return;
    if (message.kind === "memory.page.failed" && answered.path === null && settled !== "list") {
      return;
    }

    pending.current[settled] = null;

    const key = answered.scopeKey;
    const current = viewRef.current.scope;

    if (current === null || memoryScopeKeyOf(current) !== key) return;

    const path = answered.path ?? "";

    setView((previous) => {
      if (message.kind === "memory.page.list") {
        return {
          ...previous,
          readings: {
            ...previous.readings,
            scope: message.scope,
            list: memoryListStateOf({ ok: true, reading: message.reading }),
          },
        };
      }

      if (message.kind === "memory.page.file") {
        if (message.path !== previous.selected) return previous;

        return {
          ...previous,
          readings: {
            ...previous.readings,
            scope: message.scope,
            file: memoryFileStateOf(message.path, { ok: true, file: message.file }),
          },
        };
      }

      if (message.kind === "memory.page.history") {
        if (message.path !== previous.selected) return previous;

        return {
          ...previous,
          readings: {
            ...previous.readings,
            scope: message.scope,
            history: memoryHistoryStateOf(message.path, {
              ok: true,
              commits: message.commits,
              truncated: message.truncated,
            }),
          },
        };
      }

      const failure = { ok: false as const, failure: message.failure };

      if (settled === "list") {
        return {
          ...previous,
          readings: { ...previous.readings, list: memoryListStateOf(failure) },
        };
      }

      return {
        ...previous,
        readings:
          settled === "file"
            ? { ...previous.readings, file: memoryFileStateOf(path, failure) }
            : { ...previous.readings, history: memoryHistoryStateOf(path, failure) },
      };
    });
  }, []);

  useEffect(
    () =>
      channel.subscribe((raw: unknown): void => {
        const message = readMemoryPageMessage(raw);

        if (message === null) return;

        if (message.kind === "memory.page.binding") {
          applyBinding(message);

          return;
        }

        applyAnswer(message);
      }),
    [applyAnswer, applyBinding, channel],
  );

  /**
   * Re-read the folder listing for the scope on screen.
   *
   * A read with no scope is not sent: the page draws its missing-binding surface
   * and the control that would ask is disabled there.
   */
  const reloadList = useCallback((): void => {
    const scope = viewRef.current.scope;

    if (scope === null) return;

    setView((previous) => ({
      ...previous,
      readings: { ...previous.readings, list: { kind: "loading" } },
    }));

    send(scope, "list");
  }, [send]);

  /**
   * Select one file and read it with its history.
   *
   * Two reads under two ids rather than one combined answer: the reader section
   * and the history section fail and reload independently, and a page that could
   * only hear about both at once would have to invent one when the other failed.
   *
   * @param path the folder-relative path
   */
  const openFile = useCallback(
    (path: string): void => {
      const scope = viewRef.current.scope;

      if (scope === null) return;

      setView((previous) => ({
        ...previous,
        selected: path,
        readings: {
          ...previous.readings,
          file: { kind: "loading", path },
          history: { kind: "loading", path },
        },
      }));

      send(scope, "file", path);
      send(scope, "history", path);
    },
    [send],
  );

  /**
   * Re-read the selected file.
   */
  const reloadFile = useCallback((): void => {
    const scope = viewRef.current.scope;
    const path = viewRef.current.selected;

    if (scope === null || path === null) return;

    setView((previous) => ({
      ...previous,
      readings: { ...previous.readings, file: { kind: "loading", path } },
    }));

    send(scope, "file", path);
  }, [send]);

  /**
   * Re-read the selected file's history.
   */
  const reloadHistory = useCallback((): void => {
    const scope = viewRef.current.scope;
    const path = viewRef.current.selected;

    if (scope === null || path === null) return;

    setView((previous) => ({
      ...previous,
      readings: { ...previous.readings, history: { kind: "loading", path } },
    }));

    send(scope, "history", path);
  }, [send]);

  const actions = useMemo<MemoryReadActions>(
    () => ({ openFile, reloadList, reloadFile, reloadHistory }),
    [openFile, reloadFile, reloadHistory, reloadList],
  );

  const scope = view.scope ?? NO_SCOPE;
  const link: MemoryLink =
    view.scope === null ? { status: "disconnected", reason: view.reason } : { status: "connected" };

  const injection: MemoryPageInjection = {
    scope,
    link,
    readings: view.readings,
    t,
    actions,
    // The store-lifecycle verbs exist only once the host stated a scope; the
    // page draws its section only then. This build's panel mounts every verb
    // except a reset, which needs a host-owned backup directory it is not
    // handed — so no reset control is drawn rather than a disabled one.
    ...(lifecycle.actions === undefined ? {} : { lifecycle: lifecycle.actions }),
    lifecycleFacts: lifecycle.facts,
  };

  return <MemoryPage injection={injection} />;
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * Registration is the host's call; this wrapper is the one line it calls, the
 * same shape the search page uses. The shared definition still supplies the id,
 * title, icon and instance rule, so a page added to the declaration list cannot
 * point at a body that is not this one.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withMemoryPageContainer(shared: PageDefinition): PageDefinition {
  function MemoryPageHost(_props: PageProps): ReactElement {
    const t = useT();

    return <MemoryPageContainer t={t} />;
  }

  return { ...shared, component: MemoryPageHost };
}
