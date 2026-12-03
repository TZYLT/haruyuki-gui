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

import type { ComponentProps, ReactElement } from "react";

import {
  conversationPage as sharedConversationPage,
  type DockPageDefinition,
  type PageProps,
} from "@haruyuki/ui";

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
 * Render one conversation page in the desktop presentation.
 *
 * @param props the frame's page props
 * @returns the shared page, opted into `desktop`
 */
function DesktopConversationPage(props: PageProps): ReactElement {
  // The frame's contract is the open-record shape; the shared page names its own
  // params. The cast is the seam between the two, not a widening of the page's
  // own type.
  const shared = props as unknown as SharedPageProps;

  return <SharedConversationPage {...shared} presentation="desktop" />;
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
