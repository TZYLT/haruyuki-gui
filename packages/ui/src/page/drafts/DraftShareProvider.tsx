/**
 * The draft share's React binding: one store above every page that shows it.
 *
 * Why a context rather than an import
 *   The share belongs to one renderer process, not to a module: a module-level
 *   singleton would be a second place state lives, and the repository's rules
 *   forbid a new module-level mutable store for exactly the reason the panels
 *   needed one -- two instances would drift and nobody could say which copy was
 *   authoritative. A shell creates the share once, wraps its pages in this
 *   provider, and every page instance reads the same one.
 *
 * Why `useDraftShare` throws when there is no provider
 *   A page that writes a draft without a share is a wiring mistake, not a state
 *   the reader can be shown: with no store there is nowhere to put the text, so
 *   a silent fallback would let a keystroke vanish while the box kept looking
 *   editable. The throw names the requirement in the first line of the stack
 *   trace, which is the fastest way to the missing wrapper.
 *
 * Why there is also a non-throwing read
 *   One legitimate caller exists: a page that has not been handed a share yet
 *   and still has to draw its box. It uses {@link useOptionalDraftShare} to
 *   degrade to a page-local store instead of failing the whole page. That is a
 *   degraded path, not the normal one: a page-local share keeps a single panel
 *   correct and silently stops two panels from agreeing, so a shell that wants
 *   the shared behaviour must provide the renderer's share.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { DraftShare } from "./draft-share.js";

/**
 * The share above this subtree, or `null` when the page was rendered without
 * one.
 *
 * Private on purpose: the two hooks below are the only doors, so a caller
 * cannot read a `null` context and mistake "no provider" for "no draft".
 */
const DraftShareContext = createContext<DraftShare | null>(null);

/** Props of {@link DraftShareProvider}. */
export interface DraftShareProviderProps {
  /** The renderer's share, created once by the shell that owns the process. */
  readonly share: DraftShare;
  /** The pages that read and write through that share. */
  readonly children: ReactNode;
}

/**
 * Hand one share to every page in the subtree.
 *
 * @param props the share and the subtree that reads it
 * @returns the provider element
 */
export function DraftShareProvider({ share, children }: DraftShareProviderProps): ReactElement {
  return <DraftShareContext.Provider value={share}>{children}</DraftShareContext.Provider>;
}

/**
 * The renderer's draft share, or the reason the code cannot continue.
 *
 * @returns the share the surrounding provider supplies
 * @throws when called outside a {@link DraftShareProvider}
 */
export function useDraftShare(): DraftShare {
  const share = useContext(DraftShareContext);

  if (share === null) {
    throw new Error(
      "A page that reads or writes a draft must be rendered inside a DraftShareProvider; " +
        "no draft share was provided above it.",
    );
  }

  return share;
}

/**
 * The renderer's draft share, or `null` when there is no provider.
 *
 * Only for a caller that has a defined behaviour without one (a page falling
 * back to a private store so a preview still draws). Everything else wants
 * {@link useDraftShare}, which turns the missing wrapper into an error instead
 * of a quietly different product.
 *
 * @returns the provided share, or `null`
 */
export function useOptionalDraftShare(): DraftShare | null {
  return useContext(DraftShareContext);
}
