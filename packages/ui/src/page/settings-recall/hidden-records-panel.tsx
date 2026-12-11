/**
 * The hidden-record reader: one agent's hidden conversations, one read-only
 * transcript at a time.
 *
 * ## What makes this read-only
 *
 * The tree contains no input, no send control, no approval bar, no Composer and
 * no hide or unhide action. The absence is structural rather than a row of
 * disabled controls: the engine allows a hidden conversation to be renamed and
 * unhidden, so the only dependable way to keep the settings surface read-only is
 * not to give it the verbs. The test suite asserts the absence, because a later
 * change adding a control is exactly the change a passing "not disabled" test
 * would miss.
 *
 * ## Why the agent scope is shown twice
 *
 * Once as the selected id, and again as a refusal sentence when an answer falls
 * outside it. The engine filters a list by the query's agent but does not scope
 * reads by the connection, and hidden records are exactly the data where a
 * cross-agent mistake is least acceptable. This panel is therefore built to
 * refuse, not to filter: one row for another agent means nothing is drawn and
 * the reader is told why.
 *
 * ## What the transcript reuses
 *
 * The message renderer, unchanged. Hidden records are ordinary message blocks on
 * the wire, and a second renderer would be a second place a block type could
 * drift. The list and the record are two columns on a wide window and stack on a
 * narrow one; neither column has its own scrollbar, so the page keeps the one
 * scroll position the reader is already using.
 */

import { useId, type ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Skeleton, Tag } from "../../components/index.js";
import { MessageBlockList } from "../message/index.js";
import { resolveRecallCopy, type RecallCopy, type RecallCopyOverrides } from "./copy.js";
import {
  HIDDEN_PAGE_STALLED,
  HIDDEN_SCOPE_MISMATCH,
  type HiddenListState,
  type HiddenTargetState,
  type HiddenTranscriptState,
} from "./hidden-records-state.js";
import { HIDDEN_ORIGIN_KEYS, filteredConversations, originOf, runStatusKey } from "./provenance.js";
import type { HiddenRecordsController } from "./use-hidden-records.js";
import type { HiddenConversationSummary, HiddenOriginFilter, RecallFailure } from "./types.js";
import { ensureSettingsRecallStyles } from "./styles.js";

/** Props of {@link HiddenRecordsPanel}. */
export interface HiddenRecordsPanelProps {
  /** The selected agent. `""` means no agent is selected and nothing is read. */
  readonly agentId: string;
  /** The hook's controller. The panel draws; the hook owns the requests. */
  readonly controller: HiddenRecordsController;
  /** Copy-package overrides. Unsupplied keys keep the module's English defaults. */
  readonly copy?: RecallCopyOverrides;
}

/**
 * The detail sentence for a failed list or record.
 *
 * An out-of-scope answer gets its own sentence because it is evidence of a scope
 * bug, not a transport failure; every other failure keeps the engine's text.
 *
 * @param failure the failure to describe
 * @param copy the resolved copy map
 * @returns the sentence to draw as detail
 */
function failureDetail(failure: RecallFailure, copy: RecallCopy): string {
  if (failure.code === HIDDEN_SCOPE_MISMATCH) {
    return copy["page.hidden.isolationRefused"];
  }

  return failure.message === "" ? copy["page.recall.notice.actionFailedFallback"] : failure.message;
}

/**
 * Draw one list row's provenance and metadata.
 *
 * The origin and the run status are the engine's facts: a known status word gets
 * its sentence, an unknown one is drawn as the word the engine sent, and an
 * absent one is not drawn at all. The row never states a provenance it was not
 * given.
 *
 * @param conversation the row
 * @param copy the resolved copy map
 * @returns the metadata line, or `null` when the row has nothing to state
 */
function rowMeta(conversation: HiddenConversationSummary, copy: RecallCopy): ReactElement | null {
  const status = conversation.runStatus ?? null;
  const statusKey = status === null ? null : runStatusKey(status);
  const hasStatus = status !== null;
  const hasUpdated = conversation.updatedAt !== null || conversation.messageCount !== null;

  if (!hasStatus && !hasUpdated) return null;

  return (
    <span className="hz-hidden-records__item-meta">
      <span data-testid="hidden-record-origin">
        {copy[HIDDEN_ORIGIN_KEYS[originOf(conversation)]]}
      </span>
      {status === null ? null : (
        <Tag
          text={statusKey === null ? status : copy[statusKey]}
          tone={
            statusKey === "page.hidden.status.failed" || statusKey === "page.hidden.status.timeout"
              ? "danger"
              : statusKey === "page.hidden.status.succeeded"
                ? "success"
                : "neutral"
          }
        />
      )}
      {conversation.runId === undefined || conversation.runId === null ? null : (
        <span data-testid="hidden-record-run">
          {copy["page.hidden.runLabel"]} {conversation.runId}
        </span>
      )}
      {conversation.updatedAt === null ? null : (
        <span>
          {copy["page.hidden.updatedLabel"]} {conversation.updatedAt}
        </span>
      )}
      {conversation.messageCount === null ? null : (
        <span>
          {copy["page.hidden.messagesLabel"]} {conversation.messageCount}
        </span>
      )}
    </span>
  );
}

/**
 * Draw a list row.
 *
 * A row is a real button because choosing it is an action; `aria-pressed`
 * carries the selection so a screen reader announces which record is open.
 *
 * @param conversation the row
 * @param selected whether this row is the open record
 * @param onSelect the selection callback
 * @param copy the resolved copy map
 * @returns the list item
 */
function listRow(
  conversation: HiddenConversationSummary,
  selected: boolean,
  onSelect: (conversationId: string) => void,
  copy: RecallCopy,
): ReactElement {
  return (
    <li key={conversation.id}>
      <button
        type="button"
        className="hz-hidden-records__item"
        aria-pressed={selected}
        onClick={() => {
          onSelect(conversation.id);
        }}
        data-testid="hidden-record-item"
        data-conversation-id={conversation.id}
      >
        <span className="hz-hidden-records__item-title">{conversation.title}</span>
        {rowMeta(conversation, copy)}
      </button>
    </li>
  );
}

/** The origin filters the list offers, in display order. */
const FILTERS: readonly HiddenOriginFilter[] = ["all", "reflection", "dream", "other"];

/** The sentence for each filter. */
const FILTER_KEYS = {
  all: "page.hidden.filter.all",
  reflection: "page.hidden.filter.reflection",
  dream: "page.hidden.filter.dream",
  other: "page.hidden.filter.other",
} as const;

/**
 * Draw the origin filter.
 *
 * A row of pressed-state buttons rather than a select: the four groups are short
 * enough to compare at a glance, and a reader looking for the reflection results
 * should not have to open a menu to learn they exist.
 *
 * @param selected the active filter
 * @param onFilter the filter callback
 * @param copy the resolved copy map
 * @returns the control
 */
function filterControl(
  selected: HiddenOriginFilter,
  onFilter: (filter: HiddenOriginFilter) => void,
  copy: RecallCopy,
): ReactElement {
  return (
    <div
      className="hz-hidden-records__filters"
      role="group"
      aria-label={copy["page.hidden.filter.label"]}
      data-testid="hidden-filter"
    >
      {FILTERS.map((filter) => (
        <Button
          key={filter}
          variant={filter === selected ? "primary" : "secondary"}
          size="sm"
          aria-pressed={filter === selected}
          onClick={() => {
            onFilter(filter);
          }}
          data-testid={`hidden-filter-${filter}`}
        >
          {copy[FILTER_KEYS[filter]]}
        </Button>
      ))}
    </div>
  );
}

/**
 * Draw the paging control and the reason it stopped, when it did.
 *
 * @param list the list state
 * @param controller the hook's controller
 * @param copy the resolved copy map
 * @returns the control, or `null` when the list holds no rows
 */
function pagingControl(
  list: HiddenListState,
  controller: HiddenRecordsController,
  copy: RecallCopy,
): ReactElement | null {
  if (list.kind !== "ready") return null;

  return (
    <div className="hz-hidden-records__paging">
      {controller.nextCursor === null ? null : (
        <Button
          variant="secondary"
          size="sm"
          loading={controller.loadingMore}
          disabled={controller.loadingMore || controller.listBusy}
          onClick={controller.loadMore}
          data-testid="hidden-load-more"
        >
          {controller.loadingMore ? copy["page.hidden.loadingMore"] : copy["page.hidden.loadMore"]}
        </Button>
      )}
      {controller.loadMoreFailure === null ? null : (
        <p className="hz-hidden-records__working" data-testid="hidden-load-more-error">
          {controller.loadMoreFailure.code === HIDDEN_PAGE_STALLED
            ? copy["page.hidden.loadMoreStalled"]
            : copy["page.hidden.loadMoreFailed"]}{" "}
          {controller.loadMoreFailure.code === HIDDEN_PAGE_STALLED
            ? ""
            : controller.loadMoreFailure.message}
        </p>
      )}
    </div>
  );
}

/**
 * Draw the list column.
 *
 * @param list the list state
 * @param selectedId the selected record id
 * @param controller the hook's controller
 * @param copy the resolved copy map
 * @returns the section
 */
function listColumn(
  list: HiddenListState,
  selectedId: string | null,
  controller: HiddenRecordsController,
  copy: RecallCopy,
): ReactElement {
  const conversations = list.kind === "ready" ? list.conversations : [];
  const visible = filteredConversations(conversations, controller.originFilter);

  return (
    <section className="hz-hidden-records__list" aria-label={copy["page.hidden.listLabel"]}>
      <h4 className="hz-hidden-records__section-title">{copy["page.hidden.listLabel"]}</h4>
      <p className="hz-hidden-records__description">{copy["page.hidden.filter.label"]}</p>
      {filterControl(controller.originFilter, controller.setOriginFilter, copy)}
      {list.kind === "no-agent" ? (
        <EmptyState title={copy["page.hidden.noAgent"]} data-testid="hidden-no-agent" />
      ) : list.kind === "loading" ? (
        <div data-testid="hidden-list-loading">
          <Skeleton count={3} />
          <p className="hz-hidden-records__working" role="status">
            {copy["page.hidden.loading"]}
          </p>
        </div>
      ) : list.kind === "error" ? (
        <ErrorState
          title={copy["page.hidden.loadFailed"]}
          detail={failureDetail(list.error, copy)}
          onRetry={controller.refresh}
          data-testid="hidden-list-error"
        />
      ) : list.kind === "empty" ? (
        <EmptyState
          title={copy["page.hidden.emptyTitle"]}
          description={copy["page.hidden.emptyDescription"]}
          data-testid="hidden-list-empty"
        />
      ) : visible.length === 0 ? (
        <EmptyState title={copy["page.hidden.filterEmpty"]} data-testid="hidden-filter-empty" />
      ) : (
        <ul className="hz-hidden-records__items" data-testid="hidden-list">
          {visible.map((conversation) =>
            listRow(conversation, conversation.id === selectedId, controller.select, copy),
          )}
        </ul>
      )}
      {pagingControl(list, controller, copy)}
    </section>
  );
}

/**
 * Draw the record column.
 *
 * @param transcript the record state
 * @param controller the hook's controller
 * @param copy the resolved copy map
 * @returns the section
 */
function recordColumn(
  transcript: HiddenTranscriptState,
  controller: HiddenRecordsController,
  copy: RecallCopy,
): ReactElement {
  if (transcript.kind === "idle") {
    return (
      <section className="hz-hidden-records__record" aria-label={copy["page.hidden.title"]}>
        <p className="hz-hidden-records__prompt" data-testid="hidden-transcript-prompt">
          {copy["page.hidden.selectPrompt"]}
        </p>
      </section>
    );
  }

  if (transcript.kind === "loading") {
    return (
      <section className="hz-hidden-records__record" data-testid="hidden-transcript-loading">
        <Skeleton count={4} />
        <p className="hz-hidden-records__working" role="status">
          {copy["page.hidden.transcriptLoading"]}
        </p>
      </section>
    );
  }

  if (transcript.kind === "error") {
    return (
      <section className="hz-hidden-records__record">
        <ErrorState
          title={copy["page.hidden.transcriptFailed"]}
          detail={failureDetail(transcript.error, copy)}
          onRetry={controller.retryTranscript}
          data-testid="hidden-transcript-error"
        />
      </section>
    );
  }

  const { conversation } = transcript;

  return (
    <section className="hz-hidden-records__record" aria-label={conversation.title}>
      <header className="hz-hidden-records__readonly">
        <h4 className="hz-hidden-records__section-title">{conversation.title}</h4>
        <Tag text={copy["page.hidden.readOnly"]} tone="neutral" />
      </header>
      {conversation.blocks.length === 0 ? (
        <EmptyState
          title={copy["page.hidden.transcriptEmpty"]}
          data-testid="hidden-transcript-empty"
        />
      ) : (
        <div data-testid="hidden-transcript">
          <MessageBlockList blocks={conversation.blocks} />
        </div>
      )}
    </section>
  );
}

/**
 * Draw the reason an entry's requested record could not be opened.
 *
 * A landing that found its record needs no notice: the record is already open in
 * the reader column. A landing that found nothing says which identifier failed to
 * match, because "deleted", "unhidden" and "never recorded" are different stories
 * and the panel can only tell the one it measured.
 *
 * @param target the landing state
 * @param copy the resolved copy map
 * @returns the notice, or `null`
 */
function targetNotice(target: HiddenTargetState, copy: RecallCopy): ReactElement | null {
  if (target.kind !== "missing") return null;

  return (
    <Alert tone="warning" data-testid="hidden-target-missing">
      {
        copy[
          target.miss === "no-record"
            ? "page.hidden.target.missingRecord"
            : "page.hidden.target.missingRun"
        ]
      }
    </Alert>
  );
}

/**
 * Draw the hidden-record reader.
 *
 * @param props the agent, the controller and the copy overrides
 * @returns the section
 */
export function HiddenRecordsPanel({
  agentId,
  controller,
  copy: overrides,
}: HiddenRecordsPanelProps): ReactElement {
  ensureSettingsRecallStyles();

  const copy = resolveRecallCopy(overrides);
  const titleId = useId();
  const working = controller.listBusy || controller.readBusy;
  // The hook already starts at `no-agent`, but a host may hand a controller that
  // was not built for this value. The panel refuses to list without a scope
  // regardless of what the controller carries, so no answer can be drawn against
  // an empty agent id.
  const list: HiddenListState = agentId === "" ? { kind: "no-agent" } : controller.list;

  return (
    <section
      className="hz-hidden-records"
      data-testid="hidden-records-panel"
      aria-labelledby={titleId}
      aria-busy={working}
    >
      <header className="hz-hidden-records__header">
        <div>
          <h3 id={titleId} className="hz-hidden-records__heading">
            {copy["page.hidden.title"]}
          </h3>
          <p className="hz-hidden-records__description">{copy["page.hidden.description"]}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          iconLeft="refresh"
          loading={controller.listBusy}
          disabled={agentId === "" || working}
          onClick={controller.refresh}
          data-testid="hidden-refresh"
        >
          {copy["page.hidden.refresh"]}
        </Button>
      </header>

      {agentId === "" ? null : (
        <dl className="hz-hidden-records__scope" data-testid="hidden-scope">
          <div className="hz-hidden-records__scope-item">
            <dt className="hz-hidden-records__scope-term">{copy["page.hidden.agentLabel"]}</dt>
            <dd className="hz-hidden-records__scope-value">{agentId}</dd>
          </div>
        </dl>
      )}

      {targetNotice(controller.target, copy)}

      {working ? (
        <p className="hz-hidden-records__working" role="status">
          {copy["page.hidden.working"]}
        </p>
      ) : null}

      <div className="hz-hidden-records__layout">
        {listColumn(list, controller.selectedId, controller, copy)}
        {recordColumn(controller.transcript, controller, copy)}
      </div>
    </section>
  );
}
