/**
 * The workspace's first-run posture, derived from the engine's own status and the
 * three first-run reads.
 *
 * ## What this module owns
 *
 * One question: given what the runtime says (starting, failed, ready) and what the
 * provider, model and agent reads returned, what should the window show? The answer
 * is a small closed set -- reading, failed with a retry, one named gap, or ready
 * with or without a conversation -- and it is a *function* of the facts rather than
 * a cursor somebody advances. When a read settles or the engine changes, the
 * posture moves by itself; there is no second copy of the answer to correct.
 *
 * ## Why the step rules are not restated here
 *
 * `stepOf` and the `settle*` functions are the delivered first-run body's own rules:
 * which section is a gap, and what a settled read means. A second copy of that
 * order would drift the moment the body changed, and then the setup guide and this
 * posture would disagree about whether a workspace is configured. So the rules are
 * imported and used as they are; this module only maps their answer into the states
 * a host draws, and adds the engine dimension the body does not have.
 *
 * The import reaches the first-run module through its source path because the
 * package barrel does not export those helpers yet (see the note above the import).
 *
 * ## Why "could not read" is not "nothing configured"
 *
 * A failed read is a statement about this window's ability to learn, not about the
 * workspace. Drawing it as "no provider" would tell a reader to connect an account
 * they may already have, so a failed read is its own posture with its own retry.
 * A missing thing is reported only after its read says it is missing.
 *
 * ## Why a named gap carries the engine's own names
 *
 * The three gaps have two shapes each: the engine listed nothing, or it listed
 * entries and none of them answers the step. The second shape has no sentence in
 * the catalogue, and inventing one here would put untranslated prose in the
 * window. The candidates are the engine's own display names and handles instead --
 * data, not wording -- so the surface can show what exists without claiming
 * something false.
 *
 * ## How a later first-run overlay attaches
 *
 * The posture is published on the gate (`RuntimeGateState.workspace`) and derived
 * by one function over the facts, so an overlay mounted on the shell's start route
 * reads the same answer instead of making the three reads a second time: it
 * subscribes to the gate, draws the setup guide for a `missing` step and the
 * conversation page for `ready`. Nothing here mounts an overlay, and nothing here
 * assumes where one will sit.
 */

import type {
  AgentRow,
  ModelEntry,
  ProviderRow,
  SettingsFailure,
  SettingsMainActions,
  Settled,
} from "@haruyuki/ui";

import type { RuntimeConversation, RuntimeFailure } from "../shared/runtime.js";

/*
 * The first-run rules are imported from the module that owns them rather than from
 * the `@haruyuki/ui` barrel: the barrel exports the components and the action
 * types, but not `stepOf`, the `settle*` functions or `FirstRunState`. Copying any
 * of them here is the drift this module exists to avoid, so the source module is
 * read directly. When the barrel grows the export, this specifier is the one line
 * to change.
 */
import {
  beginAgentsRead,
  beginModelsRead,
  beginProvidersRead,
  initialFirstRunState,
  settleAgents,
  settleModels,
  settleProviders,
  stepOf,
  type FirstRunState,
  type FirstRunStep,
  type Section,
} from "../../../../packages/ui/src/page/settings-main/first-run.js";

/** Which first-run catalogue one read belongs to. */
export type WorkspaceFirstRunSection = "providers" | "models" | "agents";

/** The step a workspace is on, excluding the settled one. */
export type WorkspaceFirstRunGapStep = Exclude<FirstRunStep, "ready">;

/**
 * What the runtime said the last time the window asked.
 *
 * Three arms rather than a phase plus optional fields because the failure arm is
 * the only one that carries a failure: a reader of this value cannot reach for one
 * that is not there.
 */
export type WorkspaceEngineSnapshot =
  | { readonly phase: "reading" }
  | { readonly phase: "failed"; readonly failure: RuntimeFailure }
  | {
      readonly phase: "ready";
      /**
       * The pair the engine resolved, or `null` when it named none.
       *
       * `null` is not a fault: a fresh home has no conversation until the first
       * send creates one. It only decides whether the workspace is `ready` or
       * `ready-no-conversation`.
       */
      readonly conversation: RuntimeConversation | null;
    };

/** The three reads one first-run pass produces, in the body's own settled shape. */
export interface WorkspaceFirstRunReads {
  readonly providers: Settled<readonly ProviderRow[]>;
  readonly models: Settled<readonly ModelEntry[]>;
  readonly agents: Settled<readonly AgentRow[]>;
}

/** The one thing a reader has to offer the gate. */
export interface WorkspaceFirstRunReader {
  /** @returns all three reads; a rejection means none of them could be read */
  read(): Promise<WorkspaceFirstRunReads>;
}

/** The facts a posture is derived from: the engine's answer and the three reads. */
export interface WorkspaceFirstRunFacts {
  readonly engine: WorkspaceEngineSnapshot;
  readonly firstRun: FirstRunState;
}

/** Why one step is not satisfied, in the terms the engine can answer. */
export interface WorkspaceFirstRunGap {
  /**
   * Which shape the gap has.
   *
   * The `*-listed` kinds mean the engine offered nothing at all; the others mean it
   * offered entries and none of them answers the step.
   */
  readonly kind:
    | "no-provider-listed"
    | "no-provider-configured"
    | "no-model-listed"
    | "no-model-selected"
    | "no-agent"
    | "agent-undecided";
  /** The engine's own display names or handles for the entries it did list. */
  readonly candidates: readonly string[];
}

/** What the window should draw for the workspace right now. */
export type WorkspaceFirstRunStatus =
  | {
      readonly phase: "reading";
      /** Which of the two questions is still open. */
      readonly waitingFor: "engine" | "facts";
    }
  | {
      readonly phase: "failed";
      /** A failed start, which the engine owned. */
      readonly origin: "engine";
      readonly failure: RuntimeFailure;
      /** The engine's own sentence, kept verbatim for the failure page. */
      readonly detail: string;
      /** The failure page's retry asks the status channel again. */
      readonly retryable: true;
    }
  | {
      readonly phase: "failed";
      /** A read this window could not complete, which the host owned. */
      readonly origin: "read";
      readonly section: WorkspaceFirstRunSection;
      readonly failure: SettingsFailure;
      /** The host's own sentence, kept verbatim. */
      readonly detail: string;
      /** The retry asks the reader again, on a new pass. */
      readonly retryable: true;
    }
  | {
      readonly phase: "missing";
      readonly step: WorkspaceFirstRunGapStep;
      readonly gap: WorkspaceFirstRunGap;
    }
  | { readonly phase: "ready-no-conversation" }
  | { readonly phase: "ready" };

/** The posture before anything has been read: the engine is not known to be up. */
export function initialWorkspaceFirstRunFacts(): WorkspaceFirstRunFacts {
  return { engine: { phase: "reading" }, firstRun: initialFirstRunState() };
}

/**
 * Record the engine's answer.
 *
 * Leaving `ready` drops the three reads: they are statements about *that* engine,
 * and a restart may be a different engine with a different home. Keeping them would
 * let a stale "configured" row describe a workspace nobody read. The facts are not
 * re-read here -- the gate starts a read when it sees the next `ready`, so this
 * module stays free of asynchronous work.
 *
 * @param facts the current facts
 * @param engine what the runtime said
 * @returns the facts with the engine replaced
 */
export function withEngine(
  facts: WorkspaceFirstRunFacts,
  engine: WorkspaceEngineSnapshot,
): WorkspaceFirstRunFacts {
  if (sameEngine(facts.engine, engine)) return facts;

  return {
    engine,
    firstRun: engine.phase === "ready" ? facts.firstRun : initialFirstRunState(),
  };
}

/**
 * Mark the three reads as travelling.
 *
 * The three are started together because one pass answers all of them. The
 * `begin*` functions are the body's own single-flight rule, and they move a settled
 * section back to loading, so a pass never shows an old value while its replacement
 * travels.
 *
 * @param facts the current facts
 * @returns the facts with every section loading
 */
export function beginFirstRunReads(facts: WorkspaceFirstRunFacts): WorkspaceFirstRunFacts {
  const firstRun = beginAgentsRead(beginModelsRead(beginProvidersRead(facts.firstRun)));

  return { ...facts, firstRun };
}

/**
 * Apply one pass of reads.
 *
 * @param facts the current facts
 * @param reads what the host answered
 * @returns the facts with each section settled
 */
export function settleFirstRunReads(
  facts: WorkspaceFirstRunFacts,
  reads: WorkspaceFirstRunReads,
): WorkspaceFirstRunFacts {
  const firstRun = settleAgents(
    settleModels(settleProviders(facts.firstRun, reads.providers), reads.models),
    reads.agents,
  );

  return { ...facts, firstRun };
}

/**
 * Apply a pass that never produced an answer.
 *
 * A rejection is not one section's failure: nothing was read, so all three are
 * unknown and all three say so. Marking only one would leave two sections claiming
 * a value this window never obtained on this pass.
 *
 * @param facts the current facts
 * @param failure the reason the pass produced nothing
 * @returns the facts with every section failed
 */
export function failFirstRunReads(
  facts: WorkspaceFirstRunFacts,
  failure: SettingsFailure,
): WorkspaceFirstRunFacts {
  return {
    ...facts,
    firstRun: {
      ...facts.firstRun,
      providers: { state: "failed", failure },
      models: { state: "failed", failure },
      agents: { state: "failed", failure },
    },
  };
}

/**
 * Drop the three reads without touching the engine.
 *
 * Used when the window stops having a reader: the facts it still holds belong to a
 * reader that is gone, and a new one will answer for itself.
 *
 * @param facts the current facts
 * @returns the facts with no read results
 */
export function forgetFirstRunReads(facts: WorkspaceFirstRunFacts): WorkspaceFirstRunFacts {
  return { ...facts, firstRun: initialFirstRunState() };
}

/**
 * Derive the posture the window draws.
 *
 * The order is deliberate and follows the first-run body's own: an engine that is
 * not up is the whole answer, a read that failed is the next one (because it is why
 * nothing else can be said), and only when all three reads have settled does
 * `stepOf` decide between a named gap and `ready`.
 *
 * @param facts the facts recorded so far
 * @returns what the window should draw
 */
export function workspaceFirstRunStatusOf(facts: WorkspaceFirstRunFacts): WorkspaceFirstRunStatus {
  if (facts.engine.phase === "reading") return { phase: "reading", waitingFor: "engine" };

  if (facts.engine.phase === "failed") {
    return {
      phase: "failed",
      origin: "engine",
      failure: facts.engine.failure,
      detail: facts.engine.failure.detail,
      retryable: true,
    };
  }

  const failed = firstFailedSection(facts.firstRun);

  if (failed !== null) {
    return {
      phase: "failed",
      origin: "read",
      section: failed.section,
      failure: failed.failure,
      detail: failed.failure.detail ?? "",
      retryable: true,
    };
  }

  if (!sectionsSettled(facts.firstRun)) return { phase: "reading", waitingFor: "facts" };

  const { providers, models, agents } = facts.firstRun;
  // An existing installation already has an agent for its configured catalogue.
  // It need not pick one in setup each time it opens the workspace.
  const hasConfiguredAgent =
    providers.state === "ready" &&
    providers.value.some((provider) => provider.configured) &&
    models.state === "ready" &&
    models.value.length > 0 &&
    agents.state === "ready" &&
    agents.value.length > 0;
  const step = hasConfiguredAgent ? "ready" : stepOf(facts.firstRun);

  if (step !== "ready") {
    return { phase: "missing", step, gap: gapOf(facts.firstRun, step) };
  }

  return facts.engine.conversation === null
    ? { phase: "ready-no-conversation" }
    : { phase: "ready" };
}

/**
 * Whether two postures are the same answer.
 *
 * The gate publishes on change, and every pass of the watch derives a fresh object;
 * without this comparison the page would re-render for answers it already shows.
 *
 * @param a one posture
 * @param b another posture
 * @returns whether they say the same thing
 */
export function sameWorkspaceFirstRunStatus(
  a: WorkspaceFirstRunStatus,
  b: WorkspaceFirstRunStatus,
): boolean {
  if (a.phase !== b.phase) return false;

  switch (a.phase) {
    case "reading":
      return b.phase === "reading" && a.waitingFor === b.waitingFor;
    case "failed":
      return (
        b.phase === "failed" &&
        a.origin === b.origin &&
        a.detail === b.detail &&
        (a.origin === "engine"
          ? b.origin === "engine" &&
            a.failure.kind === b.failure.kind &&
            a.failure.detail === b.failure.detail
          : b.origin === "read" &&
            a.section === b.section &&
            a.failure.phase === b.failure.phase &&
            a.failure.detail === b.failure.detail)
      );
    case "missing":
      return (
        b.phase === "missing" &&
        a.step === b.step &&
        a.gap.kind === b.gap.kind &&
        a.gap.candidates.length === b.gap.candidates.length &&
        a.gap.candidates.every((candidate, index) => candidate === b.gap.candidates[index])
      );
    case "ready-no-conversation":
    case "ready":
      return true;
  }
}

/**
 * Wrap the settings page's three read verbs as the port the gate polls.
 *
 * One pass, three actions, the order the first-run body uses. A rejection from any
 * of them is handed to the caller as a rejection rather than folded into a
 * per-section failure, because a rejection means the pass produced nothing and the
 * gate reports that once.
 *
 * @param actions the three narrowing reads from the settings action seam
 * @returns the reader the gate attaches
 */
export function firstRunReaderOf(
  actions: Pick<SettingsMainActions, "readProviders" | "readModels" | "readAgents">,
): WorkspaceFirstRunReader {
  return {
    read: async () => {
      const providers = await actions.readProviders();
      const models = await actions.readModels();
      const agents = await actions.readAgents();

      return { providers, models, agents };
    },
  };
}

/** The one failing section, in the order the first-run body asks its questions. */
function firstFailedSection(
  firstRun: FirstRunState,
): { readonly section: WorkspaceFirstRunSection; readonly failure: SettingsFailure } | null {
  if (firstRun.providers.state === "failed") {
    return { section: "providers", failure: firstRun.providers.failure };
  }

  if (firstRun.models.state === "failed") {
    return { section: "models", failure: firstRun.models.failure };
  }

  if (firstRun.agents.state === "failed") {
    return { section: "agents", failure: firstRun.agents.failure };
  }

  return null;
}

/** Whether every section has a value, so `stepOf` can be asked. */
function sectionsSettled(firstRun: FirstRunState): boolean {
  return (
    firstRun.providers.state === "ready" &&
    firstRun.models.state === "ready" &&
    firstRun.agents.state === "ready"
  );
}

/**
 * Name the gap one step is on.
 *
 * @param firstRun the settled first-run state
 * @param step the step `stepOf` returned
 * @returns the gap, with the engine's own names for what it did list
 */
function gapOf(firstRun: FirstRunState, step: WorkspaceFirstRunGapStep): WorkspaceFirstRunGap {
  if (step === "provider") {
    const rows = valueOf(firstRun.providers);

    return {
      kind: rows.length === 0 ? "no-provider-listed" : "no-provider-configured",
      candidates: rows.map((row) => row.displayName),
    };
  }

  if (step === "model") {
    const entries = valueOf(firstRun.models);

    return {
      kind: entries.length === 0 ? "no-model-listed" : "no-model-selected",
      candidates: entries.map((entry) => entry.handle),
    };
  }

  const agents = valueOf(firstRun.agents);

  return agents.length === 0
    ? { kind: "no-agent", candidates: [] }
    : { kind: "agent-undecided", candidates: agents.map((agent) => agent.name ?? agent.id) };
}

/** The value of a settled section; empty when it is not settled. */
function valueOf<T>(section: Section<readonly T[]>): readonly T[] {
  return section.state === "ready" ? section.value : [];
}

/** Whether two engine snapshots say the same thing. */
function sameEngine(a: WorkspaceEngineSnapshot, b: WorkspaceEngineSnapshot): boolean {
  if (a.phase !== b.phase) return false;

  // The failure is compared by identity on purpose: it is the object the main
  // process sent, and a second failure of the same kind is still news.
  if (a.phase === "failed") return b.phase === "failed" && a.failure === b.failure;

  if (a.phase === "ready" && b.phase === "ready") return samePair(a.conversation, b.conversation);

  return true;
}

/** Whether two pairs address the same conversation, including the "none" pair. */
function samePair(a: RuntimeConversation | null, b: RuntimeConversation | null): boolean {
  if (a === null || b === null) return a === b;

  return a.agentId === b.agentId && a.conversationId === b.conversationId;
}
