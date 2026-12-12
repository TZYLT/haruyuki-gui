/**
 * The context page's injection boundary.
 *
 * ## Why a context and not props
 *
 * `PageProps` is the signed page contract -- the frame mounts every page with
 * that one shape and no other -- so a page that needed its own figures passed as
 * props would force the frame, and with it every page, to carry them. The host
 * supplies them through context instead, and only this page reads them.
 *
 * ## Where it is mounted
 *
 * Per page instance, not once around the whole frame. The frame already offers
 * that seam: a host's `pageScope` component receives `pageId`, `instanceId` and
 * `params` and wraps one page, so two context tabs on two conversations get two
 * readings instead of sharing whichever one was rendered last. A provider
 * mounted once around the frame would still compile and would silently show the
 * same conversation twice.
 *
 * ## Why the hook throws when no provider is above it
 *
 * A context page drawn from defaults would show a zeroed bar, three zeroed
 * components and an empty usage total as if those were the engine's answers.
 * Every one of them would be a fact the page never read. The display-preference
 * seam refuses a missing provider for the same reason: a surface that looks live
 * and shows nothing real is worse than a visible failure. The frame renders
 * every page inside an error boundary, so the throw costs the shell one broken
 * tab with a retry rather than the window.
 */

import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";

import { useT, type MessageKey } from "../../i18n/index.js";
import type { ContextPageInjection } from "./contract.js";
import { fillContextTemplate, type ContextTranslator } from "./copy.js";

/**
 * `null` is the "no host above me" sentinel, deliberately distinct from an
 * injection with no reading: defaulting would let the page draw figures it never
 * received.
 */
const ContextPageContext = createContext<ContextPageInjection | null>(null);

/** Props of {@link ContextPageProvider}. */
export interface ContextPageProviderProps {
  /** The host's current injection; the host re-renders this when it changes. */
  readonly value: ContextPageInjection;
  /** The subtree whose pages may read it. */
  readonly children: ReactNode;
}

/**
 * Provide one host's context injection to a page subtree.
 *
 * The provider does not copy, reduce or cache the value: the host owns it, and a
 * provider that grew its own would be a second place where "which conversation
 * is on screen" is decided.
 *
 * @param props the injection and the subtree
 * @returns the provider element
 */
export function ContextPageProvider({ value, children }: ContextPageProviderProps): ReactElement {
  return <ContextPageContext.Provider value={value}>{children}</ContextPageContext.Provider>;
}

/**
 * Read the injection, or fail loudly.
 *
 * @returns the host's injection
 * @throws when no {@link ContextPageProvider} is mounted above the caller
 */
export function useContextPageInjection(): ContextPageInjection {
  const injection = useContext(ContextPageContext);

  if (injection === null) {
    throw new Error(
      "context page injection is not available: mount ContextPageProvider above the page and pass the host's reading, usage and compaction entry",
    );
  }

  return injection;
}

/**
 * The translator the page's two injected-copy sections draw with.
 *
 * Host overrides take precedence when supplied; otherwise keys resolve through
 * `useT()` against the active locale catalogue.
 *
 * @returns the translator, resolving overrides first and then the locale catalogue
 */
export function useContextCopy(): ContextTranslator {
  const injection = useContextPageInjection();
  const overrides = injection.copy;
  const t = useT();

  return useMemo(
    () => (key, values) => {
      const override = overrides?.[key];
      if (override !== undefined) {
        return fillContextTemplate(override, values);
      }
      return values === undefined ? t(key as MessageKey) : t(key as MessageKey, values);
    },
    [overrides, t],
  );
}
