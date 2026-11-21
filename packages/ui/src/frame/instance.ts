/**
 * Instance identity for a page the host is asked to open.
 *
 * The contract gives a page two ways to say "there is already one of me":
 * `allowMultiple: false` for a page that may exist once at all, and
 * `instanceKey(params)` for a page that may exist once per key (a conversation
 * per thread). The host applies both before it creates a second instance, so a
 * page never has to know where it is placed in order to avoid duplicating
 * itself.
 *
 * The rules live here rather than inline in the frame host because they are pure
 * truth about definitions and params, testable without a dock, and the frame
 * host stays orchestration.
 */

import type { PageDefinition } from "../page/index.js";

/** The panel params every page tab carries; the rest are the page's own. */
export type PagePanelParams = { readonly pageId: string };

/** The part of a dock panel that identity needs; shaped structurally for tests. */
export type PanelIdentity = {
  readonly id: string;
  readonly params?: unknown;
  readonly api: { setActive(): void };
};

/** @param value any params-shaped value @returns it as a record, or none */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** @param panel a panel or nothing @returns the page id its params name, or "" */
export function pageIdOfPanel(panel: { readonly params?: unknown } | undefined): string {
  const pageId = asRecord(panel?.params)["pageId"];

  return typeof pageId === "string" ? pageId : "";
}

/**
 * The page's own params, without the tab's routing key.
 *
 * `pageId` is how the panel finds its definition; it is not part of what the
 * page persisted, so it is removed before the params reach `instanceKey` or the
 * page component.
 *
 * @param params the panel params
 * @returns a fresh record of the page's params
 */
export function pageParamsOf(params: unknown): Record<string, unknown> {
  const copy = { ...asRecord(params) };
  delete copy["pageId"];

  return copy;
}

/**
 * Whether two sets of params name the same instance of a page.
 *
 * A single-instance page matches any params: it may only exist once, so the
 * first instance is the one to focus whatever it was opened with. A page with an
 * `instanceKey` matches when both keys are non-null and equal; `null` means
 * "these params name no instance", which is why a page returning null also
 * declares `allowMultiple: false`.
 *
 * @param definition the page's registration
 * @param left one instance's params
 * @param right another instance's params
 * @returns whether the two name the same instance
 */
export function sameInstance(
  definition: PageDefinition,
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  if (definition.allowMultiple === false) return true;

  const keyOf = definition.instanceKey;

  if (keyOf === undefined) return false;

  const key = keyOf(left);

  return key !== null && key === keyOf(right);
}

/**
 * The open instance a page request should focus instead of opening a copy.
 *
 * @param panels the dock's panels
 * @param definition the requested page, when known
 * @param params the params the request carries
 * @returns the instance to focus, or undefined when a new one should open
 */
export function instanceOf(
  panels: readonly PanelIdentity[],
  definition: PageDefinition | undefined,
  params: Record<string, unknown>,
): PanelIdentity | undefined {
  if (definition === undefined) return undefined;

  return panels.find(
    (panel) =>
      pageIdOfPanel(panel) === definition.id &&
      sameInstance(definition, pageParamsOf(panel.params), params),
  );
}

/**
 * The first instance of a page id, whatever its params.
 *
 * This is the entry-point rule, not the identity rule: a rail click is "take me
 * to the file tree", and opening a second tree because its params differ would
 * surprise the user. The page contract's identity rules still govern
 * `openPage`; this only answers what a navigation control should focus.
 *
 * @param panels the dock's panels
 * @param pageId the page the entry point names
 * @returns the instance to focus, or undefined when none is open
 */
export function firstInstanceOf(
  panels: readonly PanelIdentity[],
  pageId: string,
): PanelIdentity | undefined {
  return panels.find((panel) => pageIdOfPanel(panel) === pageId);
}
