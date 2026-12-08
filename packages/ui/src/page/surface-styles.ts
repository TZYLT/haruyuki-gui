/**
 * Styles for the page surface.
 *
 * The same mechanism as the component layer: one stylesheet emitted as a string
 * and injected once behind a fixed id, because the package ships TypeScript
 * source and cannot depend on a CSS loader. Every value comes from a token, and
 * no token carries a fallback -- a fallback hides exactly the case the token
 * system exists to surface, a theme that failed to provide a slot.
 *
 * The surface sets no colour of its own beyond the inherited text colour and the
 * two hairline edges that separate fixed rows from the body. Elevation, page
 * background and z-index belong to the host panel the surface is drawn inside;
 * naming them here would make the same page look different depending on which
 * host mounted it.
 *
 * The scroll rule is a modifier class rather than a `data-` selector on the body
 * so the two modes are visible in the markup: `scroll="surface"` adds
 * `hz-surface__body--scroll`, `scroll="page"` does not. In page mode the body has
 * no `overflow` declaration at all, which is what lets a page own its scrolling
 * without the surface becoming a second scroll container; its bounded height
 * comes from the flex column and `min-height: 0`, not from clipping.
 */

import { installTokens } from "../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SURFACE_STYLE_ELEMENT_ID = "haruyuki-ui-page-surface";

/**
 * The page-surface rules.
 *
 * The title, toolbar and footer are `flex: 0 0 auto` so they keep their natural
 * height and only the body takes the remaining space. Without that, a short body
 * would let the footer drift up and a long one would squash the toolbar.
 */
export const SURFACE_CSS = `
.hz-surface {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: 100%;
  min-height: 0;
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.hz-surface__title {
  flex: 0 0 auto;
  margin: 0;
  padding: var(--ui-space-4) var(--ui-space-6);
  font-size: var(--ui-font-size-5);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.hz-surface__toolbar {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--ui-space-3);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-bottom: 1px solid var(--ui-color-border-subtle);
}

.hz-surface__body {
  flex: 1 1 auto;
  min-height: 0;
}

.hz-surface__body--scroll {
  overflow-y: auto;
}

.hz-surface__footer {
  flex: 0 0 auto;
  padding: var(--ui-space-3) var(--ui-space-4);
  border-top: 1px solid var(--ui-color-border-subtle);
}
`;

/**
 * Install the token sheet and the surface sheet, once each.
 *
 * Called from the surface's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every host to remember a
 * setup call -- and a host that forgot it would draw an unstyled shell.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the surface rules
 */
export function ensureSurfaceStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureSurfaceStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(SURFACE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SURFACE_STYLE_ELEMENT_ID;
  style.textContent = SURFACE_CSS;
  target.head.appendChild(style);

  return style;
}
