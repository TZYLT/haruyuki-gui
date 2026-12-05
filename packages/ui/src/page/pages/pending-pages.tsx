/**
 * The pages this build declares before it can fill them.
 *
 * Why the ids exist now
 *   A page id is written into the document a host persists, and the next build
 *   reads that document back. Declaring the two ids before the features behind
 *   them means a tab the reader opened stays where they put it across a restart,
 *   instead of falling into the unknown-page path in between.
 *
 * What these pages draw
 *   The honest state, not an invented one. Each page names itself and repeats the
 *   catalogue sentence that already says the feature is not in this version. There
 *   is no input, no list and no empty box standing in for results: a placeholder
 *   that looked like a search field would promise a search this build cannot run,
 *   and the next reader would report the silence as a bug.
 *
 * Why one body and two definitions
 *   The two pages differ in an id, a title and one sentence. A second copy of the
 *   surface and the state block would be a second place to keep the same promise,
 *   and the two copies would drift the first time the wording changed.
 */

import { EmptyState } from "../../components/index.js";
import { useT, type MessageKey } from "../../i18n/index.js";
import type { IconName } from "../../icons/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";

/** What one pending page says about itself. */
interface PendingPageCopy {
  /** The catalogue key the page's own title comes from. */
  readonly titleKey: MessageKey;
  /** The catalogue key of the sentence that says what is missing. */
  readonly statusKey: MessageKey;
  /** The icon the state block draws. */
  readonly icon: IconName;
}

/**
 * Render one pending page.
 *
 * The title row and the state block read the catalogue rather than typing a
 * sentence here, so the reason a reader sees on this page is the one the sidebar
 * row and the page command already name. `scroll="surface"` because the surface
 * is the one layer that decides which layer scrolls.
 *
 * @param copy the two keys and the icon this page draws
 * @returns the page body
 */
function PendingPage({ titleKey, statusKey, icon }: PendingPageCopy) {
  const t = useT();

  return (
    <PageSurface title={t(titleKey)} scroll="surface">
      <EmptyState icon={icon} title={t(statusKey)} />
    </PageSurface>
  );
}

/**
 * Render the search page.
 *
 * @returns the page body
 */
function SearchPage(_props: PageProps) {
  return (
    <PendingPage titleKey="page.search.title" statusKey="page.search.unavailable" icon="search" />
  );
}

/**
 * Render the schedule page.
 *
 * @returns the page body
 */
function SchedulePage(_props: PageProps) {
  return (
    <PendingPage
      titleKey="page.schedule.title"
      statusKey="page.schedule.unavailable"
      icon="calendar"
    />
  );
}

/**
 * The search page's definition.
 *
 * One instance: the page shows one statement about the whole build, so a second
 * tab of it would only repeat the sentence.
 */
export const searchPage: PageDefinition = {
  id: "search",
  titleKey: "page.search.title",
  icon: "search",
  allowMultiple: false,
  component: SearchPage,
};

/** The schedule page's definition, for the same reason and with one instance. */
export const schedulePage: PageDefinition = {
  id: "schedule",
  titleKey: "page.schedule.title",
  icon: "calendar",
  allowMultiple: false,
  component: SchedulePage,
};
