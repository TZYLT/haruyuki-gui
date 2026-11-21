/**
 * The sample navigation page.
 *
 * A placeholder that exists to prove the registry and the host work, not to be a
 * real navigation UI: the rows are plain text with no destination and no action.
 * Making them links would invent routes this build does not have, and every
 * consumer of the sample would then have to be told why they go nowhere.
 *
 * The definition carries only the shared page contract. Where a rail sits is the
 * host's placement decision: the same page in a panel host has no side, and
 * naming one here would describe a container the page cannot see.
 *
 * The page asks the surface to scroll (`scroll="surface"`). A rail is a list that
 * can outgrow the box, and the surface is the one place that decides which layer
 * scrolls -- the page must not grow a second scroller of its own.
 */

import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";

/** Rows shown in the sample rail; fixed content, so a tuple is enough. */
const SAMPLE_ITEMS = ["Inbox", "Drafts", "Archive", "Settings"] as const;

/**
 * Render the sample rail.
 *
 * The title row and the landmark's accessible name are the same catalogue
 * string: the page's own title and the region a screen reader lands in should
 * never be able to disagree, and both keys already exist in every catalogue.
 *
 * @returns the navigation page
 */
function NavPage(_props: PageProps) {
  const t = useT();
  const title = t("page.nav.title");

  return (
    <PageSurface title={title} scroll="surface">
      <nav aria-label={title}>
        <ul>
          {SAMPLE_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </nav>
    </PageSurface>
  );
}

/** Registration for the navigation sample. */
export const navPage: PageDefinition = {
  id: "nav",
  titleKey: "page.nav.title",
  icon: "link",
  allowMultiple: false,
  component: NavPage,
};
