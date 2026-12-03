/**
 * The settings page: one scrolling page of sections for one runtime pair.
 *
 * ## What it composes and why in this order
 *
 * The page draws the delivered bodies in reading order -- providers, models,
 * agents, the session's permission level, rules, working directory and toolset,
 * then the recall index, then the hidden-record reader. That is the order a
 * settings page is read in: what is connected and with which model, then how
 * this session is allowed to act, then the two surfaces that are about stored
 * data rather than about this session.
 *
 * Each body keeps its own heading, so the page adds none. The settings body
 * draws the page's heading (`Settings`); the recall and hidden-record panels
 * draw section headings at the same level as the settings body's own section
 * headings. One heading hierarchy, no repeated titles.
 *
 * ## Why the page scrolls and the bodies do not
 *
 * `scroll="surface"` is the policy the design gives settings: the page returns
 * normal-flow content and the surface owns the one scrollbar. The settings body
 * was written to fill a page body on its own and brought its own scroller; the
 * composition switches that off inside `.hz-settings-page` (see `styles.ts`) so
 * the recall and hidden-record sections below it stay reachable.
 *
 * ## Wording
 *
 * The page does not hard-code sentences: it draws the host's injected pack when
 * there is one, and otherwise the shared pack for the active locale, built from
 * the catalogue through `useT()`. A locale switch re-renders with the other
 * pack; with no i18n provider above it, that layer's documented English fallback
 * applies and the page still draws. A host pack wins wholesale rather than
 * merging, because a half-translated page is harder to notice than an
 * untranslated one.
 *
 * ## Scope switching
 *
 * The page reads the pair and the generation from the injection on every
 * render and hands them to the bodies. It never stores them. A host that moves
 * to another conversation -- or reconnects and bumps the generation -- therefore
 * makes every section re-read for the new pair, and each body's own state
 * machine drops an answer that belongs to the old one. The page adds no
 * filtering of its own: two independent attempts to decide "is this answer
 * still current" would be one too many.
 *
 * ## What is absent while no pair is bound
 *
 * The session section says nothing has been read, and the recall and
 * hidden-record sections are not drawn at all. Both are questions about a pair,
 * and a page that asked the engine about an unnamed pair would be inventing the
 * subject of its own answer. The provider, model and agent sections are still
 * drawn: those are connection-level facts and do not depend on a session.
 *
 * ## The permission level, passed through and not re-decided
 *
 * The delivered body draws the level, the rules and the tier editor, and it
 * decides from the engine's own lock and the host's wording whether an editor is
 * offered at all. This page adds no permission logic of its own: it hands the
 * host's actions and copy through unchanged, so a host that supplies the editor
 * wording gets the delivered control and one that does not gets the read-only
 * row. Neither outcome is described here as the finished permission surface.
 */

import { useMemo, type ReactElement } from "react";

import { useT } from "../../i18n/index.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition } from "../types.js";
import { SettingsBody } from "../settings-main/index.js";
import {
  HiddenRecordsPanel,
  RecallIndexPanel,
  useHiddenRecords,
  useRecallIndex,
} from "../settings-recall/index.js";
import type {
  HiddenRecordsActions,
  RecallActions,
  RecallCopyOverrides,
  RecallScope,
} from "../settings-recall/index.js";

import { settingsCopyFor } from "./copy.js";
import {
  normalizeGeneration,
  type SettingsPageActions,
  type SettingsPageParams,
} from "./contract.js";
import { useSettingsPageInjection } from "./provider.js";
import { DesktopSettings } from "./desktop-settings.js";
import { ensureSettingsPageStyles } from "./styles.js";

/** The page id this definition answers to; the frozen catalogue already lists it. */
export const SETTINGS_PAGE_ID = "settings" as const;

/**
 * The recall section.
 *
 * A component of its own because `useRecallIndex` needs a scope and a hook
 * cannot be called conditionally: mounting the section is the condition, and
 * the hook inside it runs only when there is a pair to read. Switching pairs
 * keeps the component mounted, which is what lets the hook's own local counter
 * mask a late answer from the previous scope.
 */
function RecallSection({
  scope,
  actions,
  generation,
  copy,
}: {
  readonly scope: RecallScope;
  readonly actions: RecallActions;
  readonly generation: number;
  readonly copy: RecallCopyOverrides | undefined;
}): ReactElement {
  const controller = useRecallIndex(scope, actions, generation);

  // The optional prop is spread only when the host supplied a pack. Writing
  // `copy={copy}` with an `undefined` value reads the same to React but is not
  // the same to a consumer compiled with `exactOptionalPropertyTypes`, and this
  // module is compiled by both the package's own settings and the stricter
  // application ones.
  return (
    <section className="hz-settings-page__section" data-testid="settings-page-recall">
      <RecallIndexPanel
        scope={scope}
        controller={controller}
        {...(copy === undefined ? {} : { copy })}
      />
    </section>
  );
}

/**
 * The hidden-record section.
 *
 * The agent comes from the injected pair, so the reader can only ever see
 * records that belong to the agent the settings page is bound to. The panel
 * itself takes only the two read verbs, which is what makes the surface
 * read-only rather than merely disabled.
 */
function HiddenSection({
  agentId,
  actions,
  generation,
  copy,
}: {
  readonly agentId: string;
  readonly actions: HiddenRecordsActions;
  readonly generation: number;
  readonly copy: RecallCopyOverrides | undefined;
}): ReactElement {
  const controller = useHiddenRecords(agentId, actions, generation);

  return (
    <section className="hz-settings-page__section" data-testid="settings-page-hidden">
      <HiddenRecordsPanel
        agentId={agentId}
        controller={controller}
        {...(copy === undefined ? {} : { copy })}
      />
    </section>
  );
}

/**
 * Render the settings page.
 *
 * Takes no props on purpose: everything that varies per host instance arrives
 * through the injection, and the page has no per-instance identity to show.
 *
 * @returns the composed page
 * @throws when rendered without a {@link SettingsPageProvider} above it
 */
export function SettingsPage(): ReactElement {
  ensureSettingsPageStyles();

  const injection = useSettingsPageInjection();
  const t = useT();
  // The translator is stable per locale, so the packs are rebuilt only when the
  // locale changes rather than on every render.
  const pack = useMemo(() => settingsCopyFor(t), [t]);
  // The host's own pack wins wholesale: this page does not merge two vocabularies,
  // and a shell that has the catalogue keeps ownership of its wording.
  const copy = injection.copy ?? pack.copy;
  const recallCopy = injection.recallCopy ?? pack.recallCopy;
  const { scope } = injection;
  const actions: SettingsPageActions = injection.actions;
  const generation = normalizeGeneration(injection.generation);
  const recall =
    scope === null || actions.recall === undefined ? null : (
      <RecallSection
        scope={scope}
        actions={actions.recall}
        generation={generation}
        copy={recallCopy}
      />
    );
  const records =
    scope === null || actions.hidden === undefined ? null : (
      <HiddenSection
        agentId={scope.agentId}
        actions={actions.hidden}
        generation={generation}
        copy={recallCopy}
      />
    );

  if (injection.presentation === "desktop") {
    const body = { actions: actions.main, copy, scope, generation };
    return (
      <PageSurface scroll="page">
        <DesktopSettings
          agent={
            scope === null ? null : t("page.settings.desktop.scopeAgent", { name: scope.agentId })
          }
          conversation={
            scope === null
              ? null
              : t("page.settings.desktop.scopeConversation", {
                  name: scope.conversationId,
                  agent: scope.agentId,
                })
          }
          pages={{
            providers: (
              <SettingsBody
                key={`providers-${generation}`}
                {...body}
                view="providers"
                providerPresentation="search"
              />
            ),
            engine: injection.extraSection,
            agents: <SettingsBody key={`agents-${generation}`} {...body} view="agents" />,
            recall:
              recall === null ? null : (
                <>
                  <p>{t("page.settings.desktop.recallScope")}</p>
                  {recall}
                </>
              ),
            records,
            execution:
              scope === null ? null : (
                <SettingsBody
                  key={JSON.stringify([generation, scope.agentId, scope.conversationId])}
                  {...body}
                  view="session"
                />
              ),
          }}
        />
      </PageSurface>
    );
  }

  return (
    <PageSurface scroll="surface">
      <div className="hz-settings-page" data-testid="settings-page">
        <SettingsBody
          actions={actions.main}
          copy={copy}
          scope={scope}
          generation={generation}
          providerPresentation={injection.providerPresentation ?? "forms"}
        />

        {recall}
        {records}

        {/* Host-owned content last, in the page's own section spacing and inside
            its single scroll region, so a host section cannot become a second
            scrolling column beside the page. The page states nothing about it. */}
        {injection.extraSection === undefined ? null : (
          <section className="hz-settings-page__section" data-testid="settings-page-extra">
            {injection.extraSection}
          </section>
        )}
      </div>
    </PageSurface>
  );
}

/**
 * The settings page's registration.
 *
 * Single instance: the settings page answers for the session the host is bound
 * to, and a second copy would be a second answer to the same question. The
 * contract pairs `allowMultiple: false` with an `instanceKey` that names no
 * instance, so both statements are here rather than one implying the other.
 *
 * The title key is the catalogue's word for this page. No page-specific title
 * key exists, and the catalogue belongs to the copy package, so this definition
 * reuses the existing "Settings" entry instead of inventing a key it cannot
 * translate. A host that wants the injected heading to name the tab as well can
 * call `setTitle`; the page itself does not, because the frame's tab already
 * names it.
 */
export const settingsPage: PageDefinition<SettingsPageParams> = {
  id: SETTINGS_PAGE_ID,
  titleKey: "page.topbar.settings",
  icon: "settings",
  allowMultiple: false,
  instanceKey: () => null,
  component: SettingsPage,
};
