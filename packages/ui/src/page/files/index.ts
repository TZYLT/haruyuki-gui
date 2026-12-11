/**
 * Public surface of the shared file tree.
 *
 * A shell that draws the project or memory tree imports the store, the view, the
 * copy and the stylesheet from here rather than reaching into one file. The module
 * registers no page and owns no page id: the narrow card and the middle-area page
 * are wired by the shells that own their frames, and both are handed the same
 * store instance so an expansion or a selection made in one is what the other
 * draws.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the shared file tree in diagnostics. */
export const FILES_PAGE_LAYER = "page/files" as const;

export {
  createFilesTreeStore,
  FILES_SOURCE_IDS,
  FILES_TREE_ROOT,
  filesAncestorPathsOf,
  filesLeafNameOf,
  filesNodeNoticeOf,
  filesNodeOf,
  filesParentPathOf,
  isFilesPathExpanded,
  normalizeFilesTreePath,
  type FilesChildrenRequest,
  type FilesEntryType,
  type FilesNodeNotice,
  type FilesNodeState,
  type FilesRevealResult,
  type FilesSourceId,
  type FilesTreeEntry,
  type FilesTreeFailure,
  type FilesTreeFailureKind,
  type FilesTreeHolding,
  type FilesTreeLoad,
  type FilesTreeReading,
  type FilesTreeSource,
  type FilesTreeSources,
  type FilesTreeState,
  type FilesTreeStore,
  type FilesTreeStoreOptions,
} from "./store.js";

export {
  createFilesTranslator,
  DEFAULT_FILES_COPY,
  FILES_COPY_KEYS,
  fillFilesCopy,
  filesNoticeCopyOf,
  type FilesCopyKey,
  type FilesNoticeCopy,
  type FilesTranslator,
} from "./copy.js";

export { useFilesTree } from "./use-files-tree.js";

export { FilesTreeView, type FilesTreeViewDensity, type FilesTreeViewProps } from "./tree-view.js";

export { ensureFilesStyles, FILES_CSS, FILES_STYLE_ELEMENT_ID } from "./styles.js";
