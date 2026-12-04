/**
 * The runtime-declared mod command route.
 *
 * One channel rather than a pair: the page asks to run one command it was shown,
 * and the main process answers with the shared outcome -- a receipt, a refusal or
 * an unknown result. There is no separate read channel because the declarations
 * travel on the session view the window already subscribes to (`view.modCommands`).
 *
 * The name lives here, beside the other domain declarations, because the preload
 * allowlist, the main-process registrar and the renderer's call must name one
 * string. A second literal in any of those three files is how a route that works
 * in the main process fails silently from the page.
 */
export const MOD_COMMAND_RUN_CHANNEL = "bridge:control.mod-command.run";
