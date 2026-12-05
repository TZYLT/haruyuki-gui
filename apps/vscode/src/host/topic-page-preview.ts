/**
 * The preview and export messages the topic page's host and document exchange.
 *
 * The two directions are separate from the list and write families because they
 * answer a different question: one rebuilt marker and the file its complete text
 * can be written to. Keeping the shapes in their own module keeps the link's
 * handler file about behaviour rather than about declarations, and gives the
 * panel and the host one place to compare their two halves.
 */

import type { TopicShowView } from "@haruyuki/ui";

import type { TopicFailureView } from "@haruyuki/ui";

/** Webview to host: rebuild the text one marker covers. */
export interface TopicPageShowRequestMessage {
  readonly kind: "topic.page.show";
  /** This document's id for the preview, so its answer can be matched. */
  readonly requestId: string;
  /** `#n`, `n`, or a title substring; the shared action resolves it. */
  readonly selector: string;
}

/** Webview to host: write that rebuild to a file the reader chooses. */
export interface TopicPageExportRequestMessage {
  readonly kind: "topic.page.export";
  /** This document's id for the export, so its outcome can be matched. */
  readonly requestId: string;
  /** The same selector the preview was drawn from. */
  readonly selector: string;
}

/** Host to webview: one rebuilt preview, in the page's view shape. */
export interface TopicPageShowResultMessage {
  readonly kind: "topic.page.show.result";
  readonly requestId: string;
  readonly reading: TopicShowView;
  /** True when this host can write the complete text to a file. */
  readonly canExport?: boolean;
}

/** Host to webview: the preview produced no reading, and the host's sentence. */
export interface TopicPageShowFailedMessage {
  readonly kind: "topic.page.show.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Host to webview: the export wrote a file; the bytes are the file's own size. */
export interface TopicPageExportedMessage {
  readonly kind: "topic.page.exported";
  readonly requestId: string;
  readonly path: string;
  readonly bytes: number;
  readonly overwritten: boolean;
}

/** Host to webview: the reader dismissed the export; nothing was written. */
export interface TopicPageExportCancelledMessage {
  readonly kind: "topic.page.export.cancelled";
  readonly requestId: string;
}

/** Host to webview: the export wrote nothing, and the host's sentence. */
export interface TopicPageExportFailedMessage {
  readonly kind: "topic.page.export.failed";
  readonly requestId: string;
  readonly failure: TopicFailureView;
}

/** Every preview or export frame this host posts. */
export type TopicPagePreviewMessage =
  | TopicPageShowResultMessage
  | TopicPageShowFailedMessage
  | TopicPageExportedMessage
  | TopicPageExportCancelledMessage
  | TopicPageExportFailedMessage;
