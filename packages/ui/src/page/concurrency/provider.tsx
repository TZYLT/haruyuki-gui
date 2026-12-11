/**
 * The concurrent-work page's injection boundary.
 *
 * ## Why a context and not props
 *
 * `PageProps` is the signed page contract -- the frame mounts every page with that
 * one shape and no other -- so a page that needed its own readings passed as props
 * would force the frame, and with it every page, to carry them. The host supplies
 * them through context instead, and only this page reads them. It is the same seam
 * the context page uses.
 *
 * ## Where it is mounted
 *
 * Per page instance, not once around the whole frame. The host's `pageScope`
 * component receives the instance's `params`, which is what tells two
 * conversations apart; a provider mounted once would show whichever conversation
 * was rendered last under both tabs.
 *
 * ## Why the hook throws when no provider is above it
 *
 * A page drawn from defaults would show an empty queue and a finished-looking run
 * list as if those were the engine's answers. Both would be facts the page never
 * read. The frame renders every page inside an error boundary, so the throw costs
 * the shell one broken tab with a retry rather than the window.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { ConcurrencyPageInjection } from "./contract.js";

/**
 * `null` is the "no host above me" sentinel, deliberately distinct from an
 * injection whose readings are empty: defaulting would let the page draw facts it
 * never received.
 */
const ConcurrencyInjectionContext = createContext<ConcurrencyPageInjection | null>(null);

/** Props of {@link ConcurrencyPageProvider}. */
export interface ConcurrencyPageProviderProps {
  /** The host's current injection; the host re-renders this when it changes. */
  readonly value: ConcurrencyPageInjection;
  /** The subtree whose pages may read it. */
  readonly children: ReactNode;
}

/**
 * Provide one host's concurrent-work injection to a page subtree.
 *
 * @param props the injection and the subtree
 * @returns the provider element
 */
export function ConcurrencyPageProvider({
  value,
  children,
}: ConcurrencyPageProviderProps): ReactElement {
  return (
    <ConcurrencyInjectionContext.Provider value={value}>
      {children}
    </ConcurrencyInjectionContext.Provider>
  );
}

/**
 * Read the injection, or fail loudly.
 *
 * @returns the host's injection
 * @throws when no {@link ConcurrencyPageProvider} is mounted above the caller
 */
export function useConcurrencyPageInjection(): ConcurrencyPageInjection {
  const injection = useContext(ConcurrencyInjectionContext);

  if (injection === null) {
    throw new Error(
      "concurrent-work page injection is not available: mount ConcurrencyPageProvider above the page and pass the host's queue and subagent readings",
    );
  }

  return injection;
}
