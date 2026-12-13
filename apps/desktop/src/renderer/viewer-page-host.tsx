/**
 * The middle-area project-file viewer: the shared body over the file channel.
 *
 * ## Why the page is a host, not a shared definition
 *
 * The viewer's own entry publishes the body, its props and the reader port, and
 * says in its header that registering a page is the host's job: the tab title, the
 * placement and the "locate in tree" destination are facts about this shell. This
 * module states them once.
 *
 * ## What opens the page
 *
 * The file tree's card and page open it with a `path` param. A tab without one is a
 * page a reader opened by hand from the picker: the body draws its own idle state,
 * which is the honest answer for "no file was chosen".
 *
 * ## Why the reader is built once per bridge
 *
 * One reader over one preload surface; the page reads one file at a time, so a
 * second instance would be the same channel twice. A window whose preload failed
 * gets no reader, and the body says so rather than offering an open it cannot do.
 */

import { useMemo, type ReactElement } from "react";

import {
  VIEWER_COPY_KEYS,
  ViewerPage,
  createViewerTranslator,
  useLocale,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import { shellBridge } from "./boot.js";
import { catalogueCopyOf } from "./copy-from-catalogue.js";
import { FILES_PAGE_ID } from "./files-tree-scope.js";
import { VIEWER_PAGE_ID } from "./page-ids.js";
import { createFilesMemoryReader } from "./files-memory-source.js";
import { resolveMemoryConversationId } from "./workspace-tree-wiring.js";
import { createWorkspaceFileReader } from "./workspace-file-open.js";

/** The page's stable id; the frame's catalogue already lists it. */
export { VIEWER_PAGE_ID };

/** @param params the tab's persisted params @returns the path, or `null` */
export function viewerPathOf(params: Readonly<Record<string, unknown>>): string | null {
  const path = params["path"];

  return typeof path === "string" && path !== "" ? path : null;
}

/**
 * The viewer mounted by the frame.
 *
 * @param props the frame's page props
 * @returns the shared body over this shell's reader
 */
function DesktopViewerPage(props: PageProps): ReactElement {
  const bridge = shellBridge;
  const locale = useLocale();
  const t = useMemo(
    () => createViewerTranslator(catalogueCopyOf(VIEWER_COPY_KEYS, locale)),
    [locale],
  );
  const memory = props.params["source"] === "memory";
  const agentId = props.params["agentId"];
  const reader = useMemo(() => {
    if (bridge === undefined) return undefined;
    if (!memory) return createWorkspaceFileReader(bridge);
    if (typeof agentId !== "string" || !agentId) return undefined;
    return createFilesMemoryReader({
      bridge,
      agentId,
      conversationId: () => resolveMemoryConversationId(agentId),
    });
  }, [bridge, memory, agentId]);
  const openPage = props.openPage;
  const path = viewerPathOf(props.params);

  return (
    <ViewerPage
      path={path}
      t={t}
      {...(reader === undefined ? {} : { reader })}
      // The tree is this shell's own store; locating a file is opening its page
      // with the path, which is the same param the card uses.
      onLocateInTree={(target) => {
        openPage(FILES_PAGE_ID, {
          path: target,
          source: memory ? "memory" : "project",
          ...(memory ? { agentId } : {}),
        });
      }}
    />
  );
}

/**
 * The desktop's viewer page definition.
 *
 * A main-area page and multi-instance: reading two files side by side is the point
 * of a project viewer, and each tab carries its own `path` param.
 */
export const desktopViewerPage: DockPageDefinition = {
  id: VIEWER_PAGE_ID,
  titleKey: "page.viewer.title",
  icon: "file",
  component: DesktopViewerPage,
  zone: "main",
  minWidth: 480,
  allowMultiple: true,
};
