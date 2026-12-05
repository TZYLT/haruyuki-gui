/**
 * The typed domain actions a page may run, and the one place they are declared.
 *
 * Why this table exists
 *   The command tree says what a reader may type and what arguments a line
 *   carries; it does not say what answering one costs the host. A reading returns
 *   data, a write changes state and needs the write gate, and an open-page action
 *   finishes by showing a page. Without a stated table every shell decides that
 *   per family, and the same path can be drawn as a reading in one shell and as a
 *   write in the other.
 *
 * What a declaration is
 *   A domain and an action name, the canonical path the channel carries, and the
 *   kind of gate the action passes. An `open-page` action also names the page it
 *   opens, and that page must be one the shared catalogue defines: an action that
 *   finishes by showing a page nobody registers is a path with no destination.
 *
 * Why the catalogue is built rather than imported as a list
 *   Registration is the moment a mistake is still cheap. Two declarations of one
 *   path, two declarations of one `domain.action`, a malformed identifier or an
 *   `open-page` action without a page are all refused when the table is built,
 *   which in a shell is module load: a declaration bug fails the build's own test
 *   run instead of surfacing as "the command did nothing" for one reader.
 *
 * What this module deliberately does not do
 *   It runs nothing, reads no engine, holds no copy and knows no shell. It is the
 *   shape a domain's own declarations are checked against; the domain module owns
 *   the handler and the shell owns the transport.
 */

import { PAGE_IDS, type PageId } from "../contract.js";

/**
 * The gate a host passes before it runs an action.
 *
 * - `read` answers from state and changes nothing;
 * - `write` changes engine or host state, so it passes the write gate first;
 * - `open-page` finishes by navigating this shell to a page.
 *
 * A command with more than one effect is declared by the strongest gate it needs,
 * not by every effect it has: the kind is one decision a host can check, not a
 * description.
 */
export type DomainActionKind = "read" | "write" | "open-page";

/** Every kind, in the order a surface would present them. */
export const DOMAIN_ACTION_KINDS: readonly DomainActionKind[] = Object.freeze([
  "read",
  "write",
  "open-page",
]);

/**
 * One action a domain contributes.
 *
 * The domain is stated once, on {@link DomainActionGroup}; an entry names only
 * the part that belongs to it.
 */
export interface DomainActionEntry {
  /** The action id inside its domain; `recall-status` for the recall reading. */
  readonly action: string;
  /** The gate this action passes. */
  readonly kind: DomainActionKind;
  /** The canonical path the command channel carries for this action. */
  readonly path: string;
  /** The page an `open-page` action opens; absent for the other kinds. */
  readonly page?: PageId;
}

/** One domain's contribution: its id and every action it declares. */
export interface DomainActionGroup {
  /** The domain id; the first half of every action's typed name. */
  readonly domain: string;
  /** The actions this domain contributes. */
  readonly actions: readonly DomainActionEntry[];
}

/** One declared action, as the catalogue hands it back. */
export interface DomainAction {
  /** The domain the action belongs to. */
  readonly domain: string;
  /** The action id inside its domain. */
  readonly action: string;
  /** The gate this action passes. */
  readonly kind: DomainActionKind;
  /** The canonical path the command channel carries for this action. */
  readonly path: string;
  /** The page an `open-page` action opens; absent for the other kinds. */
  readonly page?: PageId;
}

/** The closed table one build runs its typed actions from. */
export interface DomainActionCatalog {
  /** Every declared action, in declaration order. */
  readonly actions: readonly DomainAction[];
  /**
   * @param path a canonical path
   * @returns whether this build declared an action for it
   */
  has(path: string): boolean;
  /**
   * @param path a canonical path
   * @returns the action it names, or `undefined` when nothing declared it
   */
  get(path: string): DomainAction | undefined;
  /**
   * @param kind one gate
   * @returns every action that passes it, in declaration order
   */
  byKind(kind: DomainActionKind): readonly DomainAction[];
  /**
   * @param domain a domain id
   * @param action an action id inside it
   * @returns the canonical path of that action, or `undefined`
   */
  pathOf(domain: string, action: string): string | undefined;
}

/** The answer to reading one untrusted action reference. */
export type DomainActionReading =
  | { readonly ok: true; readonly action: DomainAction }
  | {
      readonly ok: false;
      /** One sentence naming what could not be read. */
      readonly reason: string;
    };

/** A domain id or action id: lower-case words joined by hyphens. */
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** A canonical path: lower-case words joined by single spaces, dots inside one. */
const PATH = /^[a-z][a-z0-9.-]*(?: [a-z][a-z0-9.-]*)*$/;

/** Separates the two halves of a typed name; no id can contain it. */
const KEY_SEPARATOR = "\u0000";

/** The set of pages the shared catalogue defines, for the page half of a check. */
const KNOWN_PAGES: ReadonlySet<string> = new Set(PAGE_IDS);

/**
 * Refuse one malformed declaration.
 *
 * @param message what is wrong, naming the value
 * @returns never; the throw is the refusal
 */
function refuse(message: string): never {
  throw new Error(`domain action declaration: ${message}`);
}

/**
 * Check one entry against the grammar and the page catalogue.
 *
 * @param domain the domain it belongs to
 * @param entry the declaration
 * @returns the frozen action
 */
function readEntry(domain: string, entry: DomainActionEntry): DomainAction {
  if (!ID.test(domain)) refuse(`"${domain}" is not a domain id`);

  if (!ID.test(entry.action)) {
    refuse(`"${entry.action}" is not an action id in domain "${domain}"`);
  }

  if (!PATH.test(entry.path)) {
    refuse(`"${entry.path}" is not a canonical path in domain "${domain}"`);
  }

  if (!DOMAIN_ACTION_KINDS.includes(entry.kind)) {
    refuse(`"${String(entry.kind)}" is not a domain action kind`);
  }

  if (entry.kind === "open-page") {
    if (entry.page === undefined) {
      refuse(`the open-page action "${entry.path}" names no page`);
    }

    if (!KNOWN_PAGES.has(entry.page)) {
      refuse(`the open-page action "${entry.path}" names the unknown page "${entry.page}"`);
    }
  } else if (entry.page !== undefined) {
    refuse(`the ${entry.kind} action "${entry.path}" names a page it cannot open`);
  }

  return Object.freeze({
    domain,
    action: entry.action,
    kind: entry.kind,
    path: entry.path,
    ...(entry.page === undefined ? {} : { page: entry.page }),
  });
}

/**
 * Build the closed action table one build runs from.
 *
 * Every group is validated and the whole table is frozen, so a declaration added
 * later cannot widen a table that is already serving a page.
 *
 * @param groups the domains, in declaration order
 * @returns the catalogue every other reader shares
 */
export function createDomainActionCatalog(
  ...groups: readonly DomainActionGroup[]
): DomainActionCatalog {
  const actions: DomainAction[] = [];
  const byPath = new Map<string, DomainAction>();
  const byName = new Map<string, DomainAction>();

  for (const group of groups) {
    if (!ID.test(group.domain)) refuse(`"${group.domain}" is not a domain id`);

    for (const entry of group.actions) {
      const action = readEntry(group.domain, entry);
      const name = `${action.domain}${KEY_SEPARATOR}${action.action}`;

      if (byPath.has(action.path)) {
        refuse(`two actions declare the path "${action.path}"`);
      }

      if (byName.has(name)) {
        refuse(`two actions declare "${action.domain}.${action.action}"`);
      }

      actions.push(action);
      byPath.set(action.path, action);
      byName.set(name, action);
    }
  }

  const frozen = Object.freeze(actions);

  return Object.freeze({
    actions: frozen,
    has: (path: string): boolean => byPath.has(path),
    get: (path: string): DomainAction | undefined => byPath.get(path),
    byKind: (kind: DomainActionKind): readonly DomainAction[] =>
      frozen.filter((action) => action.kind === kind),
    pathOf: (domain: string, action: string): string | undefined =>
      byName.get(`${domain}${KEY_SEPARATOR}${action}`)?.path,
  });
}

/**
 * Read one untrusted reference to a declared action.
 *
 * The channel carries a canonical path; a typed request may name its action as
 * `{domain, action}` instead, and the same object may carry the action's own
 * payload under `input`. Anything else is refused rather than searched for, so a
 * path a page made up cannot reach a handler by accident.
 *
 * @param catalog the table this build runs
 * @param raw whatever named an action: a path string or a typed reference
 * @returns the action, or the reason the reference named none
 */
export function readDomainAction(catalog: DomainActionCatalog, raw: unknown): DomainActionReading {
  if (typeof raw === "string") {
    const action = catalog.get(raw);

    return action === undefined
      ? { ok: false, reason: `"${raw}" is not a declared domain action path` }
      : { ok: true, action };
  }

  if (typeof raw !== "object" || raw === null) {
    return { ok: false, reason: "the action reference is neither a path nor a typed reference" };
  }

  const record = raw as Record<string, unknown>;
  const path = record["path"];

  if (typeof path === "string") {
    const action = catalog.get(path);

    return action === undefined
      ? { ok: false, reason: `"${path}" is not a declared domain action path` }
      : { ok: true, action };
  }

  const domain = record["domain"];
  const name = record["action"];

  if (typeof domain !== "string" || typeof name !== "string") {
    return { ok: false, reason: "the typed action reference names no domain and action" };
  }

  const action = catalog.actions.find(
    (candidate) => candidate.domain === domain && candidate.action === name,
  );

  return action === undefined
    ? { ok: false, reason: `"${domain}.${name}" is not a declared domain action` }
    : { ok: true, action };
}
