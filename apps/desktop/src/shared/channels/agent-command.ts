/**
 * The agent command routes: the verbs the agent directory page runs, and the one
 * question the composer asks on the reader's behalf.
 *
 * Two channels, one declaration each, for the reason every domain file here
 * exists: the preload allowlist, the main-process registrar and the renderer's
 * call must name the same string. The registration and the request shapes belong
 * to the agent command owner; this file owns only the names.
 *
 * Why `ask` is not one more verb: a verb changes the directory, while the ask
 * sends a question into a conversation and answers with where it went. They have
 * different replies and different failure arms, so a shared channel would make
 * one route answer in the other's shape.
 */
export const AGENT_COMMAND_CHANNEL = "bridge:control.agent.command";

/**
 * One question routed through the window's agent selection.
 *
 * The main process chooses the agent (or refuses when the window has none),
 * because the caller may name a directory but not the connection behind it.
 */
export const AGENT_COMMAND_ASK_CHANNEL = "bridge:control.agent.ask";
