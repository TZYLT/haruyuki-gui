/**
 * The settings page's injection boundary.
 *
 * ## Why a context and not props
 *
 * `PageProps` is the signed page contract; the frame mounts every page with that
 * one shape and no other. A settings page that needed eight extra props would
 * force the frame (and with it every page) to carry them, so the host supplies
 * them through context instead and only this page reads them. The provider is
 * exported rather than kept private because a host has to mount it: it is the
 * one line that makes the page work, and hiding it would make a wiring bug look
 * like a page bug.
 *
 * ## Why the hook throws when no provider is above it
 *
 * A settings page drawn from defaults would show empty provider rows, an empty
 * rule list and a zeroed index as if those were the engine's answers -- every
 * one of them a fact the page never read. The display-preference seam refuses a
 * missing provider for the same reason: a control that looks live and does
 * nothing is worse than a visible failure. The frame renders every page inside
 * an error boundary, so the throw costs the shell one broken tab with a retry,
 * not the window, and the message names the provider that has to be mounted.
 *
 * The page is registered only by a host that also mounts the provider, so a
 * missing provider is a wiring defect and not a state a reader can reach.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { SettingsPageInjection } from "./contract.js";

/**
 * `null` is the "no host above me" sentinel, deliberately distinct from an
 * empty injection: defaulting would let the page draw engine facts it never
 * received.
 */
const SettingsPageContext = createContext<SettingsPageInjection | null>(null);

/** Props of {@link SettingsPageProvider}. */
export interface SettingsPageProviderProps {
  /** The host's current injection; the host re-renders this when it changes. */
  readonly value: SettingsPageInjection;
  /** The subtree whose pages may read it. */
  readonly children: ReactNode;
}

/**
 * Provide one host's settings injection to a page subtree.
 *
 * The provider does not copy, reduce or cache the value: the host owns it, and
 * a provider that grew its own would be a second place where "which session is
 * on screen" is decided.
 *
 * @param props the injection and the subtree
 * @returns the provider element
 */
export function SettingsPageProvider({ value, children }: SettingsPageProviderProps): ReactElement {
  return <SettingsPageContext.Provider value={value}>{children}</SettingsPageContext.Provider>;
}

/**
 * Read the injection, or fail loudly.
 *
 * @returns the host's injection
 * @throws when no {@link SettingsPageProvider} is mounted above the caller
 */
export function useSettingsPageInjection(): SettingsPageInjection {
  const injection = useOptionalSettingsPageInjection();

  if (injection === null) {
    throw new Error(
      "settings page injection is not available: mount SettingsPageProvider above the page and pass the host's actions, wording and session pair",
    );
  }

  return injection;
}

/** Read the actions available to pages with optional settings entry points. */
export function useOptionalSettingsPageInjection(): SettingsPageInjection | null {
  return useContext(SettingsPageContext);
}
