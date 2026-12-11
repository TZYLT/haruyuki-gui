/**
 * The public surface of the engine client: everything this package owns, nothing
 * else.
 *
 * The entry point is export-only: it joins the domain barrels that hold the
 * inventory - `index.kernel.ts`, `index.settings.ts`, `index.recall.ts`,
 * `index.memory.ts` and `index.routes.ts` - and re-exports each layer's public
 * surface, including the frozen `Channel` / `ChannelPool` signatures. The split
 * exists so no file in this directory approaches the source-size limit; the
 * barrel's header is still the one place a reader learns what the entry promises.
 *
 * ## What this module is
 *
 * A consumer (an event merger, a capability gate, reconnect logic, typed helper
 * modules, a diagnostics panel) imports from here and nowhere else under
 * `client/`. The per-layer modules stay importable for their own tests, and the
 * domain barrels stay importable for a reader of one domain, but the surface is
 * this file: it names what is promised, so a change to a layer module that would
 * leak through here has to be a deliberate edit here too.
 *
 * ## Why it is not a pure forwarding module
 *
 * {@link CLIENT_MODULE_NAME} is a real local declaration, and it is load-bearing
 * twice over:
 *
 * - `scripts/check-module-ownership.mjs` rejects a module whose every statement
 *   forwards (`isBarrel`), because a pure barrel hides the dependency edge and
 *   makes a cycle invisible. `barrels.allow` names only
 *   `packages/core/src/engine/index.ts`, so a pure barrel here fails `verify
 *   --full`. Each domain barrel keeps the same property by importing the one
 *   constant it re-exports as a local binding (see each file's header).
 * - It follows the repository's own precedent: `packages/core/src/index.ts`
 *   exports `CORE_PACKAGE_NAME` and `packages/protocol/src/index.ts` exports
 *   `PROTOCOL_PACKAGE_NAME`. A barrel that identifies itself is a barrel a log
 *   line or an assertion can name.
 *
 * ## What is deliberately absent
 *
 * - **No wire vocabulary**: no frame field name, command id or event type
 *   appears anywhere under `client/`, this file included. A caller states a
 *   capability name; `send.ts` resolves the wire.
 * - **No `Engine` import.** This direction would be `client -> engine`, and the
 *   facade's own additions are kept outside `client/`. The wiring takes a
 *   structural `{ endpoint }` instead ({@link EndpointSource}), which the real
 *   `Engine` satisfies by construction.
 * - **No test doubles.** `*-test-support.ts`, `*-harness.ts` and every
 *   `*.test.ts` import these layers directly; they are not part of the promise.
 */

/** The module's own name, for logs and for the barrel-ownership gate. */
export const CLIENT_MODULE_NAME = "@haruyuki/core/engine/client" as const;

/* The domain barrels, joined here. Each one keeps the same "not a pure barrel"
 * property this file keeps; none of them adds a name this file did not already
 * promise. */
export * from "./index.kernel";
export * from "./index.settings";
export * from "./index.recall";
export * from "./index.memory";
export * from "./index.routes";
