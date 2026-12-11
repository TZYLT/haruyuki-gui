/**
 * Promoting a rail card to its page.
 *
 * ## Why this is a function rather than one inline call
 *
 * The rail names a page a card promotes to, and the frame's own open verb takes one
 * id. The two are easy to confuse, and confusing them is silent: the card opens its
 * rail id, which no page registers, and the frame draws the unknown-page
 * placeholder. Writing the choice once -- and testing it -- is what keeps a card's
 * promotion from depending on whether its id happens to equal a page id.
 */

/**
 * Open the page one promoted rail card names.
 *
 * A card that declares a page opens it; a card that declares none is promoted to
 * its own id, which is the historical rule for a card that is itself a page.
 *
 * @param openPage the frame's open verb
 * @param cardId the card's own id in the rail layout
 * @param pageId the page the card declares, when it declares one
 */
export function promoteRailCard(
  openPage: (pageId: string) => void,
  cardId: string,
  pageId?: string,
): void {
  openPage(pageId ?? cardId);
}
