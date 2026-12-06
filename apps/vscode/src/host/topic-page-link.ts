/**
 * The topic page's host half, as this shell builds it.
 *
 * ## What this module owns
 *
 * The shared topic page body draws one reading and one write state; it owns no
 * transport and asks its host through the controls it is mounted with. This
 * module is the host those controls reach: it reads one `topic.page.*` message
 * from the document, runs the shared topic data plane over the command route,
 * and posts one answer under the request's own id.
 *
 * It owns the page's message family, the composition of the data plane's five
 * ports, the mapping from the engine client's readings to the view shapes the
 * page draws, and the two facts this page needs before anything is sent: the
 * conversation the host confirmed for this panel, and the shape being asked for.
 *
 * ## Why the binding is read here, never from the frame
 *
 * A document posts a shape and a title, and nothing else. Both the agent and the
 * conversation come from the pair the host confirmed for this panel -- the same
 * pair the command path trusts -- because a page that could name its own scope
 * would be a second place that decides whose topics are on screen. A panel with
 * no confirmed pair answers a failure without sending anything: a topic read
 * sent without a scope would be refused by the engine and would cost a round
 * trip to learn a fact the host already had.
 *
 * ## Why the shared data plane, and not a hand-built request
 *
 * `createTopicService` is the one place that knows what a topic list is: the
 * three shapes, the mark validation, the agent-wide fan-out and the degradation
 * reasons that fan-out carries. Building a request here would make this panel
 * and the desktop shell disagree about the same reading. The service is composed
 * over five ports; two are wired (the registered list capability through the
 * command route and the
 * mark command), and three are deliberate refusals because this build mounts no
 * preview and no title lookup -- a refusal is a sentence the page can draw,
 * while an invented reader would be a second scope rule.
 *
 * ## Why the agent-wide reading keeps its degradation
 *
 * The engine exposes no agent-wide topic list, so the `all` shape is a fan-out:
 * one conversation read at a time, marked as not one atomic snapshot, with the
 * conversations it could not read kept beside the rows. This module supplies
 * the conversation enumerator and forwards the reading untouched; it never
 * drops a degradation reason and never turns a failed fan-out into an empty
 * list. The enumerator is the listing helper the conversation feed already
 * uses, so hidden conversations stay outside the fan-out for the same reason
 * they are outside the sidebar.
 *
 * ## Why an answer is posted even when the request failed
 *
 * A page that asked and heard nothing cannot tell "still working" from "there is
 * no engine". Every branch posts: a refusal, a failed run, a malformed frame and
 * a missing binding each reach the document as an answer, and the failure arm
 * carries the host's sentence. A frame with no readable request id has nobody to
 * answer, so it is logged only.
 *
 * ## Why the confirmed pair is also announced
 *
 * The page reads as soon as its document appears, and a panel can be opened
 * before the engine has named a conversation. In that case the first read is
 * answered with the host's missing-binding sentence, and the page would sit on
 * that sentence until the reader pressed retry. The link therefore subscribes to
 * the conversation feed it was handed and announces every settlement that names
 * a pair, so the page can read again the moment there is something to read.
 *
 * ## Why a released page hears nothing
 *
 * The panel's own lifetime owns the inbound subscription, and the same disposal
 * releases this link. An answer that was in flight when the document went away
 * is dropped rather than posted into a window that no longer has a listener.
 */

import {
  TOPIC_ALL_MAX_CONVERSATIONS,
  TOPIC_MARK_CAPABILITY,
  createTopicService,
  createTopicTitleIndexReader,
  createTopicTranscriptReader,
  listConversationPage,
  type CommandCall,
  type CommandReply,
  type CommandRequest,
  type CommandResult,
  type EngineClientError,
  type TopicAllReading,
  type TopicBlockRow,
  type TopicConversationsRead,
  type TopicFailure,
  type TopicListReading,
  type TopicMarkerRow,
  type TopicMarkBody,
  type TopicMarkSent,
  type TopicPorts,
  type TopicShowReading,
} from "@haruyuki/core";
import type {
  TopicAllReadingView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicDegradationView,
  TopicFailureView,
  TopicListMode,
  TopicListReadingView,
  TopicMarkerView,
  TopicShowView,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import { writeTopicExport, type TopicPageSaveFile } from "./topic-page-export.js";
import type { TopicPagePreviewMessage } from "./topic-page-preview.js";

export type { TopicPageSaveFile, TopicPageSaveRequest } from "./topic-page-export.js";
export type {
  TopicPageExportCancelledMessage,
  TopicPageExportFailedMessage,
  TopicPageExportRequestMessage,
  TopicPageExportedMessage,
  TopicPagePreviewMessage,
  TopicPageShowFailedMessage,
  TopicPageShowRequestMessage,
  TopicPageShowResultMessage,
} from "./topic-page-preview.js";

/* ------------------------------------------------------------------------- */
/* The page's message family                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Webview to host: read one shape of the topic list.
 *
 * The document names the shape and itself; the conversation is the host's fact.
 */
export interface TopicPageListRequestMessage {
  readonly kind: "topic.page.list";
  /** This document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** Which of the three shapes to read. */
  readonly mode: TopicListMode;
}

/** Webview to host: write one marker whose title the page's form validated. */
export interface TopicPageMarkRequestMessage {
  readonly kind: "topic.page.mark";
  /** This document's id for the write, so its outcome can be matched. */
  readonly requestId: string;
  /** The topic title; the shared action collapses and bounds it again. */
  readonly title: string;
}

/** Host to webview: one finished list read, already in the page's view shapes. */
export interface TopicPageResultMessage {
  readonly kind: "topic.page.result";
  readonly requestId: string;
  readonly reading: TopicListReadingView;
}

/** Host to webview: one list read produced no reading, and the host's sentence. */
export interface TopicPageFailedMessage {
  readonly kind: "topic.page.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Host to webview: the engine wrote one marker. */
export interface TopicPageMarkedMessage {
  readonly kind: "topic.page.marked";
  readonly requestId: string;
  /** The engine's id for the marker it wrote. */
  readonly markerId: string;
  /** Null for the first marker of the conversation; reported, never enforced. */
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

/** Host to webview: the marker write produced no receipt, and the host's sentence. */
export interface TopicPageMarkFailedMessage {
  readonly kind: "topic.page.mark.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Every answer this host posts for the topic page. */
export type TopicPageAnswerMessage =
  | TopicPageResultMessage
  | TopicPageFailedMessage
  | TopicPageBindingMessage
  | TopicPageMarkedMessage
  | TopicPageMarkFailedMessage
  | TopicPagePreviewMessage;

/* ------------------------------------------------------------------------- */
/* What the page link supplies                                               */
/* ------------------------------------------------------------------------- */

/** What one topic page link is built from. */
export interface TopicPageLinkDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /**
   * Observe the conversation feed's settlements, when this page has one.
   *
   * The page reads as soon as its document appears, which can be before the
   * engine has named a conversation. The feed tells this link when that answer
   * settles so the page can be told to read again; absent means no push and the
   * page relies on its own retry.
   */
  readonly onBindingChange?: (listener: () => void) => () => void;
  /**
   * The host's file write, when this shell can export.
   *
   * Absent means no export control: the preview still answers, and an export
   * request is refused with a sentence rather than writing nothing silently.
   */
  readonly saveFile?: TopicPageSaveFile;
  /** Diagnostic sink: codes and ids, never a title or a reading. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one topic page needs, with the panel's lifetime. */
export interface TopicPageLink {
  /** Take one raw message from the document. */
  receive(raw: unknown): void;
  /** Stop listening and stop answering. Idempotent. */
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A list read that arrived before the panel had a confirmed conversation. */
const NO_BINDING_LIST = "The topic list has no confirmed conversation to read.";

/** A mark write that arrived before the panel had a confirmed conversation. */
const NO_BINDING_MARK = "The topic marker has no confirmed conversation to write to.";

/** A preview request that arrived before the panel had a confirmed conversation. */
const NO_BINDING_SHOW = "The topic preview has no confirmed conversation to read.";

/** An export request that arrived before the panel had a confirmed conversation. */
const NO_BINDING_EXPORT = "The topic export has no confirmed conversation to read.";

/** An export in a build that has no file write. */
const NO_SAVE_FILE = "this build has no file writer for a topic export";

/** A topic frame whose request id is readable but whose rest is not. */
const UNREADABLE_REQUEST = "The topic request could not be read.";

/** An answer where the channel reported acceptance but owed a reply. */
const NO_ANSWER: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the topic command reported acceptance where an answer was owed",
};

/** A topic request body that is not a record, which the shared action never builds. */
const UNREADABLE_BODY: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the topic request body is not a record",
};

/**
 * The most listing pages one agent-wide read walks.
 *
 * The topic fan-out itself is bounded by {@link TOPIC_ALL_MAX_CONVERSATIONS},
 * so this is a loop guard rather than a second scope rule: a listing that keeps
 * answering a cursor page after page stops here and reports the truncation.
 */
const MAX_ENUMERATION_PAGES = 10;

/* ------------------------------------------------------------------------- */
/* Reading a frame                                                           */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns whether it is one of the three list shapes */
function readMode(value: unknown): TopicListMode | null {
  return value === "blocks" || value === "context" || value === "all" ? value : null;
}

/* ------------------------------------------------------------------------- */
/* The engine ports                                                          */
/* ------------------------------------------------------------------------- */

/**
 * Classify one command failure for the shared ports.
 *
 * The engine client's codes pass through unchanged; the command layer's own
 * codes name the same facts in a different vocabulary, so each is mapped to the
 * client code that means the same thing. The command layer's sentence is kept
 * as `detail`, and the engine's own words travel beside it untouched.
 *
 * @param reply the failed command reply
 * @returns the classified failure the data plane sees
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
        reply.detail ?? "the command layer does not know the topic",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the topic request");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the data plane's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the topic request");
  }
}

/**
 * Build the data plane's send port over the host's command invoker.
 *
 * The request the shared action builds carries a capability name and a body;
 * the command layer forwards both verbatim. `raw` is normally the untouched
 * response frame, but the panel's command route hands back only the decoded
 * payload, so this port puts that same value there and never decodes it a
 * second time.
 *
 * @param invoke the command route to the child
 * @returns the port the topic list reads through
 */
function createSendPort(invoke: (call: CommandCall) => Promise<CommandReply>): TopicPorts["send"] {
  return async (request: CommandRequest): Promise<CommandResult> => {
    const body = readRecord(request.body);

    if (body === null) return { ok: false, error: UNREADABLE_BODY };

    const reply = await invoke({ capability: request.capability, body });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : { ok: false, error: NO_ANSWER };
  };
}

/**
 * Build the data plane's mark port over the host's command invoker.
 *
 * The capability name comes from the command layer's own export, so this module
 * names no capability string. The body keeps the wire's spelling because the
 * command layer forwards it verbatim.
 *
 * @param invoke the command route to the child
 * @returns the port the topic write sends through
 */
export function createMarkPort(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (body: TopicMarkBody) => Promise<TopicMarkSent> {
  return async (body) => {
    const reply = await invoke({ capability: TOPIC_MARK_CAPABILITY, body: { ...body } });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    return reply.completion === "answered"
      ? { ok: true, data: reply.data }
      : { ok: false, error: NO_ANSWER };
  };
}

/**
 * Build the agent-wide fan-out's conversation enumerator.
 *
 * The listing helper is the one the conversation feed uses: the same question,
 * the same hidden-conversation rule and the same paging cursor, so a
 * conversation that is absent from the sidebar is absent from this fan-out too.
 * The enumerator stops at the data plane's own bound and reports that it did, so
 * the reading carries its truncation instead of claiming a complete sweep.
 *
 * @param invoke the command route to the child
 * @returns the port the agent-wide reading enumerates with
 */
export function createConversationEnumerator(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): TopicPorts["listConversations"] {
  return async (agentId: string): Promise<TopicConversationsRead> => {
    const ids: string[] = [];
    const cursors = new Set<string>();
    let after: string | null = null;
    let complete = true;

    for (let page = 0; page < MAX_ENUMERATION_PAGES; page += 1) {
      const listed = await listConversationPage(invoke, { agentId }, after);

      if (!listed.ok) {
        // The shared listing helper reports one sentence and no client code, so
        // the sentence becomes the failure's detail; the data plane keeps it as
        // the message a surface draws.
        return { ok: false, error: { code: "REJECTED", detail: listed.reason } };
      }

      for (const row of listed.rows) {
        if (!ids.includes(row.conversationId)) ids.push(row.conversationId);
      }

      if (listed.next === null) return { ok: true, ids, complete };

      // A cursor the engine repeats would page forever; stopping with `complete:
      // false` is the honest report that this enumeration did not finish.
      if (cursors.has(listed.next)) return { ok: true, ids, complete: false };

      cursors.add(listed.next);
      after = listed.next;

      if (ids.length >= TOPIC_ALL_MAX_CONVERSATIONS) return { ok: true, ids, complete: false };
    }

    return { ok: true, ids, complete };
  };
}

/* ------------------------------------------------------------------------- */
/* The view shapes the page draws                                            */
/* ------------------------------------------------------------------------- */

/**
 * Read one rebuilt preview as the page's view shape.
 *
 * Every member is the data plane's own fact: the marker number is the write-order
 * number a list row prints, the two texts are the assemblies it produced, and the
 * byte counts are measured over them. This layer recomputes nothing.
 *
 * @param reading the data plane's reading
 * @returns the view the shared panel draws
 */
function showViewOf(reading: TopicShowReading): TopicShowView {
  return {
    target: {
      number: reading.target.markerNumber,
      title: reading.target.title,
      author: reading.target.createdBy,
      createdAt: reading.target.createdAt,
      evicted: reading.target.evicted,
    },
    text: reading.text,
    completeText: reading.completeText,
    bytes: reading.bytes,
    budgetBytes: reading.budgetBytes,
    completeBytes: reading.completeBytes,
    truncated: reading.truncated,
    messageCount: reading.messageCount,
    shownMessageCount: reading.shownMessageCount,
    omittedMessageCount: reading.omittedMessageCount,
  };
}

/**
 * Read one marker row as the page's view row.
 *
 * @param marker the decoded marker
 * @returns the view row
 */
function markerViewOf(marker: TopicMarkerRow): TopicMarkerView {
  return {
    number: marker.number,
    title: marker.title,
    author: marker.createdBy,
    createdAt: marker.createdAt,
    anchorMessageId: marker.anchorMessageId,
  };
}

/**
 * Read one block row as the page's view row.
 *
 * A block's `#n` would come from the marker the same answer named, but the data
 * plane's blocks reading carries blocks only: the markers are not part of that
 * reading. The number therefore stays `null`, which the page draws as "the host
 * could not resolve one" rather than as "this block has no marker", and the
 * marker view is where a write-order number is read from.
 *
 * @param block the decoded block
 * @returns the view row
 */
function blockViewOf(block: TopicBlockRow): TopicBlockView {
  return {
    index: block.index,
    title: block.title,
    markerNumber: null,
    anchorMessageId: block.anchorMessageId,
    messageCount: block.messageCount,
    tokens: block.tokens,
    absorbedTitles: block.absorbedTitles,
    sparse: block.sparse,
  };
}

/**
 * Read the agent-wide reading's caveats as the page's view shape.
 *
 * @param reading the decoded agent-wide reading
 * @returns the degradation the page draws beside the rows
 */
function degradationViewOf(reading: TopicAllReading): TopicDegradationView {
  return {
    reasons: reading.degradation.reasons,
    unreadableConversations: reading.degradation.unreadableConversations.map((row) => ({
      conversationId: row.conversationId,
      message: row.message,
    })),
    capped: reading.degradation.capped,
  };
}

/**
 * Map one decoded reading onto the view shape the page draws.
 *
 * @param reading the data plane's reading
 * @returns the view reading
 */
function readingViewOf(reading: TopicListReading): TopicListReadingView {
  switch (reading.mode) {
    case "blocks": {
      const view: TopicBlocksReadingView = {
        mode: "blocks",
        conversationId: reading.conversationId,
        contextMessageCount: reading.contextMessageCount,
        blocks: reading.blocks.map(blockViewOf),
      };

      return view;
    }
    case "context": {
      const view: TopicContextReadingView = {
        mode: "context",
        conversationId: reading.conversationId,
        contextMessageCount: reading.contextMessageCount,
        markers: reading.markers.map(markerViewOf),
      };

      return view;
    }
    case "all": {
      const view: TopicAllReadingView = {
        mode: "all",
        agentId: reading.agentId,
        markers: reading.markers.map((marker) => ({
          ...markerViewOf(marker),
          conversationId: marker.conversationId,
        })),
        degradation: degradationViewOf(reading),
      };

      return view;
    }
  }
}

/**
 * Map one classified failure onto the page's failure arm.
 *
 * Only an engine-written refusal gets the refusal heading; every other failure
 * -- a timeout, a lost channel, an unreadable answer -- is the page's generic
 * failure, told apart by the sentence the host sends.
 *
 * @param failure the data plane's failure
 * @returns the failure the page draws
 */
function failureViewOf(failure: TopicFailure): TopicFailureView {
  return {
    kind: failure.code === "refused" ? "refused" : "failed",
    message: failure.message,
  };
}

/* ------------------------------------------------------------------------- */
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Build the host half of one topic page.
 *
 * @param deps the panel channel, the trusted binding, the command route and the
 *   diagnostic sink
 * @returns the directions the page link drives and releases
 */
export function createTopicPageLink(deps: TopicPageLinkDeps): TopicPageLink {
  /** `true` after disposal, so a late answer posts nowhere. */
  let closed = false;

  const send = createSendPort(deps.invoke);
  const service = createTopicService({
    send,
    mark: createMarkPort(deps.invoke),
    listConversations: createConversationEnumerator(deps.invoke),
    // The preview's readers are the shared ones: the transcript's `before` cursor
    // and the index's own cursor are read by one rule in both shells.
    readTranscriptPage: createTopicTranscriptReader(send),
    readTitleIndex: createTopicTitleIndexReader(send),
  });

  /**
   * Post one answer, without letting a released panel throw into the flow. A
   * disposed panel refuses every message; there is nothing to retry.
   *
   * @param message the answer to post
   */
  function post(message: TopicPageAnswerMessage): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and the failure is not one the read flow can act on.
    }
  }

  /**
   * Answer a frame whose id was readable but whose rest was not.
   *
   * @param requestId the id the frame named
   */
  function answerUnreadable(requestId: string): void {
    post({
      kind: "topic.page.failed",
      requestId,
      failure: { kind: "failed", message: UNREADABLE_REQUEST },
    });
  }

  // The page reads as soon as its document appears, and that can be before the
  // engine has named a conversation. Every settlement is announced, so a page
  // whose first read was answered "no confirmed conversation" reads again once
  // there is one instead of waiting for the reader to press the retry button.
  const unsubscribe =
    deps.onBindingChange === undefined
      ? null
      : deps.onBindingChange((): void => {
          const binding = deps.binding();

          if (binding === null) return;

          post({
            kind: "topic.page.binding",
            agentId: binding.agentId,
            conversationId: binding.conversationId,
          });
        });

  /**
   * Read one shape and answer the document.
   *
   * @param requestId the id the document minted
   * @param mode the shape it asked for
   */
  async function readList(requestId: string, mode: TopicListMode): Promise<void> {
    const binding = deps.binding();

    if (binding === null) {
      post({
        kind: "topic.page.failed",
        requestId,
        failure: { kind: "failed", message: NO_BINDING_LIST },
      });

      return;
    }

    // The agent-wide shape addresses one agent and no conversation; the other
    // two address the conversation this panel is showing. The host's pair is the
    // only scope either of them can carry.
    const settled = await service.list(
      mode === "all"
        ? { agentId: binding.agentId, mode }
        : { agentId: binding.agentId, conversationId: binding.conversationId, mode },
    );

    if (!settled.ok) {
      deps.log("TOPIC_PAGE_LIST_FAILED", { code: settled.failure.code });

      post({
        kind: "topic.page.failed",
        requestId,
        failure: failureViewOf(settled.failure),
      });

      return;
    }

    post({ kind: "topic.page.result", requestId, reading: readingViewOf(settled.value) });
  }

  /**
   * Write one marker and answer the document.
   *
   * @param requestId the id the document minted
   * @param title the title the page's form validated
   */
  async function writeMark(requestId: string, title: string): Promise<void> {
    const binding = deps.binding();

    if (binding === null) {
      post({
        kind: "topic.page.mark.failed",
        requestId,
        failure: { kind: "failed", message: NO_BINDING_MARK },
      });

      return;
    }

    const settled = await service.mark({
      agentId: binding.agentId,
      conversationId: binding.conversationId,
      title,
    });

    if (!settled.ok) {
      deps.log("TOPIC_PAGE_MARK_FAILED", { code: settled.failure.code });

      post({
        kind: "topic.page.mark.failed",
        requestId,
        failure: failureViewOf(settled.failure),
      });

      return;
    }

    post({
      kind: "topic.page.marked",
      requestId,
      markerId: settled.value.markerId,
      turnsSincePrevious: settled.value.turnsSincePrevious,
    });
  }

  /**
   * Rebuild one marker's text and answer the document.
   *
   * The pair is the host's confirmed one; the selector is the page's. A host with
   * no file write still answers the preview and says it cannot export, so the page
   * draws no export control here.
   *
   * @param requestId the id the document minted
   * @param selector the marker or title the page addressed
   * @param full ask for the wider text tier instead of the ordinary one
   */
  async function showPreview(requestId: string, selector: string, full: boolean): Promise<void> {
    const binding = deps.binding();

    if (binding === null) {
      post({
        kind: "topic.page.show.failed",
        requestId,
        failure: { kind: "failed", message: NO_BINDING_SHOW },
      });

      return;
    }

    const settled = await service.show({
      agentId: binding.agentId,
      conversationId: binding.conversationId,
      selector,
      ...(full ? { full: true } : {}),
    });

    if (!settled.ok) {
      deps.log("TOPIC_PAGE_SHOW_FAILED", { code: settled.failure.code });

      post({ kind: "topic.page.show.failed", requestId, failure: failureViewOf(settled.failure) });

      return;
    }

    post({
      kind: "topic.page.show.result",
      requestId,
      reading: showViewOf(settled.value),
      canExport: deps.saveFile !== undefined,
    });
  }

  /**
   * Write the rebuild behind one preview to a file the reader chooses.
   *
   * The order is the point: the span is rebuilt for the verified pair, then the
   * target is chosen, then the confirmation names the absolute path, the
   * overwrite and the byte count. Nothing is written before the reader allows it,
   * and a size that does not match the text is a failure rather than a receipt.
   *
   * @param requestId the id the document minted
   * @param selector the marker or title the preview was drawn from
   */
  async function exportPreview(requestId: string, selector: string): Promise<void> {
    const binding = deps.binding();

    if (binding === null) {
      post({
        kind: "topic.page.export.failed",
        requestId,
        failure: { kind: "failed", message: NO_BINDING_EXPORT },
      });

      return;
    }

    const saveFile = deps.saveFile;

    if (saveFile === undefined) {
      post({
        kind: "topic.page.export.failed",
        requestId,
        failure: { kind: "failed", message: NO_SAVE_FILE },
      });

      return;
    }

    const settled = await service.show({
      agentId: binding.agentId,
      conversationId: binding.conversationId,
      selector,
    });

    if (!settled.ok) {
      deps.log("TOPIC_PAGE_EXPORT_SHOW_FAILED", { code: settled.failure.code });

      post({
        kind: "topic.page.export.failed",
        requestId,
        failure: failureViewOf(settled.failure),
      });

      return;
    }

    const reading = settled.value;
    const outcome = await writeTopicExport(saveFile, {
      completeText: reading.completeText,
      title: reading.target.title,
      markerNumber: reading.target.markerNumber,
    });

    if (outcome.kind === "cancelled") {
      post({ kind: "topic.page.export.cancelled", requestId });

      return;
    }

    if (outcome.kind === "failed") {
      post({
        kind: "topic.page.export.failed",
        requestId,
        failure: { kind: "failed", message: outcome.message },
      });

      return;
    }

    post({
      kind: "topic.page.exported",
      requestId,
      path: outcome.path,
      bytes: outcome.bytes,
      overwritten: outcome.overwritten,
    });
  }

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const frame = readRecord(raw);

      if (frame === null) return;

      const kind = frame["kind"];
      const requestId = readText(frame["requestId"]);

      if (requestId === null) {
        // Nobody to answer: inventing an id would answer an ask no document made.
        deps.log("TOPIC_PAGE_UNANSWERABLE", { kind: typeof kind === "string" ? kind : null });

        return;
      }

      if (kind === "topic.page.list") {
        const mode = readMode(frame["mode"]);

        if (mode === null) {
          answerUnreadable(requestId);

          return;
        }

        void readList(requestId, mode);

        return;
      }

      if (kind === "topic.page.mark") {
        const title = frame["title"];

        if (typeof title !== "string") {
          post({
            kind: "topic.page.mark.failed",
            requestId,
            failure: { kind: "failed", message: UNREADABLE_REQUEST },
          });

          return;
        }

        void writeMark(requestId, title);

        return;
      }

      if (kind === "topic.page.show") {
        const selector = frame["selector"];

        if (typeof selector !== "string" || selector.trim() === "") {
          post({
            kind: "topic.page.show.failed",
            requestId,
            failure: { kind: "failed", message: UNREADABLE_REQUEST },
          });

          return;
        }

        void showPreview(requestId, selector, frame["full"] === true);

        return;
      }

      if (kind === "topic.page.export") {
        const selector = frame["selector"];

        if (typeof selector !== "string" || selector.trim() === "") {
          post({
            kind: "topic.page.export.failed",
            requestId,
            failure: { kind: "failed", message: UNREADABLE_REQUEST },
          });

          return;
        }

        void exportPreview(requestId, selector);
      }
    },
    dispose(): void {
      closed = true;
      unsubscribe?.();
    },
  };
}
