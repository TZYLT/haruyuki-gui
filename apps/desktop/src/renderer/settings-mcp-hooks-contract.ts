/**
 * The value types the desktop's `/config mcp` and `/config hooks` words read
 * off the settings page contract.
 *
 * Why the types are derived rather than imported
 *   The page contract publishes its action groups and not the values behind
 *   them, so a shell that already receives those values reads them back off the
 *   verb's own signature here instead of restating the shape. A field renamed in
 *   the contract breaks the files compiled against this module, which is the
 *   drift this spelling prevents.
 *
 * Why the layer list lives here
 *   The engine stores exactly three layers, and both the hooks word and the
 *   section that dispatches it need that list. One declaration keeps a fourth
 *   spelling from appearing in a refinement check.
 */

import type { SettingsPageActions } from "@haruyuki/ui";

/** The page's MCP group, read off the page contract's own declaration. */
export type McpServersGroup = NonNullable<SettingsPageActions["mcpServers"]>;

/** The page's hooks group, for the same reason. */
export type HooksGroup = NonNullable<SettingsPageActions["hooks"]>;

/** One stored MCP server, as the read verb answers it. */
export type McpServerRow = Extract<
  Awaited<ReturnType<McpServersGroup["readServers"]>>,
  { readonly ok: true }
>["value"][number];

/** One stored hooks layer, as the read verb answers it. */
export type HooksLayerConfig = Extract<
  Awaited<ReturnType<HooksGroup["readConfig"]>>,
  { readonly ok: true }
>["value"];

/** One of the engine's three stored layers. */
export type HooksLayer = Parameters<HooksGroup["readConfig"]>[0];

/** What a save would change, as the page's confirmation is asked about it. */
export type HooksChangeSummary = Parameters<HooksGroup["confirm"]>[0]["changes"];

/** The whole question the page asks before a layer is stored. */
export type HooksConfirmRequest = Parameters<HooksGroup["confirm"]>[0];

/** The three layers the engine stores, in selector order. */
export const HOOKS_LAYERS: readonly HooksLayer[] = ["user", "project", "project-local"];
