/**
 * The three shapes the topic page draws, and the rows inside them.
 *
 * ## What the three shapes are
 *
 * `blocks` is the default: the engine's division of the current context into
 * compaction blocks, oldest first. `context` is this conversation's markers in
 * context order; a marker keeps the write-order number it was given, so the row
 * order and the number on the row disagree on purpose. `all` is the agent-wide
 * reading: a fan-out the host assembled, newest marker first, with every
 * limitation it carries drawn beside the rows.
 *
 * ## Why the two numbers are drawn differently
 *
 * A block is labelled `Block n`, a marker `#n`. Both are 1-based and both are
 * legitimate; they are different series, and a reader who saw one label reused for
 * both would address the wrong object on the next command. The block label is a
 * plain text label and the marker number is a chip, so the two are distinguishable
 * without reading the sentence under them.
 *
 * ## Why the empty state belongs here
 *
 * "No blocks" and "no markers" are different sentences, and only the shape being
 * drawn knows which one is true. The page above this component decides between
 * loading, failure and a ready reading; once the reading is ready, this component
 * is the only place that can say what its own emptiness means.
 *
 * ## The agent-wide limitations are not optional
 *
 * The `all` shape draws its degradation notice before the rows, and the notice
 * says in its own words that the list is not one engine snapshot -- not only when
 * the host supplied a reason, but always, because an assembled reading presented
 * as the engine's own answer would claim a wire the engine does not have. The
 * host's machine-readable reasons and the conversations it could not read are
 * drawn under that sentence.
 */

import type { ReactElement } from "react";

import { Alert, Button, EmptyState, Tag } from "../../components/index.js";
import type { TopicTranslator } from "./copy.js";
import { sameTopicJump, topicJumpRequestOfBlock, topicJumpRequestOfMarker } from "./jump.js";
import { authorLabelKey, degradationReasonKey } from "./labels.js";
import type {
  TopicAllReadingView,
  TopicBlockView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicDegradationView,
  TopicJumpControls,
  TopicJumpRequestView,
  TopicListReadingView,
  TopicMarkerView,
  TopicShowRequestView,
} from "./types.js";
import { TOPIC_DEGRADATION_REASONS } from "./types.js";

/** Props of {@link TopicListView}. */
export interface TopicListViewProps {
  /** The ready reading to draw. */
  readonly reading: TopicListReadingView;
  /** The translator; the page passes its own, or a test a fake one. */
  readonly t: TopicTranslator;
  /**
   * Preview action. Absent means this host cannot rebuild a topic's text, so no
   * preview button is drawn -- a button that calls nothing is worse than none.
   */
  readonly onPreview?: (request: TopicShowRequestView) => void;
  /**
   * Jump action. Absent means this host cannot open a conversation at a message,
   * so no row offers one; the default reading then draws preview only.
   */
  readonly jump?: TopicJumpControls;
}

/**
 * The block number label.
 *
 * @param block the block
 * @param t the translator
 * @returns the label, for example "Block 4"
 */
function blockLabel(block: TopicBlockView, t: TopicTranslator): string {
  return t("page.topic.block.label", { index: block.index });
}

/**
 * The marker number chip text.
 *
 * @param number the write-order number
 * @param t the translator
 * @returns the chip text, for example "#3"
 */
function markerLabel(number: number, t: TopicTranslator): string {
  return t("page.topic.marker.label", { number });
}

/**
 * One preview button.
 *
 * The visible word is the same on every row, so the accessible name carries the
 * marker or block it belongs to. Two buttons called "Preview" are two buttons a
 * screen-reader user cannot tell apart.
 *
 * @param label the row label the button previews
 * @param onClick the host's preview request
 * @param t the translator
 * @returns the button
 */
function previewButton(label: string, onClick: () => void, t: TopicTranslator): ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-label={t("page.topic.row.previewName", { label })}
      onClick={onClick}
    >
      {t("page.topic.row.previewAction")}
    </Button>
  );
}

/**
 * One jump button.
 *
 * Like the preview button, the visible word is the same on every row, so the
 * accessible name carries the row it opens.
 *
 * @param label the row label the button opens
 * @param request the ids the host tries, anchor first
 * @param jump the host's jump plumbing
 * @param t the translator
 * @returns the button
 */
function jumpButton(
  label: string,
  request: TopicJumpRequestView,
  jump: TopicJumpControls,
  t: TopicTranslator,
): ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-label={t("page.topic.row.jumpName", { label })}
      onClick={() => jump.jump(request)}
    >
      {t("page.topic.row.jumpAction")}
    </Button>
  );
}

/**
 * The attribute that marks the row the reader last jumped from.
 *
 * Only a landed jump marks a row: a pending or failed request did not move the
 * reader anywhere, so highlighting it would claim a location that was never
 * opened.
 *
 * @param jump the host's jump plumbing
 * @param request this row's request
 * @returns the attribute, or an empty record when this row is not the one
 */
function landedAttribute(
  jump: TopicJumpControls,
  request: TopicJumpRequestView,
): Record<string, string> {
  if (jump.state.kind !== "landed") return {};

  return sameTopicJump(jump.state.target, request) ? { "data-topic-jump-landed": "true" } : {};
}

/**
 * The anchor line, or nothing when the marker had no anchor.
 *
 * @param anchorMessageId the anchor message id
 * @param t the translator
 * @returns the metadata item, or `null`
 */
function anchorItem(anchorMessageId: string | null, t: TopicTranslator): ReactElement | null {
  if (anchorMessageId === null) {
    return null;
  }

  return (
    <span className="hz-topic-row__meta-item">
      {t("page.topic.row.anchor", { id: anchorMessageId })}
    </span>
  );
}

/**
 * Render one block row.
 *
 * @param block the block
 * @param conversationId the conversation the block belongs to
 * @param t the translator
 * @param onPreview the page's preview action, when one exists
 * @returns the list item
 */
function blockRow(
  block: TopicBlockView,
  conversationId: string,
  t: TopicTranslator,
  jump?: TopicJumpControls,
  onPreview?: (request: TopicShowRequestView) => void,
): ReactElement {
  const label = blockLabel(block, t);
  const markerNumber = block.markerNumber;
  const marker = markerNumber === null ? null : markerLabel(markerNumber, t);
  const preview =
    onPreview === undefined || marker === null
      ? null
      : { request: { conversationId, selector: marker }, run: onPreview, label: marker };
  const request = jump === undefined ? null : topicJumpRequestOfBlock(conversationId, block);
  const hasActions = request !== null || preview !== null;

  return (
    <li
      className="hz-topic-row"
      data-testid="topic-block-row"
      {...(request === null || jump === undefined ? {} : landedAttribute(jump, request))}
    >
      <div className="hz-topic-row__head">
        <span className="hz-topic-row__title">
          {block.title === null ? t("page.topic.block.untitled") : block.title}
        </span>
        <span className="hz-topic-row__chips">
          <Tag text={label} />
          {marker === null ? null : <Tag text={marker} tone="accent" />}
          {block.sparse ? <Tag text={t("page.topic.block.sparse")} tone="danger" /> : null}
        </span>
      </div>
      <div className="hz-topic-row__meta">
        <span className="hz-topic-row__meta-item">
          {t("page.topic.row.messages", { count: block.messageCount })}
        </span>
        <span className="hz-topic-row__meta-item">
          {t("page.topic.row.tokens", { count: block.tokens })}
        </span>
        {anchorItem(block.anchorMessageId, t)}
      </div>
      {block.absorbedTitles.length === 0 ? null : (
        <p className="hz-topic-section__note">
          {t("page.topic.block.absorbed", { titles: block.absorbedTitles.join(", ") })}
        </p>
      )}
      {hasActions ? (
        <div className="hz-topic-row__actions">
          {request === null || jump === undefined ? null : jumpButton(label, request, jump, t)}
          {preview === null
            ? null
            : previewButton(preview.label, () => preview.run(preview.request), t)}
        </div>
      ) : null}
    </li>
  );
}

/**
 * Render one marker row.
 *
 * @param marker the marker
 * @param conversationId the conversation whose numbering the marker belongs to
 * @param showConversation whether the row names its conversation (the agent-wide shape)
 * @param t the translator
 * @param onPreview the page's preview action, when one exists
 * @returns the list item
 */
function markerRow(
  marker: TopicMarkerView,
  conversationId: string,
  showConversation: boolean,
  t: TopicTranslator,
  jump?: TopicJumpControls,
  onPreview?: (request: TopicShowRequestView) => void,
): ReactElement {
  const number = markerLabel(marker.number, t);
  const request = jump === undefined ? null : topicJumpRequestOfMarker(conversationId, marker);
  const canPreview = onPreview !== undefined;
  const hasActions = request !== null || canPreview;

  return (
    <li
      className="hz-topic-row"
      data-testid={showConversation ? "topic-all-row" : "topic-marker-row"}
      {...(request === null || jump === undefined ? {} : landedAttribute(jump, request))}
    >
      <div className="hz-topic-row__head">
        <span className="hz-topic-row__chips">
          <Tag text={number} tone="accent" />
        </span>
        <span className="hz-topic-row__title">
          {marker.title === "" ? t("page.topic.marker.untitled") : marker.title}
        </span>
      </div>
      <div className="hz-topic-row__meta">
        <span className="hz-topic-row__meta-item">{t(authorLabelKey(marker.author))}</span>
        <span className="hz-topic-row__meta-item">{marker.createdAt}</span>
        {anchorItem(marker.anchorMessageId, t)}
        {showConversation ? (
          <span className="hz-topic-row__meta-item">
            {t("page.topic.conversation.label", { id: conversationId })}
          </span>
        ) : null}
      </div>
      {hasActions ? (
        <div className="hz-topic-row__actions">
          {request === null || jump === undefined ? null : jumpButton(number, request, jump, t)}
          {onPreview === undefined
            ? null
            : previewButton(number, () => onPreview({ conversationId, selector: number }), t)}
        </div>
      ) : null}
    </li>
  );
}

/**
 * Render the agent-wide limitations.
 *
 * @param degradation the host's caveats
 * @param t the translator
 * @returns the notice block
 */
function Degradation({
  degradation,
  t,
}: {
  readonly degradation: TopicDegradationView;
  readonly t: TopicTranslator;
}): ReactElement {
  const carried = new Set<string>(degradation.reasons);

  // A capped fan-out is a limitation even when the host did not name it; the
  // reading it describes is incomplete either way.
  if (degradation.capped) {
    carried.add("enumeration-truncated");
  }

  const reasons = TOPIC_DEGRADATION_REASONS.filter((reason) => carried.has(reason));

  return (
    <Alert tone="info" title={t("page.topic.all.baseline")} data-testid="topic-all-degradation">
      <div className="hz-topic-degradation">
        {reasons.length === 0 ? null : (
          <ul className="hz-topic-degradation__reasons">
            {reasons.map((reason) => (
              <li key={reason}>{t(degradationReasonKey(reason))}</li>
            ))}
          </ul>
        )}
        {degradation.unreadableConversations.length === 0 ? null : (
          <>
            <p className="hz-topic-section__note">
              {t("page.topic.all.unreadableTitle", {
                count: degradation.unreadableConversations.length,
              })}
            </p>
            <ul className="hz-topic-degradation__unreadable">
              {degradation.unreadableConversations.map((entry) => (
                <li key={entry.conversationId}>
                  {t("page.topic.all.unreadableRow", {
                    conversationId: entry.conversationId,
                    message: entry.message,
                  })}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Alert>
  );
}

/**
 * The blocks shape.
 *
 * @param reading the reading
 * @param t the translator
 * @param onPreview the preview action
 * @returns the section
 */
function BlocksSection({
  reading,
  t,
  jump,
  onPreview,
}: {
  readonly reading: TopicBlocksReadingView;
  readonly t: TopicTranslator;
  readonly jump?: TopicJumpControls;
  readonly onPreview?: (request: TopicShowRequestView) => void;
}): ReactElement {
  return (
    <section className="hz-topic-section" data-testid="topic-list">
      <p className="hz-topic-section__note">
        {t("page.topic.blocks.summary", { messages: reading.contextMessageCount })}
      </p>
      {reading.blocks.length === 0 ? (
        <EmptyState
          data-testid="topic-empty"
          title={t("page.topic.blocks.emptyTitle")}
          description={t("page.topic.blocks.emptyDescription")}
        />
      ) : (
        <ul className="hz-topic-list">
          {reading.blocks.map((block) => (
            <BlockRowItem
              key={`${reading.conversationId}:${block.index}`}
              block={block}
              conversationId={reading.conversationId}
              t={t}
              {...(jump === undefined ? {} : { jump })}
              {...(onPreview === undefined ? {} : { onPreview })}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One block row, wrapped so the map above stays one expression per item and the
 * React key lives where the list is built.
 *
 * @param props the block, its conversation, the translator and the preview action
 * @returns the list item
 */
function BlockRowItem({
  block,
  conversationId,
  t,
  jump,
  onPreview,
}: {
  readonly block: TopicBlockView;
  readonly conversationId: string;
  readonly t: TopicTranslator;
  readonly jump?: TopicJumpControls;
  readonly onPreview?: (request: TopicShowRequestView) => void;
}): ReactElement {
  return blockRow(block, conversationId, t, jump, onPreview);
}

/**
 * The context shape.
 *
 * @param reading the reading
 * @param t the translator
 * @param onPreview the preview action
 * @returns the section
 */
function ContextSection({
  reading,
  t,
  jump,
  onPreview,
}: {
  readonly reading: TopicContextReadingView;
  readonly t: TopicTranslator;
  readonly jump?: TopicJumpControls;
  readonly onPreview?: (request: TopicShowRequestView) => void;
}): ReactElement {
  return (
    <section className="hz-topic-section" data-testid="topic-list">
      <p className="hz-topic-section__note">
        {t("page.topic.context.summary", { messages: reading.contextMessageCount })}
      </p>
      {reading.markers.length === 0 ? (
        <EmptyState
          data-testid="topic-empty"
          title={t("page.topic.context.emptyTitle")}
          description={t("page.topic.context.emptyDescription")}
        />
      ) : (
        <ul className="hz-topic-list">
          {reading.markers.map((marker) => (
            <MarkerRowItem
              key={marker.number}
              marker={marker}
              conversationId={reading.conversationId}
              showConversation={false}
              t={t}
              {...(jump === undefined ? {} : { jump })}
              {...(onPreview === undefined ? {} : { onPreview })}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The agent-wide shape.
 *
 * @param reading the reading
 * @param t the translator
 * @param onPreview the preview action
 * @returns the section
 */
function AllSection({
  reading,
  t,
  jump,
  onPreview,
}: {
  readonly reading: TopicAllReadingView;
  readonly t: TopicTranslator;
  readonly jump?: TopicJumpControls;
  readonly onPreview?: (request: TopicShowRequestView) => void;
}): ReactElement {
  return (
    <section className="hz-topic-section" data-testid="topic-list">
      <p className="hz-topic-section__note">
        {t("page.topic.all.summary", { count: reading.markers.length })}
      </p>
      <Degradation degradation={reading.degradation} t={t} />
      {reading.markers.length === 0 ? (
        <EmptyState
          data-testid="topic-empty"
          title={t("page.topic.all.emptyTitle")}
          description={t("page.topic.all.emptyDescription")}
        />
      ) : (
        <ul className="hz-topic-list">
          {reading.markers.map((marker) => (
            <MarkerRowItem
              key={`${marker.conversationId}:${marker.number}`}
              marker={marker}
              conversationId={marker.conversationId}
              showConversation
              t={t}
              {...(jump === undefined ? {} : { jump })}
              {...(onPreview === undefined ? {} : { onPreview })}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One marker row, wrapped for the same reason as {@link BlockRowItem}.
 *
 * @param props the marker, its conversation, the shape and the preview action
 * @returns the list item
 */
function MarkerRowItem({
  marker,
  conversationId,
  showConversation,
  t,
  jump,
  onPreview,
}: {
  readonly marker: TopicMarkerView;
  readonly conversationId: string;
  readonly showConversation: boolean;
  readonly t: TopicTranslator;
  readonly jump?: TopicJumpControls;
  readonly onPreview?: (request: TopicShowRequestView) => void;
}): ReactElement {
  return markerRow(marker, conversationId, showConversation, t, jump, onPreview);
}

/**
 * Render one ready topic reading in the shape it carries.
 *
 * @param props the reading, the translator and the preview action
 * @returns the section for that shape
 */
export function TopicListView({ reading, t, jump, onPreview }: TopicListViewProps): ReactElement {
  switch (reading.mode) {
    case "blocks":
      return (
        <BlocksSection
          reading={reading}
          t={t}
          {...(jump === undefined ? {} : { jump })}
          {...(onPreview === undefined ? {} : { onPreview })}
        />
      );
    case "context":
      return (
        <ContextSection
          reading={reading}
          t={t}
          {...(jump === undefined ? {} : { jump })}
          {...(onPreview === undefined ? {} : { onPreview })}
        />
      );
    case "all":
      return (
        <AllSection
          reading={reading}
          t={t}
          {...(jump === undefined ? {} : { jump })}
          {...(onPreview === undefined ? {} : { onPreview })}
        />
      );
  }
}
