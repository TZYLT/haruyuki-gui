/**
 * What the settings page is handed, and what it may ask a host to do.
 *
 * ## Why the page takes an injection at all
 *
 * The page contract gives a page `PageProps` and nothing else, and that shape is
 * signed: adding a field for "the host's settings verbs" would widen every page
 * in both shells for the benefit of one. The verbs therefore arrive through a
 * React context provider mounted by the host above the frame, exactly as the
 * conversation feed and the draft share already do. The page then owns no
 * transport, no bridge and no command id, which is what lets the same page run
 * under the desktop renderer, the editor webview and a test.
 *
 * ## Why there is one injection and not one per body
 *
 * The three delivered bodies read the same session facts from different angles:
 * the session section shows the permission level and the working directory, the
 * recall panel shows the index for the same pair, and the hidden-record reader
 * lists the same agent's records. A host that supplied three separate objects
 * could bind them to three different pairs, and the page would draw one
 * conversation's index beside another conversation's directory while both
 * looked correct. One object, one pair, and the bodies cannot disagree.
 *
 * ## Why the pair is live and not a page parameter
 *
 * A parameter is persisted in the layout document, so a restored settings tab
 * would pin itself to a conversation that may no longer exist and would keep
 * drawing that stale pair as if it were current. The pair is a fact the host
 * owns and can change at any moment (the reader switches conversation, or the
 * connection is rebound), so it arrives in the injection and the bodies follow
 * it. The generation beside it is the host's own reconnect boundary; a page that
 * counted its own would disagree with the host after a reconnect.
 *
 * ## Why a group can be absent
 *
 * `recall` and `hidden` are optional on purpose. The product's rule is that an
 * entry point does not appear when the capability behind it is missing, rather
 * than appearing disabled or announcing itself as coming soon. A host that
 * cannot reach the recall capability omits the group and the page draws no
 * recall section at all. The main group is required: a settings page with no
 * settings verbs would be a page of dead controls.
 *
 * ## Why the injection makes no permission decision
 *
 * The permission level is the delivered settings body's contract, not this
 * page's: the body reads the engine's own lock (`permissionModeLock`), offers a
 * control only for `unlocked`, asks for its explicit second step on the tier that
 * removes every later prompt, and hands the write to `writePermissionMode`. This
 * page carries `actions.main` and the copy through unchanged, so the capability
 * check and the safety check stay in one place and cannot disagree with the
 * control that draws them.
 *
 * What follows is what the page must not do: restate either check as its own,
 * add a second control, or describe the presentation it happens to draw as the
 * finished permission surface. A host that supplies the editor wording and the
 * write verb gets the delivered control; one that does not gets the read-only
 * row. Both are the delivered body's decision.
 */

import type { ReactNode } from "react";

import type {
  SessionScope,
  SettingsMainActions,
  SettingsMainCopy,
} from "../settings-main/index.js";
import type {
  HiddenRecordsActions,
  RecallActions,
  RecallCopyOverrides,
} from "../settings-recall/index.js";

import type { AutostartActions } from "./autostart-state.js";
import type { EmbeddingActions } from "./embedding-state.js";
import type { EmbeddingCopyOverrides } from "./embedding-copy.js";
import type { CompactionScope, CompactionSettingsActions } from "./compaction-settings-state.js";
import type { ExperimentSettingsActions } from "./experiment-settings-state.js";
import type { HooksActions, HooksLayerAccess } from "./hooks-state.js";
import type { McpServersActions } from "./mcp-servers-state.js";
import type { SecretSettingsActions } from "./secret-settings-state.js";

/**
 * The verbs a host injects, one group per delivered body.
 *
 * The groups are not flattened: each one is the surface its module already
 * published, so a host implements three documented interfaces rather than a
 * fourth one invented here.
 */
export interface SettingsPageActions {
  /** Provider, model, agent and session verbs; always required. */
  readonly main: SettingsMainActions;
  /** Recall-index verbs; omit when the host cannot reach the capability. */
  readonly recall?: RecallActions;
  /** The two read-only hidden-record verbs; omit when the capability is absent. */
  readonly hidden?: HiddenRecordsActions;
  readonly secrets?: SecretSettingsActions;
  readonly experiments?: ExperimentSettingsActions;
  readonly compaction?: CompactionSettingsActions;
  /**
   * The per-agent MCP server verbs; omit when the host cannot reach them.
   *
   * Absent means the page draws no MCP route at all, and a route the host offers
   * but has no agent for says so instead of drawing an empty server list. The
   * section itself still renders an unavailable state when a host mounts it
   * without verbs, because a section is also a component a host can place.
   */
  readonly mcpServers?: McpServersActions;
  /**
   * The per-layer hook configuration verbs; omit when the host cannot reach them.
   *
   * Hooks are configuration, never execution: the section reads a layer, edits
   * it and saves it through the host's own confirmation. Absent means the page
   * draws no hooks route at all.
   */
  readonly hooks?: HooksActions;
  /**
   * The per-home login-item verbs; omit when the host has no autostart seam.
   *
   * This is a machine setting rather than an engine setting: the host owns the
   * platform call, and only a shell that can prove which state the machine holds
   * may offer the switch. Absent means the page draws no autostart block at all,
   * which is the product rule for a capability the host cannot provide.
   */
  readonly autostart?: AutostartActions;
  /**
   * The vector-index settings verbs; omit when the host cannot reach them.
   *
   * Nine verbs over the stored settings behind the index: the resolved config,
   * the recorded device, the connection patch and the stored spaces. Absent means
   * the page draws no vector-index section at all, which is the product rule for a
   * capability a host cannot provide.
   */
  readonly embedding?: EmbeddingActions;
}

/**
 * Everything the settings page reads from its host.
 *
 * The host owns this value and re-renders the provider when any part of it
 * changes; the page copies none of it into state, so there is no second copy to
 * go stale.
 */
export interface SettingsPageInjection {
  /** The verbs, grouped by the body that calls them. */
  readonly actions: SettingsPageActions;
  /**
   * How the first-run guide presents the providers a reader can connect.
   *
   * The guide is the one surface that still asks: a shell with a long settings
   * panel asks for `compact`, where an unconfigured provider is a single row that
   * opens one form at a time, and a shell that draws setup as a short page keeps
   * the `forms` default. The settings page itself has no such choice: every route
   * is one section of a grouped layout, so its provider section always draws the
   * search presentation.
   */
  readonly firstRunProviderPresentation?: "forms" | "compact";
  /**
   * The wording for the settings body.
   *
   * Optional because the page can build a pack for the active locale from the
   * shared catalogue, so both shells can mount the same page without each
   * authoring the same sentences. A host with its own translated pack passes the
   * resolved object and replaces the shared pack wholesale; there is no per-field
   * merge, because a half-translated page is harder to notice than an
   * untranslated one. Omitting it and having no catalogue either is not a case:
   * the packs are built from the catalogue the page already links against.
   */
  readonly copy?: SettingsMainCopy;
  /**
   * Copy overrides for the recall and hidden-record bodies.
   *
   * Unsupplied keys keep the recall module's own English defaults, so a host
   * that has no catalogue for them yet passes nothing and does not repeat the
   * module's wording in a second place. The page's own pack resolves the
   * delivered key list for the active locale instead.
   */
  readonly recallCopy?: RecallCopyOverrides;
  /**
   * Copy overrides for the vector-index settings section.
   *
   * The section declares its own closed key set with English defaults, so a host
   * that has no sentences for it passes nothing and the defaults stand. A host
   * with a catalogue passes the pack the page built for the active locale.
   */
  readonly embeddingCopy?: EmbeddingCopyOverrides;
  /**
   * The agent and conversation the settings are shown for.
   *
   * `null` means the host has not bound a session yet. The session section then
   * says nothing has been read, and the two recall sections are not drawn: an
   * index status and a record list both belong to a pair, and drawing either
   * without one would be asking the engine a question with no subject.
   */
  readonly scope: SessionScope | null;
  /** The setup guide's bound runtime when Settings follows a different pane. */
  readonly firstRunScope?: SessionScope | null;
  /**
   * The host's connection generation, when it tracks one.
   *
   * A higher number than the page has seen tells it that a boundary was
   * crossed and every confirmed reading must be re-read. Omitted (or `0`) means
   * the host does not track reconnects; a pair change still invalidates the
   * page's readings on its own.
   */
  readonly generation?: number;
  /** The current engine home and generation, when compaction is available. */
  readonly compactionScope?: CompactionScope;
  /**
   * The host's identity for the engine home the autostart setting belongs to.
   *
   * Autostart is kept per engine home, so a home switch is a different question
   * and the section re-reads rather than carrying the old answer across. The
   * string is opaque to the page: a host composes it from the home and its own
   * connection generation, and a host that tracks neither omits it.
   */
  readonly autostartScope?: string;
  /**
   * The host's own content for the grouped layout's engine route.
   *
   * The engine home is a host fact: each shell resolves it from its own root and
   * owns the native folder picker, so the shared page cannot draw it from engine
   * data alone. The route it belongs to is the layout's engine entry, and this
   * node is that route's body. The page draws no heading, no wording and no
   * conclusion for it: whatever the reader is told about the engine home is the
   * host's sentence.
   *
   * Absent means the host has no engine route to offer, and the layout does not
   * draw the entry at all rather than opening a route with nothing behind it.
   * The first-run surface does not draw it: that surface is not a route and has
   * no group to put a route body in. A host that wants its native home controls
   * in the guide supplies {@link firstRunEngineHomeSection} instead.
   */
  readonly engineSection?: ReactNode;
  /**
   * The host's own engine-home controls, drawn inside the first-run guide.
   *
   * The same host fact as {@link engineSection} and deliberately a second slot
   * rather than that node reused: a host draws the guide or the ordinary page,
   * never both, so the two nodes are never mounted together. The guide is shown
   * before the ordinary page has an agent to describe, and that is exactly when
   * an engine may have answered its agent list with nothing while being unable
   * to finish setup: a reader then needs to adopt the terminal home or pick
   * another one. Only the host owns that picker and the native editor setting
   * behind it, so this package supplies the slot and no button of its own.
   *
   * The guide draws the node above its steps and states nothing about what is
   * inside it. Absent draws nothing, which is the desktop shell's unchanged
   * guide. A host that supplies it keeps `engineSection` for the grouped page,
   * so the ordinary layout still has exactly one engine-home location, inside
   * its Engine group.
   */
  readonly firstRunEngineHomeSection?: ReactNode;
  /**
   * The hooks layers the host grants, and the reason it withholds a write.
   *
   * A host that names nothing lets the page treat every layer as writable, which
   * is the host's own call. A named layer with `readOnly: true` is still read; the
   * section then draws the stored hooks and the host's reason and offers no save
   * control. The page makes no access decision of its own: it passes this through.
   */
  readonly hooksLayers?: readonly HooksLayerAccess[];
}

/**
 * Normalize the host's generation to a non-negative integer.
 *
 * A value that is missing, not finite or negative is treated as "the host does
 * not track reconnects" and reported as `0`, which is also what a host that
 * starts its counter at zero reports. `0` is a real generation: the session
 * machine stamps it verbatim, because both shells refuse a request tagged with a
 * generation they did not issue. A page that needs to invalidate locally after
 * a pair change does so with its own epoch, never by inventing a generation.
 *
 * Absence is normalized rather than given a third state because a host without a
 * counter is not a state either shell can be in: the desktop counts from zero and
 * the editor reads the pair from its own channel. A host that genuinely had no
 * counter would need its own explicit field instead of an overload of `0`, which
 * every consumer would otherwise have to re-derive.
 *
 * @param value the host's value, when it supplied one
 * @returns a non-negative integer
 */
export function normalizeGeneration(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return 0;

  return Math.trunc(value);
}
