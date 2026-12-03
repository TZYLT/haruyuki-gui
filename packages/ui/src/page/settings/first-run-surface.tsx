/**
 * The first-run surface: the same injection, drawn as the setup guide.
 *
 * ## Why this is a surface and not a second page
 *
 * First run is not a page in the dock -- it is what a shell shows before the
 * ordinary conversation page is worth opening, and each shell already owns that
 * route. What both shells should not own separately is the guide's content, so
 * this component draws the delivered first-run body inside the same page shell
 * and reads the same injection the settings page does. A host mounts it on its
 * start route and wraps both surfaces in one provider.
 *
 * ## Why the hand-off is untouched
 *
 * The guide ends by handing one agent to the ordinary composer, which the
 * delivered body does by calling the injected `openComposer`. This surface
 * passes the host's action object through unchanged: it does not wrap the
 * hand-off, does not remember the agent, and has no send verb to call. A reader
 * who finishes setup therefore lands on the ordinary conversation page with the
 * composer they will use for every later message, rather than in a second
 * composer owned by setup.
 *
 * ## Why it renders no heading of its own
 *
 * The delivered body draws the first-run heading and its step headings. A
 * surface title would repeat the heading, so the surface supplies only the
 * bounded box and the one scrollbar -- the same contract the settings page
 * follows.
 */

import { useMemo, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import { FirstRunBody } from "../settings-main/index.js";

import { settingsMainCopy } from "./copy.js";
import { useSettingsPageInjection } from "./provider.js";
import { ensureSettingsPageStyles } from "./styles.js";

/**
 * Render the first-run surface.
 *
 * @returns the guide inside the page shell
 * @throws when rendered without a {@link SettingsPageProvider} above it
 */
export function SettingsFirstRunSurface(): ReactElement {
  ensureSettingsPageStyles();

  const injection = useSettingsPageInjection();
  const t = useT();
  const pack = useMemo(() => settingsMainCopy(t), [t]);
  const copy = injection.copy ?? pack;
  // The guide is the one surface that still chooses how the connectable
  // providers are drawn; the grouped settings page always uses its search
  // presentation. Omitting the value keeps the forms presentation.
  const { firstRunProviderPresentation } = injection;
  const scope = injection.firstRunScope === undefined ? injection.scope : injection.firstRunScope;

  return (
    <PageSurface scroll="surface">
      <div className="hz-settings-page" data-testid="settings-first-run">
        <FirstRunBody
          actions={injection.actions.main}
          copy={copy}
          {...(scope === null ? {} : { scope })}
          {...(firstRunProviderPresentation === undefined
            ? {}
            : { providerPresentation: firstRunProviderPresentation })}
        />
      </div>
    </PageSurface>
  );
}
