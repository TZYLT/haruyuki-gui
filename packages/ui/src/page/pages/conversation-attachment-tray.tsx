/**
 * The attachment tray: what a send would carry, drawn where the reader can read it.
 *
 * Why a tray rather than a row of chips
 *   A chip states a name and hides everything that matters. A screenshot can be
 *   the wrong screenshot and a log can contain a token; a control that only says
 *   "notes.txt" asks the reader to trust a name. The tray therefore draws the
 *   whole content of a text file on request and the whole image as a thumbnail,
 *   and the send path refuses a text file the reader has not confirmed.
 *
 * Why it is controlled and owns no store
 *   The list belongs to the conversation (see `drafts/conversation-attachments`),
 *   not to this component: two panels showing one conversation must draw the same
 *   list. The tray takes the records and the callbacks, so its only state is which
 *   text previews are expanded -- a fact about this panel's view, not about the
 *   message.
 *
 * Why the labels are props and the component imports no catalogue
 *   This package's catalogue is reachable, but a tray that translated its own
 *   strings would decide wording for a feature whose sentences are still being
 *   written (limits, file kinds, four kinds of send failure). The page hands in
 *   the words it already owns, and a test can pass plain strings without a locale
 *   provider.
 *
 * Why the preview and the payload are the same string
 *   The text preview draws `attachment.text` and the materialiser sends the same
 *   field between the same boundary line. There is no trimming, no normalisation
 *   and no encoding step in between, which is what lets the reader's approval mean
 *   something.
 *
 * Why the confirmation is a checkbox and not a dialog
 *   A dialog interrupts; a checkbox is a statement the reader can take back before
 *   sending, and it stays on screen next to the file it is about. It is also the
 *   only control here that needs no focus trap, which keeps the composer a single
 *   tab stop away.
 *
 * Why the tray says "attached" and never "read"
 *   The engine's agent configuration carries no vision flag, and the provider
 *   metadata that declares one never reaches this side, so this component is
 *   handed the caller's best knowledge as {@link VisionSupport} and defaults to
 *   `unknown`. A receipt for an image proves the engine took the message, not
 *   that the model saw the picture: for a non-vision model the engine substitutes
 *   the text `(image omitted: model does not support images)` and reports nothing.
 *   The three states are therefore drawn as three different sentences supplied by
 *   the page, and the `unknown` one must not claim recognition -- the reader is
 *   told what is attached, which is the only thing this process knows.
 *
 * Why the tray draws nothing when there is nothing
 *   An empty tray is a box the reader has to read to learn there is nothing to
 *   read, and it takes space from the composer. "Empty" and "unknown" are the
 *   same drawing here because the list is handed over, never fetched: if it is
 *   empty, it is empty.
 */

import { useCallback, useState, type ReactElement } from "react";

import { installTokens } from "../../tokens/index.js";
import type {
  AttachmentNotice,
  ConversationAttachment,
  ImageAttachment,
  TextAttachment,
} from "../drafts/conversation-attachments.js";
import type { VisionSupport } from "./conversation-attachments.js";

/** Words the tray draws. Supplied by the page, so this file imports no catalogue. */
export interface ConversationAttachmentTrayLabels {
  /** Heading of the tray, and its accessible name. */
  readonly heading: string;
  /** Verb on each file's remove control. */
  readonly remove: string;
  /** Verb that expands a text file's full content. */
  readonly showFullText: string;
  /** Verb that collapses it again. */
  readonly hideFullText: string;
  /** Sentence beside the checkbox of an unconfirmed text file. */
  readonly confirmText: string;
  /** Sentence beside the checkbox once it is confirmed. */
  readonly confirmedText: string;
  /** Control that clears the reason lines. */
  readonly dismissNotices: string;
  /** The accessible description of an image thumbnail. */
  readonly imageAlt: (name: string) => string;
  /** A byte count in the reader's units and language. */
  readonly formatSize: (bytes: number) => string;
  /** The sentence for one structured reason. */
  readonly describeNotice: (notice: AttachmentNotice) => string;
  /**
   * What may be said about an image, given how much is known about the model.
   *
   * The page decides the three sentences. The `unknown` arm is the one that must
   * not claim recognition: the engine's configuration carries no vision flag, and
   * a non-vision model silently receives the text "(image omitted)" instead.
   */
  readonly visionNotice: (support: VisionSupport) => string;
}

/** Props of {@link ConversationAttachmentTray}. */
export interface ConversationAttachmentTrayProps {
  /** The records the conversation is holding, in the order they were chosen. */
  readonly attachments: readonly ConversationAttachment[];
  /** The structured reasons to show above the list; none draws no reason area. */
  readonly notices?: readonly AttachmentNotice[];
  readonly labels: ConversationAttachmentTrayLabels;
  /** Remove one file. Omitted draws the control as inert. */
  readonly onRemove?: (id: string) => void;
  /** Record or take back a text file's confirmation. */
  readonly onConfirm?: (id: string, confirmed: boolean) => void;
  /** Forget the current reasons. Omitted draws no dismiss control. */
  readonly onDismissNotices?: () => void;
  /** Whether the controls are disabled while a send is in flight. */
  readonly disabled?: boolean;
  /**
   * How much is known about whether the model reads images.
   *
   * `unknown` by default, because the engine's agent configuration carries no
   * vision flag and this renderer cannot see the provider metadata that does.
   */
  readonly visionSupport?: VisionSupport;
}

/** Marks the style element these rules live in, so injection stays idempotent. */
export const ATTACHMENT_TRAY_STYLE_ELEMENT_ID = "haruyuki-ui-page-attachment-tray";

/**
 * The tray's rules.
 *
 * Every colour, size and space names an existing `--ui-*` slot and no reference
 * carries a fallback: a fallback turns "this slot does not exist" into "this
 * roughly renders", which is the case the token layer exists to surface.
 *
 * The preview is the one element with a fixed maximum height and its own
 * scrolling. A 128 KiB file is longer than any panel, and a tray that grew to fit
 * one would push the composer off the screen -- which is exactly the moment the
 * reader needs to reach the send control.
 */
export const ATTACHMENT_TRAY_CSS = `
@keyframes hz-attachment-enter {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-attachment-tray {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background: var(--ui-color-surface-2);
  font-family: var(--ui-font-family-body);
  animation: hz-attachment-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-attachment-tray__heading {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-attachment-tray__notices {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  color: var(--ui-color-danger-1);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-attachment-tray__notices-block {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
}

.hz-attachment-tray__vision {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-attachment-tray__dismiss {
  align-self: flex-start;
  padding: var(--ui-space-0);
  border: none;
  background: none;
  color: var(--ui-color-neutral-2);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.hz-attachment-tray__list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-attachment-tray__item {
  display: flex;
  align-items: flex-start;
  gap: var(--ui-space-3);
  padding: var(--ui-space-2);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-1);
  animation: hz-attachment-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-attachment-tray__thumb {
  flex: 0 0 auto;
  width: 88px;
  height: 88px;
  border-radius: var(--ui-radius-1);
  object-fit: cover;
}

.hz-attachment-tray__body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-attachment-tray__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
}

.hz-attachment-tray__name {
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-attachment-tray__facts {
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-attachment-tray__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-attachment-tray__action {
  padding: var(--ui-space-1) var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-2);
  color: var(--ui-color-accent-1);
  font: inherit;
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-attachment-tray__action:hover:not(:disabled) {
  background: var(--ui-color-surface-hover);
  color: var(--ui-color-accent-2);
}

.hz-attachment-tray__action:disabled {
  color: var(--ui-color-neutral-2);
  cursor: not-allowed;
}

.hz-attachment-tray__confirm {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-1);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
}

.hz-attachment-tray__preview {
  max-height: 240px;
  overflow: auto;
  padding: var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background: var(--ui-color-surface-2);
  animation: hz-attachment-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-attachment-tray__text {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
`;

/**
 * Inject the tray's rules once per document.
 *
 * @param doc the document to write into; the ambient one when omitted
 * @returns the style element, whether it was just created or already there
 */
export function ensureAttachmentTrayStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureAttachmentTrayStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(ATTACHMENT_TRAY_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = ATTACHMENT_TRAY_STYLE_ELEMENT_ID;
  style.textContent = ATTACHMENT_TRAY_CSS;
  target.head.appendChild(style);

  return style;
}

/** What one row needs beyond the record and the shared callbacks. */
interface RowContext {
  readonly labels: ConversationAttachmentTrayLabels;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onToggle: (id: string) => void;
  readonly onRemove: ((id: string) => void) | undefined;
  readonly onConfirm: ((id: string, confirmed: boolean) => void) | undefined;
}

/** The name and facts every row states, whatever it carries. */
function RowMeta({
  attachment,
  labels,
}: {
  readonly attachment: ConversationAttachment;
  readonly labels: ConversationAttachmentTrayLabels;
}): ReactElement {
  return (
    <span className="hz-attachment-tray__meta">
      <span className="hz-attachment-tray__name" data-testid="attachment-name">
        {attachment.name}
      </span>
      <span className="hz-attachment-tray__facts" data-testid="attachment-facts">
        {labels.formatSize(attachment.byteSize)}
      </span>
      <span className="hz-attachment-tray__facts" data-testid="attachment-type">
        {attachment.mediaType}
      </span>
    </span>
  );
}

/** The remove control every row carries. */
function RemoveControl({
  context,
  attachment,
}: {
  readonly context: RowContext;
  readonly attachment: ConversationAttachment;
}): ReactElement {
  return (
    <button
      type="button"
      className="hz-attachment-tray__action"
      disabled={context.disabled}
      onClick={() => context.onRemove?.(attachment.id)}
    >
      {context.labels.remove}
    </button>
  );
}

/** One image row: the thumbnail is the preview and the payload. */
function ImageRow({
  attachment,
  context,
}: {
  readonly attachment: ImageAttachment;
  readonly context: RowContext;
}): ReactElement {
  return (
    <li
      className="hz-attachment-tray__item"
      data-testid="attachment-item"
      data-kind="image"
      data-attachment-id={attachment.id}
    >
      <img
        className="hz-attachment-tray__thumb"
        data-testid="attachment-thumb"
        src={attachment.dataUrl}
        alt={context.labels.imageAlt(attachment.name)}
        width={88}
        height={88}
      />
      <div className="hz-attachment-tray__body">
        <RowMeta attachment={attachment} labels={context.labels} />
        <div className="hz-attachment-tray__actions">
          <RemoveControl context={context} attachment={attachment} />
        </div>
      </div>
    </li>
  );
}

/** One text row: a full-content preview on request, and an explicit confirmation. */
function TextRow({
  attachment,
  context,
}: {
  readonly attachment: TextAttachment;
  readonly context: RowContext;
}): ReactElement {
  const previewId = `${attachment.id}-preview`;

  return (
    <li
      className="hz-attachment-tray__item"
      data-testid="attachment-item"
      data-kind="text"
      data-attachment-id={attachment.id}
    >
      <div className="hz-attachment-tray__body">
        <RowMeta attachment={attachment} labels={context.labels} />
        <div className="hz-attachment-tray__actions">
          <button
            type="button"
            className="hz-attachment-tray__action"
            aria-expanded={context.open}
            aria-controls={previewId}
            disabled={context.disabled}
            onClick={() => context.onToggle(attachment.id)}
          >
            {context.open ? context.labels.hideFullText : context.labels.showFullText}
          </button>
          <RemoveControl context={context} attachment={attachment} />
          <label className="hz-attachment-tray__confirm">
            <input
              type="checkbox"
              checked={attachment.confirmed}
              disabled={context.disabled}
              onChange={(event) => context.onConfirm?.(attachment.id, event.currentTarget.checked)}
            />
            <span>
              {attachment.confirmed ? context.labels.confirmedText : context.labels.confirmText}
            </span>
          </label>
        </div>
        {context.open ? (
          <div
            className="hz-attachment-tray__preview"
            id={previewId}
            role="group"
            tabIndex={0}
            aria-label={`${context.labels.showFullText}: ${attachment.name}`}
            data-testid="attachment-text-preview"
          >
            <pre className="hz-attachment-tray__text">{attachment.text}</pre>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Draw one row for one record. */
function Row({
  attachment,
  context,
}: {
  readonly attachment: ConversationAttachment;
  readonly context: RowContext;
}): ReactElement {
  return attachment.kind === "image" ? (
    <ImageRow attachment={attachment} context={context} />
  ) : (
    <TextRow attachment={attachment} context={context} />
  );
}

/**
 * Draw the attachment tray.
 *
 * @param props the records, the reasons, the words and the callbacks
 * @returns the tray, or `null` when the conversation holds nothing and has nothing to say
 */
export function ConversationAttachmentTray({
  attachments,
  notices = [],
  labels,
  onRemove,
  onConfirm,
  onDismissNotices,
  disabled = false,
  visionSupport = "unknown",
}: ConversationAttachmentTrayProps): ReactElement | null {
  ensureAttachmentTrayStyles();

  /** Which text previews this panel has expanded; view state, not message state. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());

  const toggle = useCallback((id: string): void => {
    setExpanded((current) => {
      const next = new Set(current);

      if (next.has(id)) {
        next.delete(id);
        return next;
      }

      next.add(id);
      return next;
    });
  }, []);

  if (attachments.length === 0 && notices.length === 0) return null;

  const hasImage = attachments.some((attachment) => attachment.kind === "image");

  return (
    <section
      className="hz-attachment-tray"
      data-testid="attachment-tray"
      aria-label={labels.heading}
    >
      <h3 className="hz-attachment-tray__heading">{labels.heading}</h3>
      {hasImage ? (
        <p
          className="hz-attachment-tray__vision"
          data-testid="attachment-vision"
          data-vision={visionSupport}
        >
          {labels.visionNotice(visionSupport)}
        </p>
      ) : null}
      {notices.length === 0 ? null : (
        <div className="hz-attachment-tray__notices-block">
          <ul className="hz-attachment-tray__notices" role="status">
            {notices.map((notice, index) => (
              <li key={`notice-${index}`} data-testid="attachment-notice">
                {labels.describeNotice(notice)}
              </li>
            ))}
          </ul>
          {onDismissNotices === undefined ? null : (
            <button
              type="button"
              className="hz-attachment-tray__dismiss"
              onClick={onDismissNotices}
            >
              {labels.dismissNotices}
            </button>
          )}
        </div>
      )}
      <ul className="hz-attachment-tray__list">
        {attachments.map((attachment) => (
          <Row
            key={attachment.id}
            attachment={attachment}
            context={{
              labels,
              open: expanded.has(attachment.id),
              disabled,
              onToggle: toggle,
              onRemove,
              onConfirm,
            }}
          />
        ))}
      </ul>
    </section>
  );
}
