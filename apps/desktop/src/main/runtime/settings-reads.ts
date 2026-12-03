/**
 * The device-wide settings reads, retried only while the command channel dials.
 *
 * Why this module exists
 *   The settings action module is at its size limit and may not grow, so a verb
 *   that needs its own rule is moved out whole and the action module keeps one
 *   call per read. The catalogue window's read was moved for the same reason.
 *
 * The race it absorbs
 *   A host publishes its command channel before the socket finishes dialling. A
 *   settings read issued right after the settings surface is told the connection
 *   changed can therefore overtake the dial and be refused with the bare pre-send
 *   detail (a channel that never became ready). That refusal proves the engine
 *   never saw the request, so asking the same read again cannot duplicate
 *   anything: the loop is the bind switch's own (`retryUnsentBind`), with the
 *   same generation fence and the same six-attempt budget.
 *
 * What is not retried
 *   Every other answer terminates the read on its first reply: a timeout, an
 *   explicit engine refusal, a close that may have carried the read, and a read
 *   whose connection was replaced while it waited. Only reads are wrapped, never
 *   a write, because a write may already have been applied when its answer was
 *   lost. The bind switch and the composer's first send keep their own budgets.
 *
 * The empty list is an answer
 *   A fresh home holds no agent, provider or model, so an empty list is the
 *   engine's healthy state and is returned as success. The page draws its empty
 *   state from it; nothing here turns "nothing exists yet" into a failure.
 */

import type { ProviderSettingsActions, ProviderSettingsResult } from "@haruyuki/core";

import { retryUnsentBind } from "./settings-readiness.js";

/** The three device-wide reads the settings surface performs before a pair exists. */
export type DeviceReads = Pick<
  ProviderSettingsActions,
  "listConnected" | "listModels" | "listAgents"
>;

/** What a retried read needs to know about the connection it belongs to. */
export interface DeviceReadDeps {
  /** The connection generation this process is serving now. */
  readonly generation: () => number;
}

/**
 * Ask one read again only when its refusal proves nothing was sent.
 *
 * The generation is captured once, at the start of the read, and every later
 * attempt is fenced to it, so a read begun for one connection never enters the
 * next one.
 *
 * @param attempt one attempt at the read
 * @param generation the connection this read belongs to
 * @returns the read's own answer, with its failure type kept intact
 */
async function retried<T>(
  attempt: () => Promise<ProviderSettingsResult<T>>,
  generation: () => number,
): Promise<ProviderSettingsResult<T>> {
  return retryUnsentBind(attempt, { generation: generation(), current: generation });
}

/**
 * Wrap the device-wide reads so a pre-send refusal is asked again.
 *
 * The returned object answers with the same three verbs and the same values; the
 * only added behaviour is the one retry of the bare pre-send refusal.
 *
 * @param providers the shared provider actions
 * @param deps the connection the reads belong to
 * @returns the three reads, each fenced to the generation captured when it began
 */
export function createDeviceReads(providers: DeviceReads, deps: DeviceReadDeps): DeviceReads {
  return {
    listConnected: (target) => retried(() => providers.listConnected(target), deps.generation),
    listModels: (request) => retried(() => providers.listModels(request), deps.generation),
    listAgents: () => retried(() => providers.listAgents(), deps.generation),
  };
}
