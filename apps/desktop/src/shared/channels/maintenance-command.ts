/**
 * The maintenance command route.
 *
 * One channel for the canonical maintenance paths (`doctor`, `reflect`,
 * `/memory init`, `recompile`). The main process owns the closed verb list and
 * the native confirmation a recompile needs; the page sends the path and the
 * reader's argument text, and receives the shared outcome. The name lives here
 * so the preload allowlist, the registrar and the renderer cannot drift apart.
 */
export const MAINTENANCE_COMMAND_CHANNEL = "bridge:control.maintenance.command";
