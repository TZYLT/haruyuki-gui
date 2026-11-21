/**
 * The page registry.
 *
 * One mutable map behind a read-mostly interface: pages register once, at
 * startup, and the host looks them up by id afterwards. The map is private and
 * `list()` hands out a copy, because the returned array is `readonly` only to
 * TypeScript -- a caller that reordered the backing collection would change the
 * order the page picker and the default layout depend on.
 *
 * Validation lives here rather than at each call site because the rules are the
 * registry's own invariants: a bad entry makes every layout that mentions it
 * wrong, so the failure has to be loud at startup instead of a blank container
 * later. Messages name the offending id so a typo is findable without a
 * debugger.
 *
 * Host-specific rules stay out. A dock needs zones and a minimum width; a panel
 * host needs neither. Those come in through the hooks and run on top of the
 * shared checks, which is also why the registry is generic in the host's
 * definition type: the shared half is the same everywhere, the placement half is
 * not.
 */

import type { PageDefinition, PageRegistry, PageRegistryHooks, PageRequirement } from "./types.js";

/**
 * The id grammar.
 *
 * Lowercase letters, digits and interior hyphens, starting with a letter. An id
 * is written into the host's document and read by versions that do not share
 * this registry, so it is treated as a filename-like token: case-folding and
 * punctuation variants would let "Nav" and "nav" become two pages that save
 * documents the other build cannot resolve.
 */
const PAGE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

/**
 * The requirement names this build understands.
 *
 * A runtime set as well as a type, because a definition can arrive from
 * JavaScript: an unknown requirement would otherwise mean "the host does not
 * have it", the page would silently never register, and the entry point that
 * should have appeared would just be missing.
 */
const REQUIREMENTS: ReadonlySet<string> = new Set<PageRequirement>([
  "terminal",
  "file-tree",
  "dock-split",
  "popout",
]);

/**
 * Reject a definition with a message a page author can act on.
 *
 * @param message what is wrong, in one sentence
 * @throws always
 */
function reject(message: string): never {
  throw new Error(`page registry: ${message}`);
}

/**
 * Check the rules that hold on every host.
 *
 * Ordered cheapest-and-most-fundamental first: an id that cannot be spelled is a
 * different mistake from an unknown requirement, and reporting the first failure
 * keeps the message specific.
 *
 * @param definition the entry about to be stored
 * @param registered the ids already in this registry
 */
function assertPageDefinition(
  definition: PageDefinition,
  registered: ReadonlyMap<string, unknown>,
): void {
  if (!PAGE_ID_PATTERN.test(definition.id)) {
    reject(`id "${definition.id}" must match ${String(PAGE_ID_PATTERN)}`);
  }

  if (registered.has(definition.id)) {
    reject(`id "${definition.id}" is already registered`);
  }

  if (definition.titleKey.trim() === "") {
    reject(`page "${definition.id}" needs a non-empty titleKey`);
  }

  if (definition.icon.trim() === "") {
    reject(`page "${definition.id}" needs a non-empty icon`);
  }

  for (const requirement of definition.requires ?? []) {
    if (!REQUIREMENTS.has(requirement)) {
      reject(`page "${definition.id}" declares unknown requirement "${requirement}"`);
    }
  }
}

/**
 * Create an empty registry.
 *
 * Hooks run in a fixed order: the shared checks, then the host's `fill` so the
 * host's `check` sees the completed entry, then `check`. A host that validates a
 * field it also defaults can therefore do both without repeating the default.
 *
 * @param hooks the host's own rules, or nothing for the shared contract alone
 * @returns a registry with no pages; registrations are private to the instance
 */
export function createPageRegistry<E extends object = object>(
  hooks: PageRegistryHooks<E> = {},
): PageRegistry<E> {
  const definitions = new Map<string, PageDefinition & E>();

  return {
    register<P extends object>(definition: PageDefinition<P> & Partial<E>): void {
      const given = definition as unknown as PageDefinition & Partial<E>;

      assertPageDefinition(given, definitions);

      const filled = hooks.fill?.(given) ?? {};
      const entry = {
        ...given,
        ...filled,
        allowMultiple: given.allowMultiple ?? true,
        requires: given.requires ?? [],
      } as PageDefinition & E;

      hooks.check?.(entry, definitions);

      // The cast only removes `Readonly` from `Object.freeze`: the entry is a
      // `PageDefinition & E` before it is frozen, and the map cannot store the
      // readonly view of the same object.
      definitions.set(entry.id, Object.freeze(entry) as PageDefinition & E);
    },

    get(id: string): (PageDefinition & E) | undefined {
      return definitions.get(id);
    },

    /**
     * Every page, in registration order.
     *
     * @returns a fresh array; mutating it cannot change the registry
     */
    list(): readonly (PageDefinition & E)[] {
      return [...definitions.values()];
    },

    has(id: string): boolean {
      return definitions.has(id);
    },
  };
}
