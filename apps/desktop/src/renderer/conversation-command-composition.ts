/**
 * One pane's command slot, composed from the families that contribute to it.
 *
 * Why sections rather than one growing transport
 *   A conversation page reads a single `commands` slot: it knows which path the
 *   reader typed and asks that slot whether this pane can run it. The shell, on
 *   the other hand, wires several unrelated families -- session verbs, agent
 *   verbs, maintenance verbs, runtime-declared mods and a skills declaration --
 *   and each of them is built by a module that knows nothing about the others.
 *   Without a stated composition point every new family edits the transport host
 *   again and restates the same "does this path belong to me" dispatch, which is
 *   exactly how two families come to disagree about one binding.
 *
 * What a section is
 *   The partial of the slot one family contributes: the paths it supports, the
 *   run it performs, the runtime words it adds to the menu, and any data field
 *   the page reads straight off the slot (`availableSkills`, and the settings
 *   entry the host states once for the pane). A section may be data-only, and a
 *   window without a family simply contributes nothing.
 *
 * How the composition treats each member
 *   - data fields are merged in section order, so a later section that states a
 *     field replaces an earlier one and a section that states none changes
 *     nothing;
 *   - `runtimeWords` are concatenated in section order, because the menu shows
 *     every family's words and none of them replaces another;
 *   - `supports` is the union: the page may run a path if any family advertises
 *     it;
 *   - `run` is dispatched to the first family that advertises the path, and a
 *     path no family advertises falls to the last family that has a run at all.
 *     That family refuses it in its own words rather than the page inventing a
 *     reason for a path nobody claimed.
 *
 * What this module deliberately does not do
 *   It builds no transport, reads no store and names no channel: the families
 *   own their facts, and this file only decides which of them answers one press.
 *   The receipt key is composed here from the host's four binding facts so one
 *   binding's progress stays under one key whichever family produced it.
 */

import {
  conversationCommandScopeKey,
  type ConversationCommandTransport,
  type ReloadCommandResult,
} from "@haruyuki/ui";

/** The four binding facts a receipt key is composed from. */
export interface PaneCommandScope {
  /** The engine home the window reads, or `null` when it cannot name one. */
  readonly homeId: string | null;
  /** Which activation of that home the window is serving, or `null`. */
  readonly connectionGeneration: string | null;
  /** The agent that owns the conversation, or `null` before one is bound. */
  readonly agentId: string | null;
  /** The conversation the page shows, or `null` before one is bound. */
  readonly conversationId: string | null;
}

/**
 * One family's contribution to a pane's command slot.
 *
 * Every member is optional: a family that only states a data field contributes
 * that field and nothing else, and a family that has no words to add contributes
 * no menu entry.
 */
export interface PaneCommandSection {
  /** Whether this family may run one path. */
  readonly supports?: (path: string) => boolean;
  /** Run one path this family advertised. */
  readonly run?: (path: string, args: string) => Promise<ReloadCommandResult>;
  /** The runtime words this family adds to the menu. */
  readonly runtimeWords?: ConversationCommandTransport["runtimeWords"];
  /** The skill declaration the page reads straight off the slot. */
  readonly availableSkills?: ConversationCommandTransport["availableSkills"];
  /** The settings entry this family states for the whole pane. */
  readonly settings?: ConversationCommandTransport["settings"];
}

/**
 * Read one built transport as a section, so a module that still returns a whole
 * transport can be composed without being rewritten first.
 *
 * The scope key and the run's binding are deliberately dropped: the composition
 * composes one key from the host's facts, and a family does not get a second
 * spelling of it.
 *
 * @param transport the family's transport, when it has one
 * @returns the section, or `undefined` when the family contributes nothing
 */
export function sectionOf(
  transport: ConversationCommandTransport | undefined,
): PaneCommandSection | undefined {
  if (transport === undefined) return undefined;

  return {
    supports: transport.supports,
    run: transport.run,
    ...(transport.runtimeWords === undefined ? {} : { runtimeWords: transport.runtimeWords }),
    ...(transport.availableSkills === undefined
      ? {}
      : { availableSkills: transport.availableSkills }),
    ...(transport.settings === undefined ? {} : { settings: transport.settings }),
  };
}

/** @param section one contribution @returns whether it can answer a run at all */
function hasRun(section: PaneCommandSection): boolean {
  return section.run !== undefined;
}

/**
 * Compose the families into the one slot a page reads.
 *
 * @param scope the host's four binding facts, for the receipt key
 * @param sections the families, in dispatch order
 * @returns the slot, or `undefined` when no family contributes anything
 */
export function composePaneCommands(
  scope: PaneCommandScope,
  ...sections: readonly (PaneCommandSection | undefined)[]
): ConversationCommandTransport | undefined {
  const answering: PaneCommandSection[] = [];
  const words: NonNullable<ConversationCommandTransport["runtimeWords"]>[number][] = [];
  let skills: ConversationCommandTransport["availableSkills"];
  let settings: ConversationCommandTransport["settings"];

  for (const section of sections) {
    if (section === undefined) continue;

    if (section.runtimeWords !== undefined) words.push(...section.runtimeWords);

    // A section that answers a path is what makes the slot runnable at all: a
    // data-only section (a skills declaration, say) must not hand a pane a
    // command slot it cannot run anything from.
    if (section.supports !== undefined || section.run !== undefined) answering.push(section);

    // Spread semantics for the data fields a page reads off the slot: the last
    // section that states one is the one the page draws.
    if (section.availableSkills !== undefined) skills = section.availableSkills;
    if (section.settings !== undefined) settings = section.settings;
  }

  if (answering.length === 0) return undefined;

  const runners = answering.filter(hasRun);

  return {
    scopeKey: conversationCommandScopeKey(scope),
    ...(words.length === 0 ? {} : { runtimeWords: words }),
    ...(skills === undefined ? {} : { availableSkills: skills }),
    ...(settings === undefined ? {} : { settings }),
    supports: (path) => answering.some((section) => section.supports?.(path) === true),
    run: (path, args) => {
      const owner = answering.find(
        (section) => section.supports?.(path) === true && section.run !== undefined,
      );

      if (owner !== undefined && owner.run !== undefined) return owner.run(path, args);

      // No family advertises this path. The last family that can answer refuses
      // it in its own words instead of the page inventing a reason for a path
      // nobody claimed; a slot with no family at all cannot be reached here.
      const fallback = runners[runners.length - 1];

      return fallback?.run === undefined
        ? Promise.resolve({ kind: "refused", reason: null })
        : fallback.run(path, args);
    },
  };
}
