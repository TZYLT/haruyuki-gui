/**
 * The middle-area file page: the shared tree at comfortable density, promoted
 * from the rail card and reading the same store the card reads.
 *
 * Why the page owns no store and no state of its own
 *   The store is the card's and the page's one shared value, keyed by the home and
 *   agent the window is showing. The page asks for that key the same way the card
 *   does, so whatever the reader expanded or selected in the rail is what the
 *   page draws the moment it appears -- including the file whose click opened it.
 *   A page that built its own store would open on the root every time and would
 *   disagree with the card the reader just left.
 *
 * Why the page can be opened with a path
 *   A host that can pass params (a link, a search hit, a deep link) may name the
 *   file this page should show. The page reveals that path in the shared store, so
 *   its ancestors open in both surfaces; a page opened without one simply shows
 *   the selection the shared store already had, which is what a card click leaves
 *   behind.
 *
 * Why "locate in tree" is here as well as on the card
 *   A reader on the page has the same need to get back to a path after collapsing
 *   folders, and the operation is the shared store's, so both surfaces offer it
 *   with the same words. Neither surface keeps a second copy of the answer.
 *
 * Why the page is single-instance
 *   A window shows one project tree and one memory tree; a second page for the
 *   same store would be two views of one value that the frame would then have to
 *   reconcile. The page therefore declares `allowMultiple: false`, and the frame's
 *   existing instance rules focus the open page instead of opening a copy -- the
 *   same rule a rail click relies on.
 */

import { useMemo, type ReactElement } from "react";
import {
  FILES_COPY_KEYS,
  FilesTreeView,
  createFilesTranslator,
  useFilesTree,
  useLocale,
  type DockPageDefinition,
  type FilesTranslator,
  type FilesTreeStore,
  type PageProps,
} from "@haruyuki/ui";

import { catalogueCopyOf } from "./copy-from-catalogue.js";
import {
  FILES_SURFACE_COPY_KEYS,
  createFilesSurfaceTranslator,
  type FilesSurfaceTranslator,
} from "./files-tree-copy.js";
import { useFilesReveal } from "./files-tree-reveal.js";
import {
  FILES_PAGE_ID,
  filesTreePortsForScope,
  filesTreeScopeKeyOf,
  filesTreeStoreFor,
} from "./files-tree-scope.js";
import { VIEWER_PAGE_ID } from "./page-ids.js";
import { activeWorkspaceAgentHome, activeWorkspaceAgentId } from "./stores.js";

/** What the page body needs; a test can hand it a literal store. */
export interface FilesPageBodyProps {
  /** The shared store the card reads too. */
  readonly store: FilesTreeStore;
  /** The shared tree's copy; omitted for its English defaults. */
  readonly translate?: FilesTranslator;
  /** The sentences this page adds; omitted for the English defaults. */
  readonly copy?: FilesSurfaceTranslator;
  /** A path to show, from the page's params; omitted shows the shared selection. */
  readonly revealPath?: string | null;
  readonly revealSource?: "memory" | "project" | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
}

/**
 * The page's content.
 *
 * @param props the shared store, the copy and the path the page was opened for
 * @returns the file tree at comfortable density
 */
export function FilesPageBody(props: FilesPageBodyProps): ReactElement {
  const translate = useMemo(() => props.translate ?? createFilesTranslator(), [props.translate]);
  const copy = useMemo(() => props.copy ?? createFilesSurfaceTranslator(), [props.copy]);

  const state = useFilesTree(props.store);
  const target = props.revealPath ?? null;
  const reveal = useFilesReveal(props.store, target, props.revealSource);
  const selection = state.selected;
  const locateTarget = target ?? selection;

  return (
    <section
      className="hz-files-page"
      data-testid="files-page"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--ui-space-2)",
        padding: "var(--ui-space-3)",
        minHeight: 0,
      }}
    >
      <div
        className="hz-files-page__head"
        style={{ display: "flex", alignItems: "center", gap: "var(--ui-space-2)" }}
      >
        <span className="hz-files-page__title">{translate("page.files.treeLabel")}</span>
        <button
          type="button"
          className="hz-rail-card__refresh"
          data-testid="files-page-locate"
          disabled={locateTarget === null || locateTarget === ""}
          aria-label={copy("page.files.locate")}
          title={copy("page.files.locate")}
          onClick={() => {
            if (locateTarget !== null && locateTarget !== "") reveal.locate(locateTarget);
          }}
        >
          {"◎"}
        </button>
      </div>
      <div
        className="hz-files-page__selection"
        data-testid="files-page-selection"
        title={selection ?? undefined}
        style={{ color: "var(--ui-color-neutral-2)", fontSize: "var(--ui-font-size-1)" }}
      >
        {selection ?? copy("page.files.selectedNone")}
      </div>
      <div
        className="hz-files-page__tree"
        data-testid="files-page-tree-frame"
        style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto" }}
      >
        <FilesTreeView
          store={props.store}
          onOpenFile={props.onOpenFile}
          translate={translate}
          density="comfortable"
          data-testid="files-page-tree"
        />
      </div>
      {reveal.noticeKey === null ? null : (
        <div className="hz-files-notice" role="note" data-testid="files-page-locate-notice">
          <p className="hz-files-notice-title">{copy(reveal.noticeKey)}</p>
        </div>
      )}
    </section>
  );
}

/**
 * The page the frame mounts: it resolves the window's scope and the path the page
 * was opened with, then hands both to the body.
 *
 * @param props the frame's page props
 * @returns the page body over the shared store
 */
function DesktopFilesPage(props: PageProps): ReactElement {
  const locale = useLocale();
  const source = props.params["source"];
  const agentId = props.params["agentId"];
  const scope = {
    home: activeWorkspaceAgentHome(),
    agentId:
      source === "memory" && typeof agentId === "string" ? agentId : activeWorkspaceAgentId(),
  };
  const key = filesTreeScopeKeyOf(scope);
  // The rail card resolves the same ports for the same scope, so both surfaces
  // read one project tree and one memory listing rather than two roots.
  const ports = useMemo(() => filesTreePortsForScope(scope), [scope.home, scope.agentId]);
  const store = useMemo(() => filesTreeStoreFor(key, ports), [key, ports]);
  const translate = useMemo(
    () => createFilesTranslator(catalogueCopyOf(FILES_COPY_KEYS, locale)),
    [locale],
  );
  const copy = useMemo(
    () => createFilesSurfaceTranslator(catalogueCopyOf(FILES_SURFACE_COPY_KEYS, locale)),
    [locale],
  );
  const path = props.params["path"];
  const revealPath = typeof path === "string" ? path : null;

  return (
    <FilesPageBody
      store={store}
      translate={translate}
      copy={copy}
      revealPath={revealPath}
      revealSource={source === "memory" || source === "project" ? source : undefined}
      onOpenFile={(file) =>
        props.openPage(
          VIEWER_PAGE_ID,
          store.getSnapshot().source === "memory"
            ? { path: file, source: "memory", agentId: scope.agentId }
            : { path: file },
        )
      }
    />
  );
}

/**
 * The desktop's file page definition.
 *
 * The title reuses the catalogue's existing file-tree entry and the icon the icon
 * layer already publishes, so registering this page needs no new copy key. It is
 * a main-area page and single-instance: the frame's own placement and identity
 * rules then do the work a rail card's promotion relies on.
 */
export const desktopFilesPage: DockPageDefinition = {
  id: FILES_PAGE_ID,
  titleKey: "page.tree.title",
  icon: "file",
  component: DesktopFilesPage,
  zone: "main",
  minWidth: 480,
  allowMultiple: false,
};
