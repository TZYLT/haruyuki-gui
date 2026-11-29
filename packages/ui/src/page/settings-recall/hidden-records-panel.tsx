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

import { Button, EmptyState, ErrorState, Skeleton, Tag } from "../../components/index.js";
import { MessageBlockList } from "../message/index.js";
import { resolveRecallCopy, type RecallCopy, type RecallCopyOverrides } from "./copy.js";
import {
  HIDDEN_SCOPE_MISMATCH,
  type HiddenListState,
  type HiddenTranscriptState,
} from "./hidden-records-state.js";
import type { HiddenRecordsController } from "./use-hidden-records.js";
import type { HiddenConversationSummary, RecallFailure } from "./types.js";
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
 * Draw one list row's metadata.
 *
 * @param conversation the row
 * @param copy the resolved copy map
 * @returns the metadata line, or `null` when the engine reported neither field
 */
function rowMeta(conversation: HiddenConversationSummary, copy: RecallCopy): ReactElement | null {
  if (conversation.updatedAt === null && conversation.messageCount === null) {
    return null;
  }

  return (
    <span className="hz-hidden-records__item-meta">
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
  return (
    <section className="hz-hidden-records__list" aria-label={copy["page.hidden.listLabel"]}>
      <h4 className="hz-hidden-records__section-title">{copy["page.hidden.listLabel"]}</h4>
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
      ) : (
        <ul className="hz-hidden-records__items" data-testid="hidden-list">
          {list.conversations.map((conversation) =>
            listRow(conversation, conversation.id === selectedId, controller.select, copy),
          )}
        </ul>
      )}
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
