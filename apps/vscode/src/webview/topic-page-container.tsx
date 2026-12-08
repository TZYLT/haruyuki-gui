/**
 * The topic page's webview half: host readings in, topics out.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/topic` draws one list reading, one
 * write state and the shape being shown; it owns no transport. This module is
 * that owner inside a panel document: it holds the mode, posts one list request
 * per shape and one mark request per validated title, and turns the host's
 * answers into the state the body draws.
 *
 * ## What it refuses to own
 *
 * It does not read an engine payload and does not name a capability. A reading
 * arrives already in the shared view shapes; this module checks the shape and
 * forwards it untouched. Rebuilding one here would be a second decoder with a
 * second idea of what a marker or a block is, and the two shells would then
 * disagree about one row.
 *
 * ## Why an answer carries the request's id
 *
 * Every request names itself, and an answer for any other id is dropped. A page
 * can change shape while the previous read is still out; that late answer is not
 * news about the shape on screen. Dropping it is what keeps the previous shape's
 * rows from being painted under the new shape's label.
 *
 * ## Why the missing-binding surface is drawn, not inferred
 *
 * The document cannot know whether the host has a confirmed conversation: that
 * fact lives in the extension host. So the document always asks, and a host with
 * no binding answers a failure with its own sentence. The page draws that
 * sentence in its failure arm; it never shows "no topics" for a question that
 * was never answered, and it never sends anything the host could have answered
 * locally. A panel opened while the engine is still starting therefore shows the
 * reason once and then reads again when the host announces the conversation it
 * confirmed, instead of waiting for the reader to notice the retry button.
 *
 * ## Why a refusal and a failure are told apart
 *
 * The engine's own refusal and the host's account of a timeout, a closed channel
 * or an unreadable answer are different facts. The body has one heading for each
 * and prints the sentence below it, so this module keeps the host's kind instead
 * of folding both into one error.
 *
 * ## Why the write form exists only when a host can answer it
 *
 * A plain browser has no extension host behind it, so a form posted there would
 * be a control that promises a write it cannot make. The mark controls are
 * therefore mounted only when this document has a host handle, and the form is
 * hidden entirely when none exists.
 *
 * ## Where the body comes from
 *
 * The body and its view types come from the `@haruyuki/ui` page entry, the same
 * place the page definitions and the rest of the shell's vocabulary come from. A
 * deep import into the renderer package's source would couple this panel to a
 * file layout rather than to a contract.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import {
  TopicPageBody,
  useTopicTranslator,
  type PageDefinition,
  type PageProps,
  type TopicAllMarkerView,
  type TopicAllReadingView,
  type TopicBlockView,
  type TopicBlocksReadingView,
  type TopicContextReadingView,
  type TopicDegradationReason,
  type TopicDegradationView,
  type TopicFailureView,
  type TopicListMode,
  type TopicListReadingView,
  type TopicListState,
  type TopicMarkControls,
  type TopicMarkRequestView,
  type TopicMarkerView,
  type TopicMarkState,
  type TopicShowControls,
  type TopicShowState,
  type TopicShowView,
  type TopicUnreadableConversationView,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import {
  readPreviewAnswer,
  type TopicPagePreviewAnswer,
  type TopicPageShowRequestMessage,
  type TopicPageExportRequestMessage,
} from "./topic-page-show.js";

export type {
  TopicPageExportCancelledMessage,
  TopicPageExportFailedMessage,
  TopicPageExportRequestMessage,
  TopicPageExportedMessage,
  TopicPagePreviewAnswer,
  TopicPageShowFailedMessage,
  TopicPageShowRequestMessage,
  TopicPageShowResultMessage,
} from "./topic-page-show.js";

/* ------------------------------------------------------------------------- */
/* The messages this document speaks                                         */
/* ------------------------------------------------------------------------- */

/** Webview to host: read one shape of the topic list. */
export interface TopicPageListRequestMessage {
  readonly kind: "topic.page.list";
  /** This document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** Which of the three shapes to read. */
  readonly mode: TopicListMode;
}

/** Webview to host: write one marker whose title the form checked. */
export interface TopicPageMarkRequestMessage {
  readonly kind: "topic.page.mark";
  /** This document's id for the write, so its outcome can be matched. */
  readonly requestId: string;
  /** The topic title exactly as the form accepted it. */
  readonly title: string;
}

/** Every message this document posts, as one closed union. */
export type TopicPageOutboundMessage =
  | TopicPageListRequestMessage
  | TopicPageMarkRequestMessage
  | TopicPageShowRequestMessage
  | TopicPageExportRequestMessage;

/** Host to webview: a finished list read, already in the shared view shapes. */
export interface TopicPageResultMessage {
  readonly kind: "topic.page.result";
  readonly requestId: string;
  readonly reading: TopicListReadingView;
}

/** Host to webview: no reading, and the host's own sentence saying why. */
export interface TopicPageFailedMessage {
  readonly kind: "topic.page.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Host to webview: the engine wrote one marker. */
export interface TopicPageMarkedMessage {
  readonly kind: "topic.page.marked";
  readonly requestId: string;
  readonly markerId: string;
  readonly turnsSincePrevious: number | null;
}

/** Host to webview: this panel now has a confirmed conversation to read. */
export interface TopicPageBindingMessage {
  readonly kind: "topic.page.binding";
  /** The agent the host confirmed for this panel. */
  readonly agentId: string;
  /** The conversation the host confirmed for this panel. */
  readonly conversationId: string;
}

/** Host to webview: the write produced no receipt, and the host's sentence. */
export interface TopicPageMarkFailedMessage {
  readonly kind: "topic.page.mark.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Every answer this document accepts, as one closed union. */
export type TopicPageAnswerMessage =
  | TopicPageResultMessage
  | TopicPageFailedMessage
  | TopicPageBindingMessage
  | TopicPageMarkedMessage
  | TopicPageMarkFailedMessage
  | TopicPagePreviewAnswer;

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface TopicPagePort {
  /** Hand one read or write request to the extension host. */
  post(message: TopicPageOutboundMessage): void;
  /**
   * Listen for answers.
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
 * honest state for a plain browser: there is no engine behind it to answer. The
 * bridge owns the handle, so this module never calls `acquireVsCodeApi` itself.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewTopicPagePort(): TopicPagePort {
  return {
    post(message: TopicPageOutboundMessage): void {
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

/** The closed set of degradation reasons the page draws. */
const DEGRADATION_REASONS: readonly TopicDegradationReason[] = [
  "no-agent-wide-wire",
  "per-conversation-reads",
  "default-conversation-not-listed",
  "visibility-decided-by-host",
  "enumeration-truncated",
];

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one value as an integer at or above a floor.
 *
 * @param value anything a frame carried
 * @param floor the smallest acceptable value
 * @returns the integer, or `null` when it is not one
 */
function readInteger(value: unknown, floor: number): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < floor) return null;

  return value;
}

/** @param value any value @returns the integer or `null` when it is not one */
function readIntegerOrNull(value: unknown): number | null {
  return value === null ? null : readInteger(value, 0);
}

/** @param value any value @returns the nullable string, or `undefined` when unreadable */
function readTextOrNull(value: unknown): string | null | undefined {
  if (value === null) return null;

  return typeof value === "string" ? value : undefined;
}

/** @param value any value @returns the author word, or `null` when it is not one */
function readAuthor(value: unknown): TopicMarkerView["author"] | null {
  switch (value) {
    case "agent":
    case "user":
    case "summarizer":
    case "unknown":
      return value;
    default:
      return null;
  }
}

/**
 * Read one value as a marker row.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any field is unreadable
 */
function readMarker(value: unknown): TopicMarkerView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const number = readInteger(record["number"], 1);
  const title = record["title"];
  const author = readAuthor(record["author"]);
  const createdAt = readText(record["createdAt"]);
  const anchor = readTextOrNull(record["anchorMessageId"]);

  if (number === null || author === null || createdAt === null) return null;
  if (typeof title !== "string" || anchor === undefined) return null;

  return { number, title, author, createdAt, anchorMessageId: anchor };
}

/** @param value anything a frame carried @returns one agent-wide row, or `null` */
function readAllMarker(value: unknown): TopicAllMarkerView | null {
  const marker = readMarker(value);

  if (marker === null) return null;

  const record = readRecord(value);
  const conversationId = record === null ? null : readText(record["conversationId"]);

  return conversationId === null ? null : { ...marker, conversationId };
}

/**
 * Read one value as a block row.
 *
 * The two numbering series are checked as they are stated: a block's `index` is
 * at least 1, and a `markerNumber` is either at least 1 or absent, because
 * "could not be resolved" is `null` and never a guessed number.
 *
 * @param value anything a frame carried
 * @returns the row, or `null` when any field is unreadable
 */
function readBlock(value: unknown): TopicBlockView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const index = readInteger(record["index"], 1);
  const title = record["title"];
  const markerNumber = readIntegerOrNull(record["markerNumber"]);
  const anchor = readTextOrNull(record["anchorMessageId"]);
  const messageCount = readInteger(record["messageCount"], 0);
  const tokens = readInteger(record["tokens"], 0);
  const absorbed = record["absorbedTitles"];
  const sparse = record["sparse"];

  if (index === null || messageCount === null || tokens === null) return null;
  if (title !== null && typeof title !== "string") return null;
  if (anchor === undefined || typeof sparse !== "boolean") return null;
  if (!Array.isArray(absorbed)) return null;

  const absorbedTitles = absorbed.filter((item): item is string => typeof item === "string");

  if (absorbedTitles.length !== absorbed.length) return null;

  return {
    index,
    title,
    markerNumber,
    anchorMessageId: anchor,
    messageCount,
    tokens,
    absorbedTitles,
    sparse,
  };
}

/**
 * Read one value as the degradation notice an agent-wide reading carries.
 *
 * @param value anything a frame carried
 * @returns the notice, or `null` when any part of it is unreadable
 */
function readDegradation(value: unknown): TopicDegradationView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const reasons = record["reasons"];
  const unreadable = record["unreadableConversations"];
  const capped = record["capped"];

  if (!Array.isArray(reasons) || !Array.isArray(unreadable) || typeof capped !== "boolean") {
    return null;
  }

  const parsed: TopicDegradationReason[] = [];

  for (const reason of reasons) {
    if (typeof reason !== "string") return null;

    const known = DEGRADATION_REASONS.find((candidate) => candidate === reason);

    if (known === undefined) return null;

    parsed.push(known);
  }

  const rows: TopicUnreadableConversationView[] = [];

  for (const row of unreadable) {
    const item = readRecord(row);
    const conversationId = item === null ? null : readText(item["conversationId"]);
    const message = item === null ? null : readText(item["message"]);

    if (conversationId === null || message === null) return null;

    rows.push({ conversationId, message });
  }

  return { reasons: parsed, unreadableConversations: rows, capped };
}

/**
 * Read one value as the ready list reading.
 *
 * @param value anything a frame carried
 * @returns the reading, or `null` when the frame did not carry a usable one
 */
function readReading(value: unknown): TopicListReadingView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const mode = record["mode"];

  if (mode === "blocks") {
    const conversationId = readText(record["conversationId"]);
    const contextMessageCount = readInteger(record["contextMessageCount"], 0);
    const rows = record["blocks"];

    if (conversationId === null || contextMessageCount === null || !Array.isArray(rows)) {
      return null;
    }

    const blocks: TopicBlockView[] = [];

    for (const row of rows) {
      const block = readBlock(row);

      if (block === null) return null;

      blocks.push(block);
    }

    const reading: TopicBlocksReadingView = {
      mode: "blocks",
      conversationId,
      contextMessageCount,
      blocks,
    };

    return reading;
  }

  if (mode === "context") {
    const conversationId = readText(record["conversationId"]);
    const contextMessageCount = readInteger(record["contextMessageCount"], 0);
    const rows = record["markers"];

    if (conversationId === null || contextMessageCount === null || !Array.isArray(rows)) {
      return null;
    }

    const markers: TopicMarkerView[] = [];

    for (const row of rows) {
      const marker = readMarker(row);

      if (marker === null) return null;

      markers.push(marker);
    }

    const reading: TopicContextReadingView = {
      mode: "context",
      conversationId,
      contextMessageCount,
      markers,
    };

    return reading;
  }

  if (mode === "all") {
    const agentId = readText(record["agentId"]);
    const rows = record["markers"];
    const degradation = readDegradation(record["degradation"]);

    if (agentId === null || !Array.isArray(rows) || degradation === null) return null;

    const markers: TopicAllMarkerView[] = [];

    for (const row of rows) {
      const marker = readAllMarker(row);

      if (marker === null) return null;

      markers.push(marker);
    }

    const reading: TopicAllReadingView = { mode: "all", agentId, markers, degradation };

    return reading;
  }

  return null;
}

/**
 * Read one value as a failure arm.
 *
 * @param value anything a frame carried
 * @returns the failure, or `null` when it is not one
 */
function readFailure(value: unknown): TopicFailureView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const kind = record["kind"];
  const message = readText(record["message"]);

  if (message === null) return null;

  return kind === "refused" || kind === "failed" ? { kind, message } : null;
}

/**
 * Narrow one window message to an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the answer, or `null` when this message is not one
 */
export function readTopicPageAnswer(raw: unknown): TopicPageAnswerMessage | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  // The binding announcement is not an answer to a request, so it carries no id.
  if (kind === "topic.page.binding") {
    const agentId = readText(record["agentId"]);
    const conversationId = readText(record["conversationId"]);

    return agentId === null || conversationId === null ? null : { kind, agentId, conversationId };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  if (kind === "topic.page.result") {
    const reading = readReading(record["reading"]);

    return reading === null ? null : { kind, requestId, reading };
  }

  if (kind === "topic.page.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null ? null : { kind, requestId, failure };
  }

  if (kind === "topic.page.marked") {
    const markerId = readText(record["markerId"]);
    const turns = readIntegerOrNull(record["turnsSincePrevious"]);

    return markerId === null ? null : { kind, requestId, markerId, turnsSincePrevious: turns };
  }

  if (kind === "topic.page.mark.failed") {
    const failure = readFailure(record["failure"]);

    return failure === null ? null : { kind, requestId, failure };
  }

  return readPreviewAnswer(kind, record, requestId);
}

/* ------------------------------------------------------------------------- */
/* The container                                                             */
/* ------------------------------------------------------------------------- */

/** The prefix every list request id this document mints begins with. */
const LIST_ID_PREFIX = "topic-list";

/** The prefix every mark request id this document mints begins with. */
const MARK_ID_PREFIX = "topic-mark";

/** The prefix every preview request id this document mints begins with. */
const SHOW_ID_PREFIX = "topic-show";

/** The prefix every export request id this document mints begins with. */
const EXPORT_ID_PREFIX = "topic-export";

/** The state before any answer exists. */
const IDLE: TopicListState = { kind: "idle" };

/** The write state before any answer exists. */
const IDLE_MARK: TopicMarkState = { kind: "idle" };

/** The preview state before any answer exists. */
const IDLE_SHOW: TopicShowState = { kind: "idle" };

/** The container's props. */
export interface TopicPageContainerProps {
  /** The channel to use, when a document or a test supplies its own. */
  readonly port?: TopicPagePort;
}

/**
 * The topic page inside a panel document.
 *
 * It opens by reading the default shape once the document has a host; a page
 * whose host has no confirmed conversation hears the host's failure sentence and
 * draws it, which is the missing-binding surface this page owns.
 *
 * @param props the optional channel a test supplies
 * @returns the shared body drawing this document's state
 */
export function TopicPageContainer({ port }: TopicPageContainerProps): ReactElement {
  const t = useTopicTranslator();
  const channel = useMemo<TopicPagePort>(() => port ?? createWebviewTopicPagePort(), [port]);

  /**
   * Whether this document has a host to answer it.
   *
   * A supplied channel is a host by definition. The panel's own channel is one
   * only once the editor installed its handle; in a plain browser it posts into
   * nothing, so asking would draw a wait nobody can end.
   */
  const connected = useMemo<boolean>(() => port !== undefined || webviewApi() !== null, [port]);

  const [mode, setMode] = useState<TopicListMode>("blocks");
  const [list, setList] = useState<TopicListState>(IDLE);
  const [mark, setMark] = useState<TopicMarkState>(IDLE_MARK);
  const [show, setShow] = useState<TopicShowState>(IDLE_SHOW);

  /**
   * Whether the last preview answer said this host can write a file.
   *
   * The host owns that fact: a build without a file write answers a preview with
   * `canExport: false`, and the panel then draws no export control.
   */
  const [canExport, setCanExport] = useState(false);

  /** The list request this document is waiting for, so a stale answer is dropped. */
  const asked = useRef<string | null>(null);

  /** The write this document is waiting for, so a stale receipt is dropped. */
  const markAsked = useRef<string | null>(null);

  /** The preview this document is waiting for, so a stale reading is dropped. */
  const showAsked = useRef<string | null>(null);

  /** The export this document is waiting for, so a stale outcome is dropped. */
  const exportAsked = useRef<string | null>(null);

  /** The selector the preview on screen was drawn from. */
  const shownSelector = useRef<string | null>(null);

  /** The sequence each family's request id is taken from; page-local is enough. */
  const listSequence = useRef(0);
  const markSequence = useRef(0);
  const showSequence = useRef(0);
  const exportSequence = useRef(0);

  /**
   * The latest render's shape and reading.
   *
   * The channel listener is installed once, so it compares an announcement
   * against what is on screen through this cell rather than a closed-over copy.
   */
  const liveRef = useRef<{ readonly mode: TopicListMode; readonly list: TopicListState }>({
    mode,
    list,
  });
  liveRef.current = { mode, list };

  /**
   * Post one list read and wait for its answer.
   *
   * @param next the shape to read
   */
  const send = useCallback(
    (next: TopicListMode): void => {
      listSequence.current += 1;

      const requestId = `${LIST_ID_PREFIX}-${String(listSequence.current)}`;

      asked.current = requestId;
      setList({ kind: "loading" });

      channel.post({ kind: "topic.page.list", requestId, mode: next });
    },
    [channel],
  );

  // The answer channel is installed before the first request is posted: a host
  // with no confirmed conversation answers in the same turn it is asked, and a
  // listener installed one effect later would lose that answer and leave the
  // page waiting forever.
  useEffect(
    () =>
      channel.subscribe((raw: unknown): void => {
        const answer = readTopicPageAnswer(raw);

        if (answer === null) return;

        if (answer.kind === "topic.page.binding") {
          const current = liveRef.current;

          // A read still in flight settles on its own, and an idle page is about
          // to post its first read. Only a settled answer that was asked before
          // this conversation existed -- or a reading of another pair -- is news.
          if (current.list.kind === "idle" || current.list.kind === "loading") return;

          if (current.list.kind === "ready") {
            const reading = current.list.reading;
            const samePair =
              reading.mode === "all"
                ? reading.agentId === answer.agentId
                : reading.conversationId === answer.conversationId;

            if (samePair) return;
          }

          send(current.mode);

          return;
        }

        if (answer.requestId === asked.current) {
          // The answer is being applied, so a second copy of it is not news either.
          asked.current = null;

          if (answer.kind === "topic.page.result") {
            setList({ kind: "ready", reading: answer.reading });

            return;
          }

          if (answer.kind === "topic.page.failed") {
            setList({ kind: "failure", failure: answer.failure });
          }

          return;
        }

        if (answer.requestId === showAsked.current) {
          showAsked.current = null;

          if (answer.kind === "topic.page.show.result") {
            setShow({ kind: "ready", reading: answer.reading });
            setCanExport(answer.canExport === true);

            return;
          }

          if (answer.kind === "topic.page.show.failed") {
            setShow({ kind: "failure", failure: answer.failure });
          }

          return;
        }

        if (answer.requestId === exportAsked.current) {
          exportAsked.current = null;

          if (answer.kind === "topic.page.export.failed") {
            setShow({ kind: "failure", failure: answer.failure });
          }

          // `exported` and `cancelled` both leave the preview on screen: the file
          // is the host's own dialog, and a dismissal wrote nothing.
          return;
        }

        if (answer.requestId !== markAsked.current) return;

        markAsked.current = null;

        if (answer.kind === "topic.page.marked") {
          setMark({
            kind: "written",
            markerId: answer.markerId,
            turnsSincePrevious: answer.turnsSincePrevious,
          });

          return;
        }

        if (answer.kind === "topic.page.mark.failed") {
          setMark({
            kind: answer.failure.kind === "refused" ? "refused" : "failed",
            message: answer.failure.message,
          });
        }
      }),
    [channel, send],
  );

  // One read when the document appears and one per shape change. A document with
  // no host asks nothing, because no answer could reach it.
  useEffect(() => {
    if (!connected) return;

    send(mode);
  }, [connected, mode, send]);

  /**
   * Switch the shape on screen.
   *
   * The wait is entered from the click rather than from the effect that posts
   * the request, so the previous shape's rows are never drawn under the new
   * shape's label for a frame.
   *
   * @param next the shape the reader chose
   */
  const selectMode = useCallback((next: TopicListMode): void => {
    setMode(next);

    setList((current) => (current.kind === "idle" ? current : { kind: "loading" }));
  }, []);

  /** Read the shape on screen again, from a clean wait. */
  const onRetryList = useCallback((): void => {
    send(mode);
  }, [mode, send]);

  /**
   * Send one marker the form already checked.
   *
   * @param request the title the shared form accepted
   */
  const submitMark = useCallback(
    (request: TopicMarkRequestView): void => {
      markSequence.current += 1;

      const requestId = `${MARK_ID_PREFIX}-${String(markSequence.current)}`;

      markAsked.current = requestId;
      setMark({ kind: "saving" });

      channel.post({ kind: "topic.page.mark", requestId, title: request.title });
    },
    [channel],
  );

  /**
   * Post one preview read and wait for it.
   *
   * @param selector the marker or title the reader addressed
   */
  const openShow = useCallback(
    (selector: string): void => {
      showSequence.current += 1;

      const requestId = `${SHOW_ID_PREFIX}-${String(showSequence.current)}`;

      showAsked.current = requestId;
      shownSelector.current = selector;
      setCanExport(false);
      setShow({ kind: "loading" });

      channel.post({ kind: "topic.page.show", requestId, selector });
    },
    [channel],
  );

  /** Dismiss the preview; a late answer for it is no longer news. */
  const closeShow = useCallback((): void => {
    showSequence.current += 1;
    showAsked.current = null;
    shownSelector.current = null;
    setCanExport(false);
    setShow(IDLE_SHOW);
  }, []);

  /**
   * Write the preview on screen to a file the host chooses.
   *
   * The selector travels again: the host rebuilds the span for the confirmed pair
   * and writes that assembly, so no text from this document becomes a file.
   */
  const exportShow = useCallback((): void => {
    const selector = shownSelector.current;

    if (selector === null) return;

    exportSequence.current += 1;

    const requestId = `${EXPORT_ID_PREFIX}-${String(exportSequence.current)}`;

    exportAsked.current = requestId;

    channel.post({ kind: "topic.page.export", requestId, selector });
  }, [channel]);

  const showControls: TopicShowControls | undefined = connected
    ? {
        state: show,
        open: (request) => {
          openShow(request.selector);
        },
        close: closeShow,
        ...(canExport ? { exportText: (): void => exportShow() } : {}),
      }
    : undefined;

  const markControls: TopicMarkControls | undefined = connected
    ? { state: mark, submit: submitMark }
    : undefined;

  const retry: (() => void) | undefined = connected ? onRetryList : undefined;

  return (
    <TopicPageBody
      mode={mode}
      onSelectMode={selectMode}
      list={list}
      t={t}
      {...(retry === undefined ? {} : { onRetryList: retry })}
      {...(markControls === undefined ? {} : { mark: markControls })}
      {...(showControls === undefined ? {} : { show: showControls })}
    />
  );
}

/**
 * Wrap the shared page definition so the panel draws this document's container.
 *
 * Registration is the host's call; this wrapper is the one line it calls, the
 * same shape the search page uses. The shared definition still supplies the id,
 * title, icon and instance rule, so a page added to the declaration list cannot
 * point at a body that is not this one.
 *
 * The translator is left to the shared body's English defaults: the ui entry
 * publishes no topic translator factory yet, and a shell that resolved only the
 * keys the catalogue knows would half-translate one page. When that factory
 * exists, this wrapper is the place to pass it.
 *
 * @param shared the shared page definition to wrap
 * @returns the definition whose component is the panel's container
 */
export function withTopicPageContainer(shared: PageDefinition): PageDefinition {
  function TopicPageHost(_props: PageProps): ReactElement {
    return <TopicPageContainer />;
  }

  return { ...shared, component: TopicPageHost };
}
