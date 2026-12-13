/**
 * The shared file tree view: rows for one snapshot, read at one of two densities.
 *
 * What it draws and what it does not
 *   It draws the store's snapshot -- the source switch, the rows of every open
 *   folder, and one explanation for a folder that has nothing to list. It decides
 *   nothing: expanding, selecting, retrying and switching sources are calls back
 *   into the store, and the sentences come from the injected translator. That
 *   split is what lets the narrow card and the middle-area page share one store
 *   and one tree while each frames it differently.
 *
 * Why a directory row selects and opens on one click
 *   A tree is read to find a path, so a click that only opened a folder would make
 *   the reader click twice for the directory they wanted. The row therefore
 *   selects the folder and opens it; a file row selects only itself. A second click
 *   on an open folder closes it, through {@link FilesTreeStore.toggle}.
 *
 * Why children are read when a folder opens
 *   The tree is lazy, so `toggle` is the read. This component never issues a read
 *   of its own except the root's first one, which is what keeps a large project
 *   from being walked on mount.
 *
 * Why the explanation lives inside the folder's group
 *   Empty, partly readable, unconfirmed, permission, truncated and failed all
 *   describe one folder. Drawing them as a row would make them look like entries,
 *   and drawing one notice at the top of the tree would attach a folder's state to
 *   the whole tree. Inside the group the notice belongs to exactly the folder the
 *   reader just opened, and the retry control it may carry retries that folder.
 *
 * Accessibility
 *   The list is a `tree`, every row a `treeitem` with its level, and a folder
 *   reports `aria-expanded`. Rows are native buttons, so Tab reaches them and Enter
 *   or Space runs them. The explanation is a `note`, not an alert: it is a fact
 *   about the folder, and the retry that fixes a failure is the next thing the
 *   reader reaches.
 */

import { useEffect, type ReactElement, type ReactNode } from "react";

import {
  createFilesTranslator,
  fillFilesCopy,
  filesNoticeCopyOf,
  type FilesTranslator,
} from "./copy.js";
import {
  FILES_SOURCE_IDS,
  FILES_TREE_ROOT,
  filesNodeNoticeOf,
  filesNodeOf,
  isFilesPathExpanded,
  type FilesTreeEntry,
  type FilesTreeState,
  type FilesTreeStore,
} from "./store.js";
import { ensureFilesStyles } from "./styles.js";
import { useFilesTree } from "./use-files-tree.js";

/** How tightly the same tree is spaced. */
export type FilesTreeViewDensity = "compact" | "comfortable";

/** What a tree view needs from its host. */
export interface FilesTreeViewProps {
  /** The shared store; both surfaces pass the same instance. */
  readonly store: FilesTreeStore;
  /** The words for the states; defaults to this module's English copy. */
  readonly translate?: FilesTranslator;
  /** Space per row; both densities draw the same rows. */
  readonly density?: FilesTreeViewDensity;
  /** Run only for a file row, after the selection has been committed. */
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * The tree.
 *
 * @param props the store, the words and the density
 * @returns the source switch and the folder tree
 */
export function FilesTreeView({
  store,
  translate = createFilesTranslator(),
  density = "comfortable",
  onOpenFile,
  className,
  "data-testid": testId,
}: FilesTreeViewProps): ReactElement {
  ensureFilesStyles();

  const state = useFilesTree(store);

  useEffect(() => {
    void store.load(FILES_TREE_ROOT);
  }, [store, state.source]);

  const classes =
    className === undefined
      ? `hz-files hz-files-${density}`
      : `hz-files hz-files-${density} ${className}`;

  return (
    <div className={classes} data-testid={testId ?? "files-tree"}>
      <div className="hz-files-sources">
        {FILES_SOURCE_IDS.map((id) => (
          <button
            key={id}
            type="button"
            className="hz-files-source"
            aria-pressed={state.source === id}
            data-testid={`files-source-${id}`}
            onClick={() => {
              store.setSource(id);
            }}
          >
            {id === "project"
              ? translate("page.files.sourceProject")
              : translate("page.files.sourceMemory")}
          </button>
        ))}
      </div>
      <div className="hz-files-tree" role="tree" aria-label={translate("page.files.treeLabel")}>
        {/* A group even at the root: the explanation a level may draw is not a
            tree item, and a tree's children are items or groups. */}
        <div className="hz-files-group" role="group">
          {renderContents(state, store, translate, FILES_TREE_ROOT, 1, onOpenFile)}
        </div>
      </div>
    </div>
  );
}

/** The rows and the explanation for one directory level. */
function renderContents(
  state: FilesTreeState,
  store: FilesTreeStore,
  translate: FilesTranslator,
  directory: string,
  level: number,
  onOpenFile: FilesTreeViewProps["onOpenFile"],
): ReactNode {
  const node = filesNodeOf(state, directory);
  const notice = filesNodeNoticeOf(node);
  const copy = filesNoticeCopyOf(notice);

  // A notice that states a number says which: the count comes from the state, and
  // the sentence's placeholder is the catalogue's own grammar.
  const description =
    copy === null || copy.description === null
      ? null
      : fillFilesCopy(
          translate(copy.description),
          copy.count === null ? {} : { count: copy.count },
        );

  const block =
    copy === null ? null : (
      <div
        className="hz-files-notice"
        role="note"
        data-testid={`files-notice-${directory === FILES_TREE_ROOT ? "root" : directory}`}
      >
        <p className="hz-files-notice-title">{translate(copy.title)}</p>
        {description === null ? null : <p className="hz-files-notice-body">{description}</p>}
        {copy.retry ? (
          <button
            type="button"
            className="hz-files-retry"
            data-testid={`files-retry-${directory === FILES_TREE_ROOT ? "root" : directory}`}
            onClick={() => {
              void store.retry(directory);
            }}
          >
            {translate("page.files.retry")}
          </button>
        ) : null}
      </div>
    );

  const rows =
    node.kind === "ready"
      ? node.entries.map((entry) =>
          renderRow(state, store, translate, directory, entry, level, onOpenFile),
        )
      : null;

  return (
    <>
      {block}
      {rows}
    </>
  );
}

/** One row, and its children when it is an open folder. */
function renderRow(
  state: FilesTreeState,
  store: FilesTreeStore,
  translate: FilesTranslator,
  directory: string,
  entry: FilesTreeEntry,
  level: number,
  onOpenFile: FilesTreeViewProps["onOpenFile"],
): ReactElement {
  const path = directory === FILES_TREE_ROOT ? entry.path : `${directory}/${entry.path}`;
  const name = entry.path;
  const isDirectory = entry.type === "dir";
  const open = isDirectory && isFilesPathExpanded(state, path);
  const selected = state.selected === path;

  return (
    <div
      key={path}
      className="hz-files-row"
      role="treeitem"
      aria-level={level}
      aria-selected={selected}
      {...(isDirectory ? { "aria-expanded": open } : {})}
      data-testid={`files-row-${path}`}
      data-kind={entry.type}
    >
      <button
        type="button"
        className="hz-files-row-button"
        data-testid={`files-row-button-${path}`}
        title={path}
        onClick={() => {
          store.select(path);
          if (isDirectory) void store.toggle(path);
          else onOpenFile?.(path);
        }}
      >
        <span className="hz-files-chevron" aria-hidden="true">
          {isDirectory ? (
            <svg viewBox="0 0 16 16">
              <path d="m6 3 5 5-5 5" />
            </svg>
          ) : null}
        </span>
        <svg className="hz-files-icon" viewBox="0 0 20 20" aria-hidden="true">
          {isDirectory ? (
            <path d="M2 5a1.5 1.5 0 0 1 1.5-1.5H8L10 6h6.5A1.5 1.5 0 0 1 18 7.5v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" />
          ) : (
            <path d="M4 3a1 1 0 0 1 1-1h6l5 5v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1ZM11 2v5h5M7 10h6M7 13h4" />
          )}
        </svg>
        <span className="hz-files-name">{name}</span>
      </button>
      {open ? (
        <div className="hz-files-group" role="group">
          {renderContents(state, store, translate, path, level + 1, onOpenFile)}
        </div>
      ) : null}
    </div>
  );
}
