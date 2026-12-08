/**
 * The settings page: one grouped surface of routes for one runtime pair.
 *
 * ## What it composes and why in this order
 *
 * The layout groups the delivered bodies into the three questions a reader asks
 * of settings -- what this workspace is connected to, what the agent remembers,
 * and how the current conversation may act -- and draws exactly one route at a
 * time:
 *
 * - **App & engine** -- providers, the host's engine home (with the per-home
 *   autostart switch when the host supplies it), and the agents.
 * - **Current agent** -- the recall index and the hidden-record reader.
 * - **Current conversation** -- the session's permission level, rules, working
 *   directory and toolset.
 *
 * Every route keeps its own section heading, so the layout adds only the route
 * title. One heading hierarchy, no repeated titles.
 *
 * ## Why the layout owns the scroll
 *
 * `scroll="page"` gives the page a bounded height and lets it own its single
 * scroll region. `SettingsLayout` is that region: the navigation is a fixed
 * column (a wrapping strip in a narrow panel) and the selected route scrolls.
 * The delivered bodies are written to fill a page body on their own; the page's
 * stylesheet switches their scrollers off inside the layout so one route cannot
 * become a second scrolling column beside the others.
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
 * makes every route re-read for the new pair, and each body's own state machine
 * drops an answer that belongs to the old one. The page adds no filtering of its
 * own: two independent attempts to decide "is this answer still current" would
 * be one too many.
 *
 * ## What is absent while no pair is bound
 *
 * The provider, engine and agent routes are still offered: those are
 * connection-level facts and do not depend on a session. The pair-dependent
 * routes stay in the navigation -- a reader can see what the page will show once
 * a conversation is open -- and their content says that a conversation must be
 * opened first. A capability the host does not inject is different: its route is
 * not drawn at all, because an entry point that cannot do anything is not an
 * entry point.
 *
 * ## The permission level, passed through and not re-decided
 *
 * The delivered body draws the level, the rules and the tier editor, and it
 * decides from the engine's own lock and the host's wording whether an editor is
 * offered at all. This page adds no permission logic of its own: it hands the
 * host's actions and copy through unchanged, so a host that supplies the editor
 * wording gets the delivered control and one that does not gets the read-only
 * row. Neither outcome is described here as the finished permission surface.
 *
 * ## Opening at a route
 *
 * An entry point that already has a native settings home -- a configuration
 * command, for example -- opens this page and asks for one of its routes. The
 * request travels as the page's own params, because that is the channel the
 * signed page contract gives a shell for "which page, which content"; the page
 * validates it before the layout acts on it, so a document written by another
 * build cannot make the page throw. The layout's rules for reading a request
 * are in `settings-layout.tsx`: one event per request token, no landing into a
 * hidden page, and no pull-back after the reader navigates on their own.
 *
 * The params are a request, not page state. The page never writes them and never
 * stores the selected route in them: `params.section` says where the entry
 * wanted to land, and from then on the layout owns the route the reader chose. A
 * params record that names no route is still a request -- it asks for the page
 * and no particular route, and the layout treats it as an entry that clears the
 * last landing rather than as a redraw of it.
 */

import { useMemo, type ReactElement, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import { useOptionalDisplayPrefs } from "../display-prefs.js";
import { RenderMathPreference, useRenderMathPreference } from "../render-math.js";
import {
  SystemReminderPreference,
  useReminderPreferenceReading,
} from "../pages/system-reminder.js";
import { PageSurface } from "../PageSurface.js";
import type { PageDefinition, PageProps } from "../types.js";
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

import { AutostartSection } from "./autostart-section.js";
import { DisplaySettingsSection } from "./display-section.js";
import { EmbeddingSettingsSection } from "./embedding-section.js";
import type { EmbeddingActions } from "./embedding-state.js";
import type { EmbeddingCopyOverrides } from "./embedding-copy.js";
import { compactionCopyFor } from "./compaction-settings-copy.js";
import { CompactionSettingsPanel } from "./compaction-settings-panel.js";
import { settingsCopyFor } from "./copy.js";
import { normalizeGeneration, type SettingsPageActions } from "./contract.js";
import { ExperimentSettingsPanel } from "./experiment-settings-panel.js";
import { HooksSection } from "./hooks-section.js";
import { McpServersSection } from "./mcp-servers-section.js";
import { useSettingsPageInjection } from "./provider.js";
import { SecretSettingsPanel } from "./secret-settings-panel.js";
import { isSettingsFieldAnchor, type SettingsFieldAnchorName } from "./settings-field-anchor.js";
import { experimentCopyFor, secretCopyFor } from "./settings-gap-copy.js";
import {
  isSettingsSectionId,
  SettingsLayout,
  type SettingsLanding,
  type SettingsLayoutPages,
  type SettingsLocation,
  type SettingsSectionId,
} from "./settings-layout.js";
import { ensureSettingsPageStyles } from "./styles.js";

/** The page id this definition answers to; the frozen catalogue already lists it. */
export const SETTINGS_PAGE_ID = "settings" as const;

export type { SettingsLanding, SettingsLocation, SettingsSectionId } from "./settings-layout.js";

/**
 * The page's own params.
 *
 * `section` names the route an entry asked for, and only the routes the layout
 * can draw are accepted -- a closed union, so a shell's own entry mapping is
 * checked by the compiler. `request` names the entry itself. The pair the page
 * draws is not here: it comes from the live injection, because a persisted
 * layout must not pin settings to a conversation that no longer exists.
 *
 * Both keys are optional because a page's params are persisted layout data: a
 * document written before this seam existed, or by a build that knows a route
 * this one does not, has to render rather than throw. `request` may be omitted
 * by a shell that can only ever hand one request per params set; a shell that
 * can send the same route twice must supply a token, or the second entry is
 * indistinguishable from the first one drawn again.
 */
export type SettingsPageParams = {
  /** Where to land when the page opens. */
  readonly section?: SettingsSectionId;
  readonly field?: SettingsFieldAnchorName;
  /** The shell's token for the entry that asked; see the module note. */
  readonly request?: string;
};

/**
 * What reading a params record found.
 *
 * A persisted record is not a promise about this build: the section may name a
 * route this build no longer draws, or carry a value of the wrong type. The page
 * renders in every case; this result is what tells it whether there is a landing
 * to hand the layout, and it is also what a shell can assert against before it
 * writes params.
 */
export type SettingsLocationRead =
  | { readonly kind: "none" }
  | { readonly kind: "located"; readonly location: SettingsLocation }
  | { readonly kind: "unknown"; readonly requested: unknown };

/**
 * Turn a page's params into the landing the layout should perform.
 *
 * The identity of the request is `request` when the shell supplied a token, and
 * the section's own id otherwise: a shell without a token gets one landing per
 * distinct route request, while a shell with one gets one landing per token.
 * Neither can make the page land twice for one entry.
 *
 * @param params the params the frame handed the page, possibly partial or absent
 * @returns no request, a dated location, or the value that named nothing
 */
export function settingsLocationFromParams(
  params: Readonly<Partial<SettingsPageParams>> | undefined,
): SettingsLocationRead {
  const requested: unknown = params?.section;

  if (requested === undefined) return { kind: "none" };

  if (!isSettingsSectionId(requested)) return { kind: "unknown", requested };

  const token = params?.request;
  const request = typeof token === "string" && token.trim() !== "" ? token : requested;

  const field = params?.field;
  return {
    kind: "located",
    location: { section: requested, request, ...(isSettingsFieldAnchor(field) ? { field } : {}) },
  };
}

/**
 * The layout's view of the frame's current request.
 *
 * `null` means no frame handed the page params at all, which is not a request.
 * A params record that names no route is a plain "show me the settings page"
 * request: it keeps its own identity so the layout can forget an earlier landing
 * and honour the same route again on a later entry. A located request is named by
 * its route and token together, so the same record drawn again names the same
 * event while a new token names a new one.
 *
 * @param params the params the frame handed the page
 * @returns the request identity and destination, or `null` without a frame
 */
function settingsLandingOf(
  params: Readonly<Partial<SettingsPageParams>> | undefined,
): SettingsLanding | null {
  if (params === undefined) return null;

  const read = settingsLocationFromParams(params);

  if (read.kind !== "located") return { request: "plain", location: null };

  return {
    request: JSON.stringify([read.location.section, read.location.request]),
    location: read.location,
  };
}

/**
 * The part of the frame's props this page reads.
 *
 * All optional so the page can be drawn without a frame -- a test that mounts
 * the page alone, or a host that renders it before the frame has params -- while
 * a real frame passes them through unchanged. The frame's full page props are
 * still what the definition accepts; this is the subset this page consumes.
 */
export type SettingsPageInput = Partial<Pick<PageProps<SettingsPageParams>, "params" | "visible">>;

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
/**
 * The vector-index settings section.
 *
 * A component of its own for the same reason the recall section is: the hook
 * needs a scope, and mounting the section is the condition that one exists.
 */
function EmbeddingSection({
  scope,
  actions,
  generation,
  copy,
}: {
  readonly scope: RecallScope;
  readonly actions: EmbeddingActions;
  readonly generation: number;
  readonly copy: EmbeddingCopyOverrides | undefined;
}): ReactElement {
  return (
    <EmbeddingSettingsSection
      scope={scope}
      actions={actions}
      generation={generation}
      {...(copy === undefined ? {} : { copy })}
    />
  );
}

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
 * The frame's props are read for two things only: the params, which name a route
 * an entry asked to land on, and `visible`, which decides whether that landing
 * may move the reader. Everything else that varies per host instance arrives
 * through the injection, and the page has no per-instance identity to show. The
 * props are optional so a host or a test can mount the page without a frame; a
 * real frame passes its `PageProps` through unchanged.
 *
 * @param props the frame's params and visibility, when there is a frame
 * @returns the composed page
 * @throws when rendered without a {@link SettingsPageProvider} above it
 */
export function SettingsPage({ params, visible = true }: SettingsPageInput = {}): ReactElement {
  ensureSettingsPageStyles();

  const injection = useSettingsPageInjection();
  const t = useT();
  const landing = settingsLandingOf(params);
  // The translator is stable per locale, so the packs are rebuilt only when the
  // locale changes rather than on every render.
  const pack = useMemo(() => settingsCopyFor(t), [t]);
  // The host's own pack wins wholesale: this page does not merge two vocabularies,
  // and a shell that has the catalogue keeps ownership of its wording.
  const compactionCopy = useMemo(() => compactionCopyFor(t), [t]);
  const secretCopy = useMemo(() => secretCopyFor(t), [t]);
  const experimentCopy = useMemo(() => experimentCopyFor(t), [t]);
  const copy = injection.copy ?? pack.copy;
  const recallCopy = injection.recallCopy ?? pack.recallCopy;
  const embeddingCopy: EmbeddingCopyOverrides | undefined =
    injection.embeddingCopy ?? pack.embeddingCopy;
  const { scope } = injection;
  const actions: SettingsPageActions = injection.actions;
  const generation = normalizeGeneration(injection.generation);
  const pair = { actions: actions.main, copy, scope, generation };
  const recall =
    scope === null || actions.recall === undefined ? null : (
      <RecallSection
        scope={scope}
        actions={actions.recall}
        generation={generation}
        copy={recallCopy}
      />
    );
  const embedding =
    scope === null || actions.embedding === undefined ? null : (
      <EmbeddingSection
        scope={scope}
        actions={actions.embedding}
        generation={generation}
        copy={embeddingCopy}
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

  // The engine route is the home's route, so the per-home autostart section
  // belongs beside the host's own home controls inside it. The route is offered
  // when either half exists: a host that supplies the autostart verbs but no home
  // picker still gets a place for the switch, and one that supplies neither
  // keeps the route out of the navigation.
  const autostart =
    actions.autostart === undefined ? null : (
      <AutostartSection actions={actions.autostart} scopeKey={injection.autostartScope ?? ""} />
    );
  const engineOffered = injection.engineSection !== undefined || autostart !== null;
  const engineBody: ReactNode =
    injection.engineSection === undefined ? (
      autostart
    ) : autostart === null ? (
      injection.engineSection
    ) : (
      <>
        {injection.engineSection}
        {autostart}
      </>
    );

  const displayPrefs = useOptionalDisplayPrefs();
  const reminderPreference = useReminderPreferenceReading();
  const renderMathPreference = useRenderMathPreference();
  const displayOffered =
    displayPrefs !== null || reminderPreference !== undefined || renderMathPreference !== undefined;

  // An omitted key is a route this host cannot offer; a `null` value is an
  // offered route that has nothing to draw until a pair is bound. The layout
  // hides the first and says so about the second.
  const pages: SettingsLayoutPages = {
    providers: <SettingsBody key={`providers-${generation}`} {...pair} view="providers" />,
    agents: <SettingsBody key={`agents-${generation}`} {...pair} view="agents" />,
    ...(displayOffered
      ? {
          display: (
            <div className="hz-settings-display">
              {displayPrefs === null ? null : <DisplaySettingsSection />}
              {reminderPreference === undefined && renderMathPreference === undefined ? null : (
                <section className="hz-settings-display__card">
                  {reminderPreference === undefined ? null : (
                    <SystemReminderPreference
                      show={reminderPreference.show}
                      known={reminderPreference.known}
                      onChange={reminderPreference.onChange}
                      failure={reminderPreference.failure}
                    />
                  )}
                  {renderMathPreference === undefined ? null : (
                    <RenderMathPreference reading={renderMathPreference} />
                  )}
                </section>
              )}
            </div>
          ),
        }
      : {}),
    execution:
      scope === null ? null : (
        <SettingsBody
          key={JSON.stringify([generation, scope.agentId, scope.conversationId])}
          {...pair}
          view="session"
        />
      ),
    ...(engineOffered ? { engine: engineBody } : {}),
    ...(actions.recall === undefined ? {} : { recall }),
    ...(actions.hidden === undefined ? {} : { records }),
    ...(actions.embedding === undefined ? {} : { embedding }),
    ...(actions.secrets === undefined
      ? {}
      : {
          secrets:
            scope === null ? null : (
              <SecretSettingsPanel
                key={generation}
                agentId={scope.agentId}
                actions={actions.secrets}
                copy={secretCopy}
              />
            ),
        }),
    ...(actions.compaction === undefined
      ? {}
      : {
          compaction:
            scope === null || injection.compactionScope === undefined ? null : (
              <CompactionSettingsPanel
                agentId={scope.agentId}
                scope={injection.compactionScope}
                actions={actions.compaction}
                copy={compactionCopy}
              />
            ),
        }),
    ...(actions.experiments === undefined
      ? {}
      : {
          experiments: (
            <ExperimentSettingsPanel
              scopeKey={JSON.stringify([generation, scope?.agentId, scope?.conversationId])}
              actions={actions.experiments}
              copy={experimentCopy}
            />
          ),
        }),
    ...(actions.mcpServers === undefined
      ? {}
      : {
          mcpServers:
            scope === null ? null : (
              <McpServersSection
                key={JSON.stringify([generation, scope.agentId])}
                agentId={scope.agentId}
                actions={actions.mcpServers}
              />
            ),
        }),
    ...(actions.hooks === undefined
      ? {}
      : {
          hooks: (
            <HooksSection
              key={`hooks-${generation}`}
              actions={actions.hooks}
              {...(injection.hooksLayers === undefined ? {} : { layers: injection.hooksLayers })}
            />
          ),
        }),
  };

  return (
    <PageSurface scroll="page">
      <div className="hz-settings-layout-container">
        <SettingsLayout
          pages={pages}
          landing={landing}
          visible={visible}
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
        />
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
