/**
 * The context page's webview half: the injection this shell can supply today.
 *
 * Why this wraps a definition instead of defining one
 *   The page's id, title, share bar and four states are assembled by the shared
 *   page layer. This shell contributes the one thing a page cannot answer for
 *   itself -- where its figures come from -- so when the shared definition is
 *   present the registry adds it with this provider above the body, and when the
 *   shared definition changes the body here changes with it. A second page body
 *   in this bundle would be a copy that drifts.
 *
 * Why the reading is `unavailable` and not `empty`
 *   `empty` is the engine's answer: a conversation that has reported nothing
 *   yet, which the page reads as "send a message and the figures appear". This
 *   shell has not asked, so it cannot report that answer without inventing it.
 *   `unavailable` is the page's own arm for exactly this state -- a surface that
 *   cannot read the figures at all -- and it draws no number, no bar and no
 *   explanation of an engine that was never heard from.
 *
 * Why usage is hidden and the compaction entry is absent
 *   Both are separate injections rather than consequences of the reading, so
 *   leaving them unset would make the page draw a usage section and a compaction
 *   doorway that lead nowhere. A host with no subscription has neither, and the
 *   shared contract already spells that as `hidden` and `null`.
 *
 * This is a seam, not a decision: the reading becomes live when the shell
 * subscribes and passes what it read here. Only this file changes then.
 */

import type { ComponentType, ReactElement } from "react";

import {
  ContextPageProvider,
  type ContextPageInjection,
  type PageDefinition,
  type PageProps,
} from "@haruyuki/ui";

/**
 * What this build can tell the context page today.
 *
 * One frozen value rather than a hook: nothing in this bundle reads a figure
 * yet, so there is no state to re-render on. The object is shared by every
 * context instance, and the page does not mutate its injection.
 */
export const PANEL_CONTEXT_INJECTION: ContextPageInjection = Object.freeze<ContextPageInjection>({
  reading: { status: "unavailable" },
  usage: { status: "hidden" },
  compaction: null,
});

/**
 * Add this shell's injection to the shared context page.
 *
 * The wrapper keeps the id, title key and instance rule of the definition it is
 * handed: those are the page's identity, and a wrapper that restated them would
 * be a second definition. Only `component` changes, which is the one field the
 * shell has something to add to.
 *
 * @param shared the shared context page definition
 * @returns the same page, with this shell's provider above its body
 */
export function withContextPageData(shared: PageDefinition): PageDefinition {
  const SharedPage: ComponentType<PageProps> = shared.component;

  function ContextPageHost(props: PageProps): ReactElement {
    return (
      <ContextPageProvider value={PANEL_CONTEXT_INJECTION}>
        <SharedPage {...props} />
      </ContextPageProvider>
    );
  }

  return { ...shared, component: ContextPageHost };
}
