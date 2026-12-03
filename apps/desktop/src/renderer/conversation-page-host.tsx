/**
 * The conversation page's desktop half: the presentation switch.
 *
 * Why a host wrapper rather than an edit to the shared page
 *   The conversation page is mounted by both shells: the dock on the desktop and
 *   the editor panel in VS Code. The walkthrough's changes -- no repeated title
 *   band, the context reading under the composer, the column gutter and the
 *   reader's bubble contrast -- are the desktop's reading of the page, not a new
 *   shared contract. The shared definition therefore keeps its `classic` default,
 *   and this host registers a definition whose component names
 *   `presentation="desktop"`. The editor panel never imports this module, so its
 *   default path draws the page it always drew.
 *
 * Why the props are cast
 *   The frame registry's component type is the open-record page contract, while
 *   the shared page declares its own params and host extras. The cast states the
 *   seam once, the same way the settings and context hosts state it, instead of
 *   widening the shared page's signed props.
 */

import { useEffect, useRef, type ComponentProps, type ReactElement } from "react";

import {
  conversationPage as sharedConversationPage,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

import {
  runtimeConversationIdentity,
  runtimeDraftHome,
  consumeTransientConversationParams,
} from "./stores.js";
import type { WorkspaceConversationPair } from "./workspace-agent-layout.js";
import {
  recallScroll,
  rememberScroll,
  restoreScroll,
  scrollMemoryKey,
} from "./workspace-scroll-memory.js";

/** The page's own scroll container, marked by the shared page. */
const SCROLLER_SELECTOR = '[data-testid="conversation-scroller"]';

/** The props the shared conversation page is declared with. */
type SharedPageProps = ComponentProps<typeof sharedConversationPage.component>;

/**
 * The shared page with the one desktop-only switch restored.
 *
 * `presentation` is optional on the page itself; the frame registry's wider
 * component type hides the page's host extras, so the cast puts them back rather
 * than changing what the page accepts.
 */
const SharedConversationPage = sharedConversationPage.component as unknown as (
  props: SharedPageProps & { readonly presentation?: "classic" | "desktop" },
) => ReactElement;

/**
 * The conversation this page instance shows.
 *
 * The document stamps a pair onto every conversation tab before the frame builds
 * it, so the params normally name the pair. A page mounted outside that path
 * falls back to the runtime's pair, which is what a window-following tab would
 * have been stamped with anyway.
 *
 * @param props the frame's page props
 * @returns the pair, or null when this page names no conversation yet
 */
function conversationPairOf(props: PageProps): WorkspaceConversationPair | null {
  const params = props.params;
  const paramsConversationId = params["conversationId"];
  const paramsAgentId = params["agentId"];
  const fallback = runtimeConversationIdentity ?? null;
  const conversationId =
    typeof paramsConversationId === "string" && paramsConversationId !== ""
      ? paramsConversationId
      : (fallback?.conversationId ?? null);
  const agentId =
    typeof paramsAgentId === "string" && paramsAgentId !== ""
      ? paramsAgentId
      : (fallback?.agentId ?? null);

  return conversationId === null || agentId === null ? null : { agentId, conversationId };
}

/**
 * Render one conversation page in the desktop presentation.
 *
 * The wrapper exists for one reading position. The layout restores the tabs and
 * their splits when the workspace moves between agents, but the scroll offset
 * lives in the mounted scroller, so this host remembers it per home/agent/
 * conversation and puts it back after the remount. A capture listener rather
 * than a page change keeps the shared page free of a desktop-only seam.
 *
 * @param props the frame's page props
 * @returns the shared page, opted into `desktop`, inside its scroll-memory host
 */
function DesktopConversationPage(props: PageProps): ReactElement {
  // The frame's contract is the open-record shape; the shared page names its own
  // params. The cast is the seam between the two, not a widening of the page's
  // own type.
  const shared = props as unknown as SharedPageProps;
  const host = useRef<HTMLDivElement | null>(null);
  const pair = conversationPairOf(props);
  const memoryKey = pair === null ? null : scrollMemoryKey(runtimeDraftHome?.home ?? null, pair);
  const request = props.params["compaction"];

  // The page's own effect answers a host request from its params (a preview the
  // context page asked for). The request is one-shot: once this page has run its
  // effect with it, the live document must stop carrying it, or a remount, an
  // agent switch or a restored layout would ask the engine again. The effect runs
  // after the page's own -- a child's effects precede its parent's -- so the
  // request has been answered by the time it is dropped here.
  useEffect(() => {
    if (request !== "preview" || pair === null) return;

    consumeTransientConversationParams();
  }, [request, pair]);

  useEffect(() => {
    const node = host.current;

    if (node === null || memoryKey === null) return;

    const onScroll = (event: Event): void => {
      const target = event.target;

      if (!(target instanceof HTMLElement)) return;
      if (target.getAttribute("data-testid") !== "conversation-scroller") return;

      rememberScroll(memoryKey, target.scrollTop);
    };

    node.addEventListener("scroll", onScroll, true);

    return () => node.removeEventListener("scroll", onScroll, true);
  }, [memoryKey]);

  useEffect(() => {
    if (memoryKey === null) return;

    const saved = recallScroll(memoryKey);

    if (saved === null) return;

    return restoreScroll(
      () => host.current?.querySelector<HTMLElement>(SCROLLER_SELECTOR) ?? null,
      saved,
    );
  }, [memoryKey]);

  return (
    <div ref={host} style={{ display: "contents" }}>
      <SharedConversationPage {...shared} presentation="desktop" />
    </div>
  );
}

/**
 * Registration for the shared conversation page, in the desktop's presentation.
 *
 * The id, title, icon, instance rule and multiplicity are the shared
 * definition's: they are the page's identity, and a desktop copy that restated
 * them would be a second definition. Only the presentation and the placement are
 * this host's to state.
 */
export const desktopConversationPage: DockPageDefinition = {
  ...sharedConversationPage,
  component: DesktopConversationPage,
  // The shared page's key is typed against its own params, while the frame
  // registry reads the open record. The behaviour is unchanged; the cast keeps
  // the signed params out of the registry's type. The shared definition declares
  // the key, so the `undefined` arm of the optional property is not reachable
  // here and `NonNullable` states that rather than leaving it in the cast.
  instanceKey: sharedConversationPage.instanceKey as unknown as NonNullable<
    DockPageDefinition["instanceKey"]
  >,
  zone: "main",
  minWidth: 480,
};
