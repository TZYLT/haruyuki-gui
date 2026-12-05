/**
 * The maintenance records route: the background-process list and its stop.
 *
 * One channel for the two verbs, because both answer with the pane's own
 * confirmed binding and both are filed under the same receipt: a list and the
 * stop the list enables are two questions about one scope, and a page that asked
 * one after the other must not have to name two routes.
 *
 * The name lives here so the preload allowlist, the main-process registrar and
 * the renderer cannot drift: the preload refuses a name it cannot find, which is
 * what a route that works in the main process and not from the page looks like.
 *
 * The request and reply shapes are declared beside the name for the same reason
 * the other domain channels declare theirs: the main process answers this one and
 * the renderer asks it, and neither side may value-import the Node package that
 * owns the engine client. The row shape is imported as a type from that package
 * for the opposite reason: a second declaration of what a row is would drift from
 * the projection the main process sends.
 */

import type { BackgroundProcessProblem, BackgroundProcessRow } from "@haruyuki/core";

/** The one channel the maintenance records travel on. */
export const MAINTENANCE_RECORDS_CHANNEL = "bridge:control.maintenance.records";

/**
 * The verified binding a request is filed under.
 *
 * Every field is the host's own fact: the claim attributes the request to one
 * pane, the pair names what that pane shows, and the scope names the connection
 * it was read under. A request without all of them is refused before anything is
 * sent.
 */
export interface MaintenanceRecordsTarget {
  readonly agentId: string;
  readonly conversationId: string;
  readonly scope: {
    /** The engine home token, as the runtime published it. */
    readonly home: string;
    /** The connection generation the pane's claim was verified under. */
    readonly generation: number;
  };
}

/**
 * One request over the route.
 *
 * A union rather than one loose shape, so a stop cannot be sent without the
 * process it names and a list cannot carry one.
 */
export type MaintenanceRecordsWireRequest =
  | {
      readonly verb: "bgList";
      readonly claim: string;
      readonly target: MaintenanceRecordsTarget;
    }
  | {
      readonly verb: "bgStop";
      readonly claim: string;
      readonly target: MaintenanceRecordsTarget;
      /** The `process_id` the last list reported. */
      readonly processId: string;
    };

/** One verb this route answers. */
export type MaintenanceRecordsVerb = MaintenanceRecordsWireRequest["verb"];

/**
 * One reading of the pane's background processes.
 *
 * `rows` may be empty: "nothing is running" is an answer the engine stated. That
 * is different from a refusal, and the two arms never collapse.
 */
export interface BackgroundProcessesView {
  readonly state: "read";
  /** The connection the reading belongs to; a later one must discard it. */
  readonly generation: number;
  /** Engine order, as the projection reported it. */
  readonly rows: readonly BackgroundProcessRow[];
}

/**
 * What a stop came to.
 *
 * Only `stopped` may be drawn as a completed stop. `unknown` is a request whose
 * answer was lost: it may have landed, so the page re-reads the list instead of
 * claiming an effect.
 */
export type BackgroundStopView =
  | { readonly state: "stopped"; readonly processId: string }
  | {
      readonly state: "not-stopped";
      readonly processId: string;
      /** The engine's own sentence, when its reply carried one. */
      readonly engineText: string | null;
    }
  | { readonly state: "unknown"; readonly processId: string };

/** The refusals this route can answer with. */
export const MAINTENANCE_RECORDS_FAILURE_CODES = [
  /** The request was not the shape this route documents. */
  "invalid-request",
  /** The request arrived without a pane claim this window issued. */
  "not-claimed",
  /** The claim is real and it names another pair. */
  "claim-mismatch",
  /** The target's connection is no longer the live one. */
  "not-live",
  /** A status frame for this scope arrived but its list could not be read. */
  "unreadable-answer",
  /** The engine, or the layer before it, refused the request. */
  "refused",
  /** The replay or the stop's answer did not arrive; nothing is claimed. */
  "unknown",
  /** The pane or the connection moved before the answer arrived. */
  "stale",
  /** The id a stop named is not among the processes running in this scope. */
  "not-listed",
  /** No person confirmed the stop, so nothing was sent. */
  "unconfirmed",
] as const;

/** One code from {@link MAINTENANCE_RECORDS_FAILURE_CODES}. */
export type MaintenanceRecordsFailureCode = (typeof MAINTENANCE_RECORDS_FAILURE_CODES)[number];

/** One refusal, with the receipt's own two fields kept apart. */
export interface MaintenanceRecordsRefusal {
  readonly ok: false;
  readonly code: MaintenanceRecordsFailureCode;
  /** English ASCII detail for a receipt or a log; never translated here. */
  readonly detail: string;
  /** The verb the request named, when it decoded that far. */
  readonly verb: MaintenanceRecordsVerb | null;
  /** Whether a request left this process before the refusal. */
  readonly sent: boolean;
  /** The engine's own words, when it answered and said no. */
  readonly engineText: string | null;
  /** Why a list could not be read, when that is the reason. */
  readonly problem: BackgroundProcessProblem | null;
}

/** One answer the route carries back. */
export type MaintenanceRecordsReply =
  | { readonly ok: true; readonly verb: "bgList"; readonly reading: BackgroundProcessesView }
  | { readonly ok: true; readonly verb: "bgStop"; readonly stop: BackgroundStopView }
  | MaintenanceRecordsRefusal;
