/**
 * The shared memory page body.
 *
 * ## What this component is
 *
 * A body, not a page registration: a host mounts it inside its own page frame
 * and supplies one {@link MemoryPageInjection}. The data, the scope, the link
 * and the copy all arrive through that injection, so the same component draws
 * the desktop page and the editor panel without knowing which shell it is in.
 *
 * ## What makes it read-only by default
 *
 * Write verbs are absent from the injection unless a host supplies them. When
 * they are absent the page draws no editor, no save and no delete, and says so
 * in the toolbar. That is a structural difference rather than a row of disabled
 * controls, because a disabled control still promises the action exists in this
 * build.
 *
 * ## Why a dangerous action is confirmed in place
 *
 * Deleting or overwriting a memory file commits to the folder's git history.
 * Both are confirmed before they are sent, and the confirmation is drawn where
 * the action was -- not in a modal that covers the file the reader is deciding
 * about. While it is open, the action's own control is gone, so the action
 * cannot be armed twice; the request itself is guarded in the hook.
 *
 * ## Why the truncation warning is not inferred
 *
 * The engine's read has no truncation flag. A host that caps a large read says
 * so, and only then is the text marked incomplete. Comparing the file's byte
 * size with the content length would be a guess -- bytes are not characters,
 * and a cap is the host's decision -- so a file read in full never carries a
 * warning it cannot support. The history section draws its notice the same way:
 * only the `truncated` flag an answered read reported produces the sentence, so
 * a history drawn from an answer that stated nothing is never marked as cut
 * short.
 *
 * ## Why the graph is the first block
 *
 * `/memory palace` opens this page to show one thing, and a section below a
 * full-height folder column would be off the first screen on most windows --
 * the reader would land on a page that appears not to have a graph at all. The
 * graph therefore sits directly under the toolbar, above the store's status
 * strip and above the folder: opening the page for the command puts the picture
 * (or the honest state standing in for it) where the reader is already looking.
 * Nothing switches pages and nothing scrolls itself, so a reader who came for
 * the files loses no position they had.
 *
 * It is drawn only in the page's ready arm: a disconnected pane, an unbound
 * agent or a cleared scope has no answer to draw a graph from, and those states
 * already name themselves in place of the folder.
 *
 * ## One scroll axis
 *
 * The body is drawn inside `PageSurface` with `scroll="surface"`, and no rule in
 * this module declares `overflow-y`. A long file scrolls the page rather than
 * growing a second scrollbar inside the reader column.
 */

import type { ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Skeleton, Tag } from "../../components/index.js";
import { useLocale } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { MemoryCopyKey, MemoryTranslator, MemoryVersionCopy } from "./copy.js";
import { resolveMemoryVersionCopy } from "./copy.js";
import {
  memoryBlockOf,
  memoryFailureDetail,
  memoryFailureTitle,
  memoryFileSelectionOf,
  memoryShortSha,
  memorySizeText,
  type MemoryBlock,
  type MemoryClearReason,
} from "./memory-state.js";
import { ensureMemoryPageStyles } from "./styles.js";
import type {
  MemoryFileContent,
  MemoryFileEntry,
  MemoryFileState,
  MemoryHistoryState,
  MemoryListReading,
  MemoryListState,
  MemoryNotice,
  MemoryPageInjection,
  MemoryReadActions,
} from "./types.js";
import { MemoryLifecyclePanel } from "./lifecycle-panel.js";
import { MemoryGraphPanel } from "./graph-panel.js";
import { memoryGraphStateOf } from "./graph-state.js";
import { memoryLifecycleStateOf } from "./lifecycle-state.js";
import {
  useMemoryActions,
  type MemoryActionsController,
  type MemoryWriteKind,
} from "./use-memory-actions.js";
import {
  memoryLifecycleFactsOf,
  memoryLifecycleStateOfOutcome,
  useMemoryLifecycle,
} from "./use-memory-lifecycle.js";
import { useMemoryVersions, type MemoryVersionController } from "./use-memory-versions.js";
import { MemoryVersionPanel } from "./version-panel.js";

/** Props of {@link MemoryPage}. */
export interface MemoryPageProps {
  /** Everything the host supplies: scope, link, readings, copy and verbs. */
  readonly injection: MemoryPageInjection;
}

/** The heading each cleared reason draws. */
const CLEARED_TITLES: Readonly<Record<MemoryClearReason, MemoryCopyKey>> = {
  home: "page.memory.clearedHomeTitle",
  agent: "page.memory.clearedAgentTitle",
  connection: "page.memory.clearedConnectionTitle",
};

/** Which copy key each write verb's confirmation uses. */
const CONFIRM_TITLES: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.confirmWriteTitle",
  delete: "page.memory.confirmDeleteTitle",
};

/** Which copy key each write verb's confirmation body uses. */
const CONFIRM_BODIES: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.confirmWriteBody",
  delete: "page.memory.confirmDeleteBody",
};

/** Which copy key each write verb's "go back" control uses. */
const CONFIRM_KEEPS: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.confirmWriteKeep",
  delete: "page.memory.confirmDeleteKeep",
};

/** Which copy key each write verb's confirming control uses. */
const CONFIRM_ACTIONS: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.confirmWriteAction",
  delete: "page.memory.confirmDeleteAction",
};

/** Which copy key each accepted verb's sentence uses. */
const ACCEPTED_TITLES: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.saveAccepted",
  delete: "page.memory.deleteAccepted",
};

/** Which copy key each accepted verb's "no commit" sentence uses. */
const NOT_COMMITTED: Readonly<Record<MemoryWriteKind, MemoryCopyKey>> = {
  save: "page.memory.saveNotCommitted",
  delete: "page.memory.deleteNotCommitted",
};

/**
 * The retry prop for an error block, carried only when a verb exists.
 *
 * Written as a spread rather than `onRetry={retry}` because the shells compile
 * this package with different settings: one of them turns on
 * `exactOptionalPropertyTypes`, where passing an explicit `undefined` for an
 * optional prop is a type error even though the prop is absent at runtime. The
 * spread says the same thing under both settings -- no verb, no property -- and
 * it keeps a host with no re-read from being handed a button that would do
 * nothing.
 *
 * @param retry the injected verb, or `undefined` when the host has none
 * @returns an object carrying the prop only when the verb exists
 */
function retryProp(retry: (() => void) | undefined): { readonly onRetry?: () => void } {
  return retry === undefined ? {} : { onRetry: retry };
}

/**
 * Draw the block that explains a lost link.
 *
 * @param reason the host's or engine's own sentence, or `null`
 * @param t the injected translator
 * @returns the block
 */
function disconnectedBlock(reason: string | null, t: MemoryTranslator): ReactElement {
  return (
    <Alert
      tone="warning"
      title={t("page.memory.disconnectedTitle")}
      data-testid="memory-disconnected"
    >
      <p className="hz-memory__engine-text">{t("page.memory.disconnectedBody")}</p>
      {reason === null ? null : <p className="hz-memory__engine-text">{reason}</p>}
    </Alert>
  );
}

/**
 * Draw the block that says a stale reading was cleared.
 *
 * @param reason why the readings may not be drawn
 * @param t the injected translator
 * @returns the block
 */
function clearedBlock(reason: MemoryClearReason, t: MemoryTranslator): ReactElement {
  return (
    <EmptyState
      icon="lock"
      title={t(CLEARED_TITLES[reason])}
      description={t("page.memory.clearedBody")}
      data-testid="memory-cleared"
    />
  );
}

/**
 * Draw the block that asks for an agent.
 *
 * @param t the injected translator
 * @returns the block
 */
function noAgentBlock(t: MemoryTranslator): ReactElement {
  return (
    <EmptyState
      icon="file"
      title={t("page.memory.noAgentTitle")}
      description={t("page.memory.noAgentDescription")}
      data-testid="memory-no-agent"
    />
  );
}

/**
 * Draw one folder entry.
 *
 * A row is a real button when the host injected a selection verb, and a static
 * row otherwise: a row that cannot be opened must not be a control that does
 * nothing.
 *
 * @param entry the entry
 * @param selected whether the reader currently shows this path
 * @param open the host's selection verb, or `undefined`
 * @param t the injected translator
 * @returns the list item
 */
function fileRow(
  entry: MemoryFileEntry,
  selected: boolean,
  open: ((path: string) => void) | undefined,
  t: MemoryTranslator,
): ReactElement {
  const content = (
    <>
      <span className="hz-memory__file-path">{entry.path}</span>
      <span className="hz-memory__file-meta">
        <span>{memorySizeText(entry.sizeBytes)}</span>
        {entry.isSystem ? <Tag text={t("page.memory.systemTag")} tone="accent" /> : null}
      </span>
      {entry.description === null ? null : (
        <span className="hz-memory__file-description">{entry.description}</span>
      )}
    </>
  );

  return (
    <li key={entry.path}>
      {open === undefined ? (
        <div
          className="hz-memory__file hz-memory__file--static"
          data-testid="memory-file-row"
          data-path={entry.path}
          data-selected={selected ? "true" : undefined}
        >
          {content}
        </div>
      ) : (
        <button
          type="button"
          className="hz-memory__file"
          aria-pressed={selected}
          onClick={() => {
            open(entry.path);
          }}
          data-testid="memory-file-row"
          data-path={entry.path}
        >
          {content}
        </button>
      )}
    </li>
  );
}

/**
 * Draw a completed listing, or the sentence that explains why it is empty.
 *
 * @param reading the listing
 * @param actions the injected read verbs, or `undefined`
 * @param selectedPath the path the reader shows, or `null`
 * @param t the injected translator
 * @returns the listing body
 */
function listReading(
  reading: MemoryListReading,
  actions: MemoryReadActions | undefined,
  selectedPath: string | null,
  t: MemoryTranslator,
): ReactElement {
  if (reading.entries.length === 0) {
    // "Empty" and "the store does not exist" are different facts, and the
    // engine's own flags are the only way to tell them apart.
    const empty =
      reading.memfsEnabled === false
        ? {
            title: "page.memory.memfsOffTitle" as const,
            description: "page.memory.memfsOffDescription" as const,
          }
        : reading.memfsInitialized === false
          ? {
              title: "page.memory.memfsUninitializedTitle" as const,
              description: "page.memory.memfsUninitializedDescription" as const,
            }
          : {
              title: "page.memory.emptyTitle" as const,
              description: "page.memory.emptyDescription" as const,
            };

    return (
      <EmptyState
        icon="file"
        title={t(empty.title)}
        description={t(empty.description)}
        data-testid="memory-list-empty"
      />
    );
  }

  return (
    <>
      <ul className="hz-memory__file-rows" data-testid="memory-list">
        {reading.entries.map((entry) =>
          fileRow(entry, entry.path === selectedPath, actions?.openFile, t),
        )}
      </ul>
      {reading.done ? null : (
        <Alert tone="info" data-testid="memory-list-partial">
          <p className="hz-memory__engine-text">{t("page.memory.listPartial")}</p>
        </Alert>
      )}
      {reading.total === null ? null : (
        <p className="hz-memory__working" data-testid="memory-list-total">
          {t("page.memory.totalLabel")} <span>{reading.total}</span>
        </p>
      )}
    </>
  );
}

/**
 * Draw the folder column.
 *
 * @param state the list state
 * @param actions the injected read verbs, or `undefined`
 * @param selectedPath the path the reader shows, or `null`
 * @param t the injected translator
 * @returns the column
 */
function listSection(
  state: MemoryListState,
  actions: MemoryReadActions | undefined,
  selectedPath: string | null,
  t: MemoryTranslator,
): ReactElement {
  return (
    <section
      className="hz-memory__files"
      aria-label={t("page.memory.filesTitle")}
      data-testid="memory-files"
    >
      <h2 className="hz-memory__section-title">{t("page.memory.filesTitle")}</h2>
      {state.kind === "idle" ? (
        <p className="hz-memory__working" data-testid="memory-list-idle">
          {t("page.memory.listIdle")}
        </p>
      ) : state.kind === "loading" ? (
        <div data-testid="memory-list-loading">
          <Skeleton count={4} />
          <p className="hz-memory__working" role="status">
            {t("page.memory.loading")}
          </p>
        </div>
      ) : state.kind === "error" ? (
        <ErrorState
          title={memoryFailureTitle(state.failure, "page.memory.loadFailed", t)}
          detail={memoryFailureDetail(state.failure, t)}
          {...retryProp(actions?.reloadList)}
          data-testid="memory-list-error"
        />
      ) : (
        listReading(state.reading, actions, selectedPath, t)
      )}
    </section>
  );
}

/**
 * Draw the second confirmation for one dangerous verb.
 *
 * @param kind the verb being confirmed
 * @param path the file it would act on
 * @param controller the editing controller
 * @param t the injected translator
 * @returns the confirmation block
 */
function confirmBlock(
  kind: MemoryWriteKind,
  path: string,
  controller: MemoryActionsController,
  t: MemoryTranslator,
): ReactElement {
  const deleting = kind === "delete";

  return (
    <div
      className="hz-memory__confirm"
      role="group"
      aria-label={t(CONFIRM_TITLES[kind])}
      data-testid={deleting ? "memory-confirm-delete" : "memory-confirm-write"}
    >
      <p className="hz-memory__confirm-title">{t(CONFIRM_TITLES[kind])}</p>
      <p className="hz-memory__confirm-body">{t(CONFIRM_BODIES[kind])}</p>
      <p className="hz-memory__confirm-path">{path}</p>
      <div className="hz-memory__confirm-actions">
        <Button
          size="sm"
          variant="secondary"
          onClick={controller.keep}
          data-testid="memory-confirm-keep"
        >
          {t(CONFIRM_KEEPS[kind])}
        </Button>
        <Button
          size="sm"
          variant={deleting ? "danger" : "primary"}
          onClick={controller.confirm}
          data-testid="memory-confirm-action"
        >
          {t(CONFIRM_ACTIONS[kind])}
        </Button>
      </div>
    </div>
  );
}

/**
 * Draw the editing controls, the open confirmation, or the request in flight.
 *
 * The three are exclusive: while a confirmation is open it replaces the
 * controls it belongs to, so the action cannot be armed a second time, and
 * while a request runs it replaces them again, so it cannot be sent again.
 *
 * @param path the file the controls would act on
 * @param controller the editing controller
 * @param t the injected translator
 * @returns the controls, or `null` when the page is read-only
 */
function writeControls(
  path: string,
  controller: MemoryActionsController,
  t: MemoryTranslator,
): ReactElement | null {
  if (!controller.editable) {
    return null;
  }

  if (controller.busy !== null) {
    return (
      <p className="hz-memory__working" role="status" data-testid="memory-working">
        {t("page.memory.working")}
      </p>
    );
  }

  if (controller.armed !== null) {
    return confirmBlock(controller.armed, path, controller, t);
  }

  return (
    <div className="hz-memory__write" data-testid="memory-write">
      <Button
        size="sm"
        disabled={!controller.dirty}
        onClick={() => {
          controller.arm("save");
        }}
        data-testid="memory-save"
      >
        {t("page.memory.save")}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={!controller.dirty}
        onClick={controller.discard}
        data-testid="memory-discard"
      >
        {t("page.memory.discard")}
      </Button>
      <Button
        size="sm"
        variant="danger"
        iconLeft="delete"
        onClick={() => {
          controller.arm("delete");
        }}
        data-testid="memory-delete"
      >
        {t("page.memory.delete")}
      </Button>
    </div>
  );
}

/**
 * Draw the truncation warning.
 *
 * @param file the read that was capped
 * @param t the injected translator
 * @returns the warning
 */
function truncatedBlock(file: MemoryFileContent, t: MemoryTranslator): ReactElement {
  return (
    <Alert
      tone="warning"
      title={t("page.memory.truncatedTitle")}
      data-testid="memory-file-truncated"
    >
      <p className="hz-memory__engine-text">{t("page.memory.truncatedBody")}</p>
      {file.returnedChars === null ? null : (
        <p className="hz-memory__working">
          {t("page.memory.returnedLabel")} <span>{file.returnedChars}</span>
          {file.sizeBytes === null ? null : <span> / {memorySizeText(file.sizeBytes)}</span>}
        </p>
      )}
    </Alert>
  );
}

/**
 * Draw one file's read.
 *
 * @param file the read
 * @param controller the editing controller
 * @param t the injected translator
 * @returns the reader body
 */
function fileBody(
  file: MemoryFileContent,
  controller: MemoryActionsController,
  t: MemoryTranslator,
): ReactElement {
  const binary = file.encoding === "base64";

  return (
    <>
      <div className="hz-memory__file-meta">
        {file.sizeBytes === null ? null : (
          <span data-testid="memory-file-size">{memorySizeText(file.sizeBytes)}</span>
        )}
        {binary ? <Tag text="base64" tone="neutral" /> : null}
      </div>
      {file.truncated ? truncatedBlock(file, t) : null}
      {binary ? (
        <Alert tone="info" data-testid="memory-file-binary">
          <p className="hz-memory__engine-text">{t("page.memory.binaryNote")}</p>
        </Alert>
      ) : controller.editable && controller.draft !== null ? (
        <textarea
          className="hz-memory__editor"
          aria-label={t("page.memory.editLabel")}
          spellCheck={false}
          value={controller.draft}
          onChange={(event) => {
            controller.edit(event.currentTarget.value);
          }}
          data-testid="memory-file-editor"
        />
      ) : file.content === "" ? (
        <EmptyState
          icon="file"
          title={t("page.memory.fileEmpty")}
          data-testid="memory-file-empty"
        />
      ) : (
        <pre className="hz-memory__content" data-testid="memory-file-content">
          {file.content}
        </pre>
      )}
      {writeControls(file.path, controller, t)}
    </>
  );
}

/**
 * Draw the file's commit history.
 *
 * When the answered read states that the engine had older commits than the ones
 * returned, the section leads with a notice; `loading` and `error` have no
 * answered read to state that, so they never draw it. The commit rows
 * themselves are drawn unchanged.
 *
 * @param state the history state; `idle` is never passed because the section is
 *   not drawn at all when the host injected no history verb
 * @param actions the injected read verbs, or `undefined`
 * @param versions the version selection, whose readers decide whether a row is
 *   an entry point to a version or only a line of the list
 * @param copy the version panel's sentences, which name a selectable row
 * @param t the injected translator
 * @returns the history section
 */
function historySection(
  state: MemoryHistoryState,
  actions: MemoryReadActions | undefined,
  versions: MemoryVersionController,
  copy: MemoryVersionCopy,
  t: MemoryTranslator,
): ReactElement {
  const truncated = state.kind === "ready" || state.kind === "empty" ? state.truncated : false;

  return (
    <section
      className="hz-memory__history"
      aria-label={t("page.memory.historyTitle")}
      data-testid="memory-history"
    >
      <h3 className="hz-memory__section-title">{t("page.memory.historyTitle")}</h3>
      {truncated ? (
        <Alert
          tone="warning"
          title={t("page.memory.historyTruncatedTitle")}
          data-testid="memory-history-truncated"
        >
          <p className="hz-memory__engine-text">{t("page.memory.historyTruncatedBody")}</p>
        </Alert>
      ) : null}
      {state.kind === "loading" ? (
        <div data-testid="memory-history-loading">
          <Skeleton count={2} />
          <p className="hz-memory__working" role="status">
            {t("page.memory.historyLoading")}
          </p>
        </div>
      ) : state.kind === "error" ? (
        <ErrorState
          title={memoryFailureTitle(state.failure, "page.memory.historyFailed", t)}
          detail={memoryFailureDetail(state.failure, t)}
          {...retryProp(actions?.reloadHistory)}
          data-testid="memory-history-error"
        />
      ) : state.kind === "empty" ? (
        <p className="hz-memory__working" data-testid="memory-history-empty">
          {t("page.memory.historyEmpty")}
        </p>
      ) : state.kind === "ready" ? (
        <ul className="hz-memory__commits" data-testid="memory-history-list">
          {state.commits.map((commit) => {
            const chosen = versions.selected === commit.sha;
            const facts = (
              <>
                <code className="hz-memory__commit-sha">{memoryShortSha(commit.sha)}</code>
                <span className="hz-memory__commit-message">{commit.message}</span>
                <span className="hz-memory__commit-meta">
                  {commit.timestamp}
                  {commit.authorName === null
                    ? ""
                    : ` ${t("page.memory.commitBy")} ${commit.authorName}`}
                </span>
              </>
            );

            return (
              <li
                className="hz-memory__commit"
                key={commit.sha}
                data-selected={chosen ? "true" : undefined}
              >
                {versions.canSelect ? (
                  <button
                    type="button"
                    className="hz-memory__commit-button"
                    aria-pressed={chosen}
                    aria-label={`${copy.historySelect} ${memoryShortSha(commit.sha)}`}
                    onClick={() => {
                      versions.select(commit.sha);
                    }}
                    data-testid="memory-history-commit"
                  >
                    {facts}
                  </button>
                ) : (
                  facts
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * Draw the reader column.
 *
 * @param file the reader state
 * @param history the selected file's history state
 * @param controller the editing controller
 * @param actions the injected read verbs, or `undefined`
 * @param versions the version selection and its readers
 * @param copy the version panel's sentences
 * @param t the injected translator
 * @returns the column
 */
function readerSection(
  file: MemoryFileState,
  history: MemoryHistoryState,
  controller: MemoryActionsController,
  actions: MemoryReadActions | undefined,
  versions: MemoryVersionController,
  copy: MemoryVersionCopy,
  t: MemoryTranslator,
): ReactElement {
  const heading =
    file.kind === "ready"
      ? file.file.path
      : file.kind === "loading" || file.kind === "missing"
        ? file.path
        : t("page.memory.fileTitle");

  return (
    <section
      className="hz-memory__reader"
      aria-label={t("page.memory.fileTitle")}
      data-testid="memory-reader"
    >
      <h2 className="hz-memory__section-title">{heading}</h2>
      {file.kind === "idle" ? (
        <p className="hz-memory__working" data-testid="memory-file-prompt">
          {t("page.memory.selectPrompt")}
        </p>
      ) : file.kind === "loading" ? (
        <div data-testid="memory-file-loading">
          <Skeleton count={4} />
          <p className="hz-memory__working" role="status">
            {t("page.memory.fileLoading")}
          </p>
        </div>
      ) : file.kind === "missing" ? (
        <EmptyState
          icon="file"
          title={t("page.memory.fileMissing")}
          description={file.path}
          data-testid="memory-file-missing"
        />
      ) : file.kind === "error" ? (
        <ErrorState
          title={memoryFailureTitle(file.failure, "page.memory.fileFailed", t)}
          detail={memoryFailureDetail(file.failure, t)}
          {...retryProp(actions?.reloadFile)}
          data-testid="memory-file-error"
        />
      ) : (
        <>
          {fileBody(file.file, controller, t)}
          {history.kind === "idle" ? null : historySection(history, actions, versions, copy, t)}
          {history.kind === "idle" ? null : (
            <MemoryVersionPanel controller={versions} t={t} copy={copy} />
          )}
        </>
      )}
    </section>
  );
}

/**
 * Draw a notice the last request left behind.
 *
 * The engine's own sentence is relayed untouched; what the request reported
 * about committing is a separate line, because "accepted" and "committed" are
 * two facts and merging them is how a failed commit becomes invisible.
 *
 * @param notice the notice
 * @param controller the editing controller
 * @param t the injected translator
 * @returns the notice
 */
function noticeBlock(
  notice: MemoryNotice,
  controller: MemoryActionsController,
  t: MemoryTranslator,
): ReactElement {
  if (notice.kind === "action-failed") {
    return (
      <Alert
        tone="danger"
        title={t("page.memory.actionFailed")}
        onDismiss={controller.dismissNotice}
        data-testid="memory-notice-error"
      >
        <p className="hz-memory__engine-text">{memoryFailureDetail(notice.failure, t)}</p>
        <p className="hz-memory__confirm-path">{notice.path}</p>
      </Alert>
    );
  }

  const kind: MemoryWriteKind = notice.kind === "save-accepted" ? "save" : "delete";

  return (
    <Alert
      tone="success"
      title={t(ACCEPTED_TITLES[kind])}
      onDismiss={controller.dismissNotice}
      data-testid="memory-notice-success"
    >
      {notice.committed ? (
        notice.commitSha === null ? (
          <p className="hz-memory__engine-text">{t("page.memory.committedUnreported")}</p>
        ) : (
          <p className="hz-memory__working">
            {t("page.memory.committedLabel")}{" "}
            <code className="hz-memory__commit-sha">{memoryShortSha(notice.commitSha)}</code>
          </p>
        )
      ) : (
        <p className="hz-memory__engine-text">{t(NOT_COMMITTED[kind])}</p>
      )}
    </Alert>
  );
}

/**
 * Render the memory page body.
 *
 * @param props the host injection
 * @returns the page body
 */
export function MemoryPage({ injection }: MemoryPageProps): ReactElement {
  ensureMemoryPageStyles();

  const t = injection.t;
  const locale = useLocale();
  const controller = useMemoryActions(injection);
  const lifecycle = useMemoryLifecycle({
    scope: injection.scope,
    actions: injection.lifecycle,
    ...(injection.actions?.reloadList === undefined
      ? {}
      : { reload: injection.actions.reloadList }),
  });
  const lifecycleFacts = memoryLifecycleFactsOf(
    lifecycle.outcome,
    injection.lifecycleFacts ?? null,
  );
  const lifecycleState =
    memoryLifecycleStateOfOutcome(lifecycle.outcome) ??
    memoryLifecycleStateOf({
      scope: injection.scope,
      link: injection.link,
      readings: injection.readings,
      list: injection.readings.list,
      facts: lifecycleFacts,
    });
  const block: MemoryBlock = memoryBlockOf(injection.scope, injection.link, injection.readings);
  const graphState = memoryGraphStateOf(injection.readings.list);
  const selectedPath = memoryFileSelectionOf(injection.readings.file);
  // The version panel's sentences are catalogue keys, so a shell that passes no
  // `versionCopy` still reads them in its own locale.
  const versionCopy = resolveMemoryVersionCopy(injection.versionCopy, locale);
  const versions = useMemoryVersions({
    scope: injection.scope,
    path: selectedPath,
    reader: injection.versions,
  });
  const reloadList = injection.actions?.reloadList;
  const working = controller.busy !== null;

  return (
    <PageSurface scroll="surface">
      <div className="hz-memory" data-testid="memory-page">
        <header className="hz-memory__toolbar">
          {injection.scope.agentId === "" ? null : (
            <p className="hz-memory__scope" data-testid="memory-scope">
              {t("page.memory.agentLabel")}
              <span className="hz-memory__agent-id">{injection.scope.agentId}</span>
            </p>
          )}
          <div className="hz-memory__controls">
            {injection.writes === undefined ? (
              <Tag text={t("page.memory.readOnly")} tone="neutral" data-testid="memory-readonly" />
            ) : null}
            {reloadList === undefined ? null : (
              <Button
                variant="secondary"
                size="sm"
                iconLeft="refresh"
                loading={injection.readings.list.kind === "loading"}
                disabled={block.kind !== "ready" || working}
                onClick={reloadList}
                data-testid="memory-refresh"
              >
                {t("page.memory.refresh")}
              </Button>
            )}
          </div>
        </header>

        {controller.notice === null ? null : noticeBlock(controller.notice, controller, t)}

        {block.kind === "ready" ? (
          <MemoryGraphPanel
            state={graphState}
            actions={injection.actions}
            agentId={injection.scope.agentId}
            t={t}
          />
        ) : null}

        <MemoryLifecyclePanel
          injection={injection}
          controller={lifecycle}
          state={lifecycleState}
          facts={lifecycleFacts}
        />

        {block.kind === "disconnected" ? (
          disconnectedBlock(block.reason, t)
        ) : block.kind === "no-agent" ? (
          noAgentBlock(t)
        ) : block.kind === "cleared" ? (
          clearedBlock(block.reason, t)
        ) : (
          <div className="hz-memory__layout" data-testid="memory-layout">
            {listSection(injection.readings.list, injection.actions, selectedPath, t)}
            {readerSection(
              injection.readings.file,
              injection.readings.history,
              controller,
              injection.actions,
              versions,
              versionCopy,
              t,
            )}
          </div>
        )}
      </div>
    </PageSurface>
  );
}
