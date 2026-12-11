/**
 * The right rail's file tree card: the shared tree at compact density, one click
 * from a file to the page that shows it, and one way back to a path.
 *
 * What the card is, and what it is not
 *   It draws the project or memory tree through the same store and the same view
 *   the middle-area page uses; it decides no row, reads no file and keeps no
 *   snapshot of its own. The source switch, the lazy folders and the five
 *   explanations are the shared tree's, so the card cannot drift from the page.
 *
 * Why a click opens the page instead of a preview
 *   The narrow card is the navigation surface, and the page is where a tree is
 *   comfortable to read. A click on a file therefore selects it in the shared
 *   store and asks the host to show the page; because the store is shared, the
 *   page opens already expanded and selected on that file rather than needing the
 *   path passed to it. A folder click stays in the card -- expanding is what the
 *   click means there.
 *
 * Why the path is derived from the store rather than from the click target
 *   The rows are the shared view's own buttons, so the card cannot wrap each one.
 *   It reads the snapshot after the click instead: the view has already selected
 *   the row, and the row's parent folder says whether that row is a file. That is
 *   also why a folder click cannot open the page -- a folder is not a file.
 *
 * Why "locate" is a control as well as a property
 *   A path arrives from outside the card (the file a conversation is showing, a
 *   link that names a location), and revealing it opens its ancestors in the
 *   shared store so both surfaces show it. The same operation is offered as a
 *   button so a reader who collapsed the tree can get back to the path without
 *   reopening it by hand; the button reveals whatever the host named, or the
 *   current selection when the host named nothing.
 */

import { useMemo, type ReactElement } from "react";
import {
  FILES_COPY_KEYS,
  FilesTreeView,
  createFilesTranslator,
  useFilesTree,
  useFrameHost,
  useLocale,
  type FilesTranslator,
  type FilesTreeStore,
  type FilesTreeViewDensity,
} from "@haruyuki/ui";

import { catalogueCopyOf } from "./copy-from-catalogue.js";
import {
  FILES_SURFACE_COPY_KEYS,
  createFilesSurfaceTranslator,
  type FilesSurfaceTranslator,
} from "./files-tree-copy.js";
import { useFilesReveal } from "./files-tree-reveal.js";
import { filesTreeEntryTypeOf } from "./files-tree-source.js";
import {
  FILES_PAGE_ID,
  FILES_RAIL_CARD_ID,
  filesTreePortsForScope,
  filesTreeScopeKeyOf,
  filesTreeStoreFor,
} from "./files-tree-scope.js";
import { VIEWER_PAGE_ID } from "./page-ids.js";
import { activeWorkspaceAgentHome, activeWorkspaceAgentId } from "./stores.js";

/** What a host may hand the card; every field has a window default. */
export interface WorkspaceFilesCardProps {
  /** The shared store; omitted for the window's own scope. */
  readonly store?: FilesTreeStore;
  /** The agent the card describes; omitted for the window's active agent. */
  readonly agentId?: string | null;
  /** The home the card describes; omitted for the window's active home. */
  readonly home?: string | null;
  /** The shared tree's copy; omitted for its English defaults. */
  readonly translate?: FilesTranslator;
  /** The sentences this card adds; omitted for the English defaults. */
  readonly copy?: FilesSurfaceTranslator;
  /** Opens a page in the middle area; omitted leaves a file click selecting only. */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /** A path to locate, usually the file the window is showing. */
  readonly revealPath?: string | null;
  /** Space per row; the narrow card draws the compact density by default. */
  readonly density?: FilesTreeViewDensity;
}

/**
 * The card.
 *
 * @param props the store, the copy and the two verbs
 * @returns the narrow file tree
 */
export function WorkspaceFilesCard(props: WorkspaceFilesCardProps): ReactElement {
  const translate = useMemo(() => props.translate ?? createFilesTranslator(), [props.translate]);
  const copy = useMemo(() => props.copy ?? createFilesSurfaceTranslator(), [props.copy]);

  // A prop of `null` is a real answer -- "this window names no agent" -- so only
  // an omitted prop asks the window.
  const home = props.home === undefined ? activeWorkspaceAgentHome() : props.home;
  const agentId = props.agentId === undefined ? activeWorkspaceAgentId() : props.agentId;
  const key = filesTreeScopeKeyOf({ home, agentId });

  // The store is keyed by the pair, so the ports are resolved for that pair: the
  // project tree is rooted at this scope's own home rather than at one window-wide
  // root, which is what keeps two homes' trees apart.
  const ports = useMemo(() => filesTreePortsForScope({ home, agentId }), [home, agentId]);
  const store = useMemo(
    () => props.store ?? filesTreeStoreFor(key, ports),
    [props.store, key, ports],
  );
  const state = useFilesTree(store);

  const target = props.revealPath ?? null;
  const reveal = useFilesReveal(store, target);

  const selection = state.selected;
  const locateTarget = target ?? selection;

  /**
   * Open the page when the row the reader just picked is a file.
   *
   * Runs after the view's own click handler, so the store already names the row.
   */
  const openSelectedFile = (): void => {
    const snapshot = store.getSnapshot();
    const selected = snapshot.selected;

    if (selected === null) return;
    if (filesTreeEntryTypeOf(snapshot, selected) !== "file") return;

    // A click opens the file viewer, not the tree page: the tree is where the
    // reader picks a file, and the middle area is where they read it.
    props.openPage?.(VIEWER_PAGE_ID, { path: selected });
  };

  return (
    <div className="hz-rail-card__stack hz-rail-files" data-testid="workspace-rail-files">
      <div className="hz-rail-card__row">
        <span className="hz-rail-card__section-label">{translate("page.files.treeLabel")}</span>
        <button
          type="button"
          className="hz-rail-card__refresh"
          data-testid="rail-files-locate"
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
        className="hz-rail-card__muted"
        data-testid="rail-files-selection"
        title={selection ?? undefined}
      >
        {selection ?? copy("page.files.selectedNone")}
      </div>
      <div
        className="hz-rail-files__tree"
        data-testid="rail-files-tree-frame"
        style={{ maxHeight: "var(--hz-rail-files-tree-max-height, 320px)", overflowY: "auto" }}
        onClick={openSelectedFile}
      >
        <FilesTreeView
          store={store}
          translate={translate}
          density={props.density ?? "compact"}
          data-testid="rail-files-tree"
        />
      </div>
      {reveal.noticeKey === null ? null : (
        <div className="hz-files-notice" role="note" data-testid="rail-files-locate-notice">
          <p className="hz-files-notice-title">{copy(reveal.noticeKey)}</p>
        </div>
      )}
    </div>
  );
}

/**
 * The frame host, when this card is mounted inside one.
 *
 * The shipped rail always is; a shell that renders the rail slots on its own (the
 * window's own test harness does) is not. A missing host costs the card nothing: a
 * file click then selects the row, which is the same answer it gave before the
 * viewer existed, rather than taking the window down over a missing context.
 *
 * @returns the host, or `null` outside a frame
 */
function optionalFrameHost(): ReturnType<typeof useFrameHost> | null {
  try {
    return useFrameHost();
  } catch {
    return null;
  }
}

/**
 * The card as the rail mounts it: the locale's copy and the frame's open verb.
 *
 * The card itself is prop-driven so a test can draw it with literal copy and a spy.
 * In the shipped shell those two have to come from the window -- the catalogue for
 * the wording, the frame host for a promotion that carries params -- and neither is
 * reachable from the element factory, which runs outside the provider. This wrapper
 * is the one component inside it.
 *
 * @param props the card's own props, plus nothing it has to know about
 * @returns the card with the host's copy and open verb
 */
function FilesCardWithHost(
  props: Omit<WorkspaceFilesCardProps, "translate" | "copy" | "openPage">,
): ReactElement {
  const locale = useLocale();
  const host = optionalFrameHost();
  const translate = useMemo(
    () => createFilesTranslator(catalogueCopyOf(FILES_COPY_KEYS, locale)),
    [locale],
  );
  const copy = useMemo(
    () => createFilesSurfaceTranslator(catalogueCopyOf(FILES_SURFACE_COPY_KEYS, locale)),
    [locale],
  );

  return (
    <WorkspaceFilesCard
      {...props}
      translate={translate}
      copy={copy}
      {...(host === null
        ? {}
        : {
            openPage: (pageId: string, params?: Record<string, unknown>) => {
              host.openPage(pageId, params);
            },
          })}
    />
  );
}

/** The rail-card descriptor this shell registers for the file tree. */
export interface FilesRailCard {
  /** The card's id in the rail layout document; stable across builds. */
  readonly id: typeof FILES_RAIL_CARD_ID;
  readonly title: string;
  readonly content: ReactElement;
  /** The page the card's "open as page" control promotes it to. */
  readonly pageId: typeof FILES_PAGE_ID;
}

/**
 * Build the rail's file card.
 *
 * One factory rather than a bare element so the shell's registration is a single
 * call that names the card's id, its title and the page it promotes to; the id is
 * the page id, which is what lets the rail's existing "open as page" control
 * resolve the middle-area instance without a second mapping table.
 *
 * @param options the title, the shared store and the host's verbs
 * @returns the card the rail's content list carries
 */
export function filesRailCard(options: {
  readonly title: string;
  readonly store?: FilesTreeStore;
  readonly agentId?: string | null;
  readonly home?: string | null;
  readonly translate?: FilesTranslator;
  readonly copy?: FilesSurfaceTranslator;
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  readonly revealPath?: string | null;
}): FilesRailCard {
  const { title, ...card } = options;

  // A host that supplied its own copy or open verb gets the bare card; the
  // shipped rail supplies neither, so it gets the wrapper that reads the window's
  // locale and the frame's open verb.
  const supplied =
    options.translate !== undefined || options.copy !== undefined || options.openPage !== undefined;

  return {
    id: FILES_RAIL_CARD_ID,
    title,
    content: supplied ? <WorkspaceFilesCard {...card} /> : <FilesCardWithHost {...card} />,
    pageId: FILES_PAGE_ID,
  };
}
