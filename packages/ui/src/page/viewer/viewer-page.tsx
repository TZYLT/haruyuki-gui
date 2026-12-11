/**
 * The project file viewer: one real file of the project, read from the host and
 * drawn in the reading surface.
 *
 * ## What this page is
 *
 * A body, not a page registration: a host mounts it for a path it already chose
 * and supplies the reader that can open that path. The page never touches a
 * transport: it asks the injected reader for the file, and the reader is the
 * host's, so the same body runs in the desktop shell and in the editor panel.
 *
 * ## What it draws, and what it refuses to guess
 *
 * Markdown is drawn by the renderer the conversation already uses, code by the
 * same highlighted figure, and an image only when the read carried base64 bytes
 * for it. Anything else is text, or -- for base64 bytes that are not an image --
 * a sentence saying the view does not draw binary files. The page does not sniff
 * a type from the first bytes and does not decode base64 itself: both would be a
 * second reading of the answer the host already classified.
 *
 * ## Why a failed open names the path and the kind
 *
 * A reader retries different failures differently: a missing path is a wrong
 * click, a permission refusal needs an account change, and a file over the size
 * limit needs a different tool. So the path is shown with the failure, the
 * heading is chosen by the kind, and the engine's own sentence is the detail.
 *
 * ## Why "locate in tree" is a callback
 *
 * The tree is the host's: this package does not know its store, its shape or
 * which pane draws it. The body passes the reported path to the callback the
 * host injected, and draws no action at all when the host injected none.
 */

import type { ReactElement } from "react";

import { Alert, Button, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import {
  MarkdownContent,
  codeFigure,
  ensureHighlightStyles,
  ensureMarkdownStyles,
} from "../message/markdown/index.js";
import { ensureMessageStyles } from "../message/styles.js";
import { PageSurface } from "../PageSurface.js";
import type { ViewerTranslator } from "./copy.js";
import { ensureViewerPageStyles } from "./styles.js";
import type {
  ViewerFailure,
  ViewerFileContent,
  ViewerFileState,
  ViewerPageProps,
} from "./types.js";
import { useViewerFile } from "./use-viewer-file.js";
import {
  viewerContentKindOf,
  viewerDataUrlOf,
  viewerFailureBodyOf,
  viewerFailureTitleOf,
  viewerFileNameOf,
  viewerLanguageOf,
} from "./viewer-state.js";

/**
 * Draw the content of one opened file.
 *
 * @param file the opened file
 * @param t the injected translator
 * @returns the content column
 */
function fileBody(file: ViewerFileContent, t: ViewerTranslator): ReactElement {
  const kind = viewerContentKindOf(file);
  const dataUrl = viewerDataUrlOf(file);

  return (
    <div className="hz-viewer__content" data-testid="viewer-file">
      {file.truncated ? (
        <Alert
          tone="warning"
          title={t("page.viewer.truncatedTitle")}
          data-testid="viewer-truncated"
        >
          <p className="hz-viewer__text">{t("page.viewer.truncatedBody")}</p>
        </Alert>
      ) : null}
      {kind === "markdown" ? (
        <div data-testid="viewer-markdown">
          <MarkdownContent source={file.content} />
        </div>
      ) : kind === "code" ? (
        <div data-testid="viewer-code">
          {codeFigure(file.content, viewerLanguageOf(file.path) ?? "", "viewer-code-figure", "")}
        </div>
      ) : kind === "image" && dataUrl !== null ? (
        <img
          className="hz-viewer__image"
          data-testid="viewer-image"
          src={dataUrl}
          alt={t("page.viewer.imageAlt")}
        />
      ) : kind === "binary" ? (
        <Alert tone="info" data-testid="viewer-binary">
          <p className="hz-viewer__text">{t("page.viewer.binaryNote")}</p>
        </Alert>
      ) : file.content === "" ? (
        <EmptyState
          icon="file"
          title={t("page.viewer.emptyFile")}
          data-testid="viewer-empty-file"
        />
      ) : (
        <pre className="hz-viewer__text" data-testid="viewer-text">
          {file.content}
        </pre>
      )}
    </div>
  );
}

/**
 * Draw a failed open: its heading, the engine's sentence, the path and a retry.
 *
 * @param path the path that was asked for
 * @param failure what the reader reported
 * @param t the injected translator
 * @param retry the verb that asks again
 * @returns the failure block
 */
function failureBody(
  path: string,
  failure: ViewerFailure,
  t: ViewerTranslator,
  retry: () => void,
): ReactElement {
  return (
    <div className="hz-viewer__failure" data-testid={`viewer-${failure.kind}`}>
      <ErrorState
        title={viewerFailureTitleOf(failure, t)}
        detail={viewerFailureBodyOf(failure, t)}
        onRetry={retry}
      />
      <p className="hz-viewer__failure-path" data-testid="viewer-failure-path">
        {t("page.viewer.pathLabel")} <code>{path}</code>
      </p>
    </div>
  );
}

/**
 * Draw the viewer's body for one state.
 *
 * @param state the open's state
 * @param t the injected translator
 * @param retry the verb that asks again
 * @returns the body
 */
function viewerBody(state: ViewerFileState, t: ViewerTranslator, retry: () => void): ReactElement {
  switch (state.kind) {
    case "idle":
      return (
        <EmptyState
          icon="file"
          title={t("page.viewer.emptyTitle")}
          description={t("page.viewer.emptyDescription")}
          data-testid="viewer-empty"
        />
      );
    case "unavailable":
      return (
        <EmptyState
          icon="warning"
          title={t("page.viewer.unavailableTitle")}
          description={t("page.viewer.unavailableDescription")}
          data-testid="viewer-unavailable"
        />
      );
    case "loading":
      return (
        <div data-testid="viewer-loading">
          <Skeleton count={5} />
          <p role="status">{t("page.viewer.loading")}</p>
        </div>
      );
    case "failed":
      return failureBody(state.path, state.failure, t, retry);
    case "ready":
      return fileBody(state.file, t);
  }
}

/**
 * Render the project file viewer.
 *
 * @param props the requested path, the reader, the locate callback and the copy
 * @returns the page body
 */
export function ViewerPage({ path, reader, onLocateInTree, t }: ViewerPageProps): ReactElement {
  ensureViewerPageStyles();
  ensureMarkdownStyles();
  ensureHighlightStyles();
  ensureMessageStyles();

  const controller = useViewerFile({ path, reader });
  const state = controller.state;
  // The host's answer is the authoritative spelling once it arrives; before
  // that, the path the page was asked to open is the best one it has.
  const nativePath = state.kind === "ready" ? state.file.path : path;
  const title = nativePath === null ? t("page.viewer.title") : viewerFileNameOf(nativePath);

  return (
    <PageSurface
      title={title}
      scroll="surface"
      {...(nativePath === null
        ? {}
        : {
            toolbar: (
              <div className="hz-viewer__toolbar">
                <p className="hz-viewer__path" data-testid="viewer-path">
                  <span className="hz-viewer__path-label">{t("page.viewer.pathLabel")}</span>
                  <code className="hz-viewer__native-path" data-testid="viewer-native-path">
                    {nativePath}
                  </code>
                </p>
                {onLocateInTree === undefined ? null : (
                  <Button
                    size="sm"
                    variant="secondary"
                    iconLeft="search"
                    onClick={() => {
                      onLocateInTree(nativePath);
                    }}
                    data-testid="viewer-locate"
                  >
                    {t("page.viewer.locateAction")}
                  </Button>
                )}
              </div>
            ),
          })}
    >
      <div className="hz-viewer" data-testid="viewer-page">
        {viewerBody(state, t, controller.retry)}
      </div>
    </PageSurface>
  );
}
