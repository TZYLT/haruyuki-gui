/**
 * The desktop pane's memory-store section: `/memory memfs …` and
 * `/memory remote …`.
 *
 * ## Why it drives the memory page's own route
 *
 * Both words are the lifecycle verbs the memory page mounts. That page reaches
 * the engine through `memory-transport` — one claim, one channel, one table of
 * operations the main process re-resolves through the ledger — and a command
 * that reached the same store by another path would be a second answer to the
 * same question. So this section builds the page's transport over the pane's
 * bridge, decodes its answers with the page's own mapper
 * (`memory-lifecycle-actions`), and prints the page's own receipt wording. It
 * adds no main-process verb and no second reading of the store.
 *
 * ## Why a write asks the window first
 *
 * The page asks its confirmation before it sends: disarmable, in place, and only
 * from the confirming act does the request leave. A command line has no in-place
 * block, so the question is the window's own modal — the same native question
 * the settings page's destructive actions ask. The question is the page's
 * sentence, word for word, with the rows the page draws; a dismissed question
 * sends nothing and says so.
 *
 * ## Why "off" is never read from the folder
 *
 * The engine keeps the `.git` directory after a disable, and its listing still
 * reports the store as initialized. So the state printed here is the disable
 * answer's own facts; this section never reads the listing to decide it, and a
 * test pins that no listing read is sent for any of the words.
 *
 * ## Why the claim is read at press time
 *
 * A re-bind replaces the token, and a token captured when the section was built
 * would belong to a conversation the reader has left. The pane supplies a
 * reader, not a value, exactly as the topic, search and dream sections do.
 */

import {
  MEMORY_MEMFS_COMMAND_PATH,
  MEMORY_REMOTE_COMMAND_PATH,
  MEMORY_REMOTE_NOT_STORED,
  createDomainActionCatalog,
  memoryStoreConfirmationOf,
  memoryStoreDeclinedReceipt,
  memoryStoreReceipt,
  readMemoryStoreCommandArguments,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type MemoryLifecycleActions,
  type MemoryLifecycleFailure,
  type MemoryLifecycleResult,
  type MemoryStorePlan,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import { memoryLifecycleActionsOf } from "./memory-lifecycle-actions.js";
import {
  createMemoryTransport,
  type MemoryBridgeSurface,
  type MemoryPaneClaim,
} from "./memory-transport.js";

/** The canonical paths, in the spellings the command tree declares. */
export const MEMORY_STORE_COMMAND_PATHS = Object.freeze({
  memfs: MEMORY_MEMFS_COMMAND_PATH,
  remote: MEMORY_REMOTE_COMMAND_PATH,
} as const);

/**
 * The words this build runs.
 *
 * Both are one action because each path carries a verb window of its own; the
 * gate is the strongest effect either word can have (a reset, a push), and a
 * read through the same path passes it, which is the safe direction.
 */
const MEMORY_STORE_ACTIONS: DomainActionGroup = {
  domain: "memory-store",
  actions: [
    { action: "memfs", kind: "write", path: MEMORY_STORE_COMMAND_PATHS.memfs },
    { action: "remote", kind: "write", path: MEMORY_STORE_COMMAND_PATHS.remote },
  ],
};

/** The typed table this section advertises. */
export const DESKTOP_MEMORY_STORE_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(MEMORY_STORE_ACTIONS);

/** The confirmed pair the request is filed under, and the receipt names. */
export interface MemoryStoreCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The window's own question, injected so a test can answer it. */
export type MemoryCommandConfirm = (question: string) => boolean | Promise<boolean>;

/** What the window supplies to build one pane's section. */
export interface MemoryStoreCommandInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: MemoryBridgeSurface | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: MemoryStoreCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /** The window's modal; absent falls back to the browser's own. */
  readonly confirm?: MemoryCommandConfirm;
}

/** The sentence a pane without a claim is refused with. */
const NO_CLAIM_TEXT =
  "this pane has no confirmed conversation claim, so nothing was sent. Open the conversation in this pane, then run the command again.";

/** The sentence a build whose route carries no lifecycle verb is refused with. */
const NO_ROUTE_TEXT = "this window's memory route carries no store lifecycle, so nothing was sent.";

/** The sentence a verb this build does not mount is refused with. */
const NO_VERB_TEXT =
  "this window's memory route does not carry that lifecycle verb, so nothing was sent.";

/** The window's modal, or a decline when there is no window to raise one in. */
function windowConfirm(question: string): boolean {
  if (typeof window === "undefined") return false;

  try {
    return window.confirm(question);
  } catch {
    return false;
  }
}

/** @param text the sentence a receipt carries @returns the completed result */
function completed(text: string): ReloadCommandResult {
  return { kind: "completed", output: text };
}

/**
 * Classify one settled failure.
 *
 * A failure that proves nothing was sent keeps the reader's line: the request
 * was refused before it left, and retyping it is the only way to retry. A
 * failure whose answer was lost — a timeout, a dropped transport, an answer this
 * build could not read — is `unknown` instead, because claiming nothing happened
 * would invite a retry that may be the second write.
 *
 * @param failure the answer's classified failure
 * @returns the refusal, or the unknown arm
 */
function resultOfFailure(failure: MemoryLifecycleFailure): ReloadCommandResult {
  return failure.code === "transport" || failure.code === "unknown"
    ? { kind: "unknown" }
    : { kind: "refused", reason: failure.message };
}

/** One composed route: the page's verbs and the scope every receipt names. */
interface ComposedRoute {
  readonly actions: MemoryLifecycleActions;
  readonly scope: string;
}

/** What building the route for one press answered. */
type RouteReading =
  | { readonly kind: "ready"; readonly route: ComposedRoute }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * Build the pane's memory section.
 *
 * @param input the presence bridge, the pane's binding and claim reader, and the
 *   window's confirmation
 * @returns the section, or `undefined` when no binding or bridge is settled
 */
export function buildMemoryStoreCommandSection(
  input: MemoryStoreCommandInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const confirm: MemoryCommandConfirm = input.confirm ?? windowConfirm;

  /** @returns the transport claim this press would send under */
  const claimOf = (): MemoryPaneClaim | null => {
    const token = input.claim();

    return token === null
      ? null
      : { token, agentId: binding.agentId, conversationId: binding.conversationId };
  };

  const routeOf = (): RouteReading => {
    const claim = claimOf();

    if (claim === null) return { kind: "refused", reason: NO_CLAIM_TEXT };

    const actions = memoryLifecycleActionsOf(createMemoryTransport({ bridge, claim }));

    return actions === undefined
      ? { kind: "refused", reason: NO_ROUTE_TEXT }
      : {
          kind: "ready",
          route: { actions, scope: `${binding.agentId}/${binding.conversationId}` },
        };
  };

  /** @param question the page's own sentence @returns whether the reader agreed */
  const asked = async (question: string): Promise<boolean> => {
    try {
      return await confirm(question);
    } catch {
      // A modal that could not be raised is not a yes.
      return false;
    }
  };

  const settled = (
    route: ComposedRoute,
    plan: MemoryStorePlan,
    result: MemoryLifecycleResult,
  ): ReloadCommandResult =>
    result.ok
      ? completed(memoryStoreReceipt(plan, result.outcome, route.scope))
      : resultOfFailure(result.failure);

  const run = async (path: string, args: string): Promise<ReloadCommandResult> => {
    const reading = readMemoryStoreCommandArguments(path, args);

    if (!reading.ok) return { kind: "refused", reason: reading.reason };

    const plan = reading.plan;
    const routeReading = routeOf();

    if (routeReading.kind === "refused") return { kind: "refused", reason: routeReading.reason };

    const route = routeReading.route;
    const { actions } = route;

    switch (plan.kind) {
      case "enable":
        return actions.enable === undefined
          ? { kind: "refused", reason: NO_VERB_TEXT }
          : settled(route, plan, await actions.enable());
      case "sync":
        return actions.sync === undefined
          ? { kind: "refused", reason: NO_VERB_TEXT }
          : settled(route, plan, await actions.sync());
      case "disable": {
        if (actions.disable === undefined) return { kind: "refused", reason: NO_VERB_TEXT };
        if (!(await asked(memoryStoreConfirmationOf(plan)))) {
          return completed(memoryStoreDeclinedReceipt(plan, route.scope));
        }

        return settled(route, plan, await actions.disable());
      }
      case "reset": {
        if (actions.planReset === undefined || actions.reset === undefined) {
          return { kind: "refused", reason: NO_VERB_TEXT };
        }

        // The page reads the plan before it asks, so the confirmation names what
        // would be replaced rather than asking blind.
        const planned = await actions.planReset();

        if (!planned.ok) return resultOfFailure(planned.failure);

        if (!(await asked(memoryStoreConfirmationOf(plan, { resetPlan: planned.plan })))) {
          return completed(memoryStoreDeclinedReceipt(plan, route.scope));
        }

        return settled(route, plan, await actions.reset(planned.plan));
      }
      case "remote-status":
        return actions.remoteStatus === undefined
          ? { kind: "refused", reason: NO_VERB_TEXT }
          : settled(route, plan, await actions.remoteStatus());
      case "remote-set": {
        if (actions.remoteSet === undefined) return { kind: "refused", reason: NO_VERB_TEXT };
        if (!(await asked(memoryStoreConfirmationOf(plan, { url: plan.url })))) {
          return completed(memoryStoreDeclinedReceipt(plan, route.scope));
        }

        return settled(route, plan, await actions.remoteSet(plan.url));
      }
      case "remote-unset":
      case "remote-push": {
        if (actions.remoteStatus === undefined) return { kind: "refused", reason: NO_VERB_TEXT };

        const read = await actions.remoteStatus();

        if (!read.ok) return resultOfFailure(read.failure);

        // The question names the remote the verb would act on, as the page's own
        // confirmation does; with nothing stored there is nothing to ask about.
        const remote = read.outcome;
        const url = remote.kind === "remote" ? remote.url : null;
        const stored = remote.kind === "remote" && remote.configured && url !== null;

        if (!stored) return { kind: "refused", reason: MEMORY_REMOTE_NOT_STORED };

        if (!(await asked(memoryStoreConfirmationOf(plan, { url })))) {
          return completed(memoryStoreDeclinedReceipt(plan, route.scope));
        }

        if (plan.kind === "remote-unset") {
          return actions.remoteUnset === undefined
            ? { kind: "refused", reason: NO_VERB_TEXT }
            : settled(route, plan, await actions.remoteUnset());
        }

        return actions.remotePush === undefined
          ? { kind: "refused", reason: NO_VERB_TEXT }
          : settled(route, plan, await actions.remotePush());
      }
    }
  };

  return domainActionSection({
    catalog: DESKTOP_MEMORY_STORE_CATALOG,
    run: (action: DomainAction, args: string): Promise<ReloadCommandResult> =>
      run(action.path, args),
  });
}
