/**
 * The window's declared skills, offered to a conversation page's command slot.
 *
 * Why a provider rather than a prop on the transport host
 *   The host is shared by windows that have a skill surface and windows mounted
 *   without one (a bare page in a test, a window whose bridge did not load).
 *   A provider keeps the host's props unchanged and lets a subtree that mounted
 *   without one draw its own "not stated" sentence, which is the same rule the
 *   window's other services follow.
 *
 * Why the value is a declaration and not the four phases
 *   The command transport has one field for this, and its shape is the one the
 *   shared listing takes: `{target, skills, repeated}` when the runtime stated a
 *   list, `null` when it did not. The phases the store keeps -- not stated yet,
 *   stated none, withdrawn, unreadable -- are worded by the surface; handing any
 *   of them on as an empty declaration would tell a reader the agent has no
 *   skills when the runtime may simply not have answered. `stated none` is the
 *   one empty list this builds from, and it stays a declaration.
 *
 * Why the subscription is here
 *   The transport host gains one hook call rather than its own external-store
 *   plumbing, and a frame that changes the declarations asks the host to
 *   recompute the command slot. The store notifies only when the drawing
 *   changes, so a late frame that restates the same list costs no render.
 *
 * What this module does not own
 *   No subscription of its own, no second catalog and no reading of a frame:
 *   {@link WorkspaceAvailableSkills} owns all of that, and this module only
 *   projects its current view into the transport's field.
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import type { ConversationCommandTransport } from "@haruyuki/ui";

import { availableSkillsOf, type WorkspaceAvailableSkills } from "./workspace-available-skills.js";

/** The transport value the page's command surface takes for `/skill ...`. */
export type AvailableSkillsDeclaration = NonNullable<
  ConversationCommandTransport["availableSkills"]
>;

/** Where a subtree reads the window's skill surface; absent means none was mounted. */
const AvailableSkillsContext = createContext<WorkspaceAvailableSkills | null>(null);

/** What {@link AvailableSkillsProvider} takes. */
export interface AvailableSkillsProviderProps {
  /** The pane's own reading of `view.availableSkills`. */
  readonly wiring: WorkspaceAvailableSkills;
  /** The subtree that may draw skills. */
  readonly children: ReactNode;
}

/**
 * Provide the window's skill surface to the page subtree.
 *
 * @param props the store and the subtree
 * @returns the provider element
 */
export function AvailableSkillsProvider(props: AvailableSkillsProviderProps): ReactElement {
  return createElement(AvailableSkillsContext.Provider, { value: props.wiring }, props.children);
}

/** @returns the window's skill surface, or `null` when none was provided */
export function useAvailableSkillsWiring(): WorkspaceAvailableSkills | null {
  return useContext(AvailableSkillsContext);
}

/**
 * The declaration this render may draw, or `null` when there is none.
 *
 * A value rather than a store: the transport field is a declaration, and the
 * four absences the store keeps are not interchangeable with "stated none".
 *
 * @returns the declared list, or `null` for every absence
 */
export function usePageAvailableSkills(): AvailableSkillsDeclaration | null {
  const wiring = useAvailableSkillsWiring();

  // The view object is the store's own and changes only when the drawing does;
  // the declaration is derived from it in a memo so a render does not mint a
  // second answer for the same reading.
  const view = useSyncExternalStore(
    useCallback(
      (listener: () => void) => wiring?.subscribe(listener) ?? ((): void => undefined),
      [wiring],
    ),
    () => wiring?.view() ?? null,
    () => null,
  );

  return useMemo(() => (view === null ? null : availableSkillsOf(view)), [view]);
}

/**
 * Put one declaration on a command slot.
 *
 * The field is set even when the declaration is `null`: "this runtime has not
 * stated a list" is a fact the page words itself, and an absent field would make
 * it indistinguishable from a build that never wired the surface at all.
 *
 * @param commands the slot the window already built
 * @param declared the declaration to offer, or `null`
 * @returns the same slot, with its own field
 */
export function withAvailableSkills(
  commands: ConversationCommandTransport,
  declared: AvailableSkillsDeclaration | null,
): ConversationCommandTransport {
  return { ...commands, availableSkills: declared };
}

/**
 * The skills members one section contributes to a page's command slot.
 *
 * The shell's composition helper spreads every section over the slot it builds
 * (`{...session, ...agent, ...skills, ...maintenance}`), so a section names only
 * its own field: a window without a skill surface contributes nothing and the
 * page words its own absence.
 */
export interface AvailableSkillsSection {
  /** The declaration, or `null` when the runtime stated none or nothing yet. */
  readonly availableSkills: AvailableSkillsDeclaration | null;
}

/**
 * The skills section of a page's command slot.
 *
 * The object is memoised on the declaration so the shell's slot keeps its
 * identity while the drawing does not change; a frame that restates the same
 * list costs no command rebuild.
 *
 * @returns the partial slot this section contributes
 */
export function useAvailableSkillsSection(): AvailableSkillsSection {
  const declared = usePageAvailableSkills();

  return useMemo(() => ({ availableSkills: declared }), [declared]);
}
