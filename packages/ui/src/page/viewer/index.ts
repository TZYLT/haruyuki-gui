/**
 * Public surface of the project file viewer body.
 *
 * A shell that wires the viewer imports the body, its props, the reader port,
 * the failure vocabulary, the copy package and the stylesheet from here rather
 * than reaching into one file. The module is deliberately not part of the page
 * contract's shared export list and does not register a page definition: this
 * directory owns the body, while the host wiring packages own the registration
 * and the page's tab title.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the project file viewer in diagnostics. */
export const VIEWER_PAGE_LAYER = "page/viewer" as const;

export { ViewerPage } from "./viewer-page.js";

export {
  DEFAULT_VIEWER_COPY,
  VIEWER_COPY_KEYS,
  createViewerTranslator,
  resolveViewerCopy,
  type ViewerCopy,
  type ViewerCopyKey,
  type ViewerCopyOverrides,
  type ViewerTranslator,
} from "./copy.js";

export {
  viewerContentKindOf,
  viewerDataUrlOf,
  viewerExtensionOf,
  viewerFailureBodyOf,
  viewerFailureTitleOf,
  viewerFileNameOf,
  viewerLanguageOf,
  viewerStateOf,
} from "./viewer-state.js";

export {
  useViewerFile,
  type ViewerFileController,
  type ViewerFileHookInput,
} from "./use-viewer-file.js";

export { VIEWER_PAGE_CSS, VIEWER_PAGE_STYLE_ELEMENT_ID, ensureViewerPageStyles } from "./styles.js";

export type {
  ViewerContentKind,
  ViewerFailure,
  ViewerFailureKind,
  ViewerFileContent,
  ViewerFileReader,
  ViewerFileState,
  ViewerPageProps,
  ViewerReadResult,
} from "./types.js";
