/**
 * What the settings and first-run bodies draw, what they may ask their host to
 * do, and the wording they are handed.
 *
 * ## Why the actions arrive as one object
 *
 * The page must not name a transport, a capability or a command. Each shell
 * already owns its own sender, and a page that imported one would force the
 * other shell to write a second page. So the host hands in a handful of narrow
 * verbs, each with a request and a result, and this module only ever calls them.
 *
 * ## Why a result has a phase
 *
 * Three different things can go wrong with one edit: the state could not be
 * read, the command could not be saved, or it was saved and the engine never
 * confirmed it. The engine acknowledges a device change only with a later
 * status frame for the same runtime scope, so "sent, no confirmation" is an
 * ordinary outcome rather than an error, and folding it into "save failed" would
 * tell a reader that nothing happened when something may have. Every action
 * therefore answers {@link Settled} and every failure names the phase. Read
 * failures, save failures and effect failures are drawn in their own sentences.
 *
 * ## Why stored is not live
 *
 * A configured provider row is a fact about a file on disk, not a fact about a
 * working connection. The engine may hold a stored key that no longer works, and
 * only the host can make the deep call that would prove otherwise. So a provider
 * row keeps `configured` and `verification` apart, and this module never derives
 * one from the other. The same rule applies to a stored model handle: it is
 * shown as the recorded choice, never as a working one.
 */

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/** Which step of an operation produced nothing. */
export type SettingsFailurePhase =
  /** The authoritative state could not be read. */
  | "read"
  /** The engine refused or dropped the request. */
  | "save"
  /** The request was accepted and never confirmed by an authoritative read. */
  | "effect";

/** One failed operation, attributed to the phase that failed. */
export interface SettingsFailure {
  /** The phase, so the surface can say what to do next. */
  readonly phase: SettingsFailurePhase;
  /** The engine's own words, already redacted; `null` when there were none. */
  readonly detail: string | null;
}

/**
 * The outcome of one injected action.
 *
 * A result rather than a throw, because an injected action is a network hop on
 * the other side of a seam and a rejection there is an ordinary outcome. A
 * caller folds a rejected promise into `{ ok: false }` itself so no surface is
 * left waiting.
 */
export type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: SettingsFailure };

/* ------------------------------------------------------------------------- */
/* Scope                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * One runtime scope: the pair a session setting belongs to.
 *
 * The engine addresses the working directory, the permission mode and the
 * toolset per `(agent, conversation)`, so a value read for one pair must never
 * be drawn for another. Both ids are required: a scope with a missing id is not
 * the connection's default conversation by accident.
 */
export interface SessionScope {
  /** The agent the session belongs to. */
  readonly agentId: string;
  /** The conversation inside it. */
  readonly conversationId: string;
}

/* ------------------------------------------------------------------------- */
/* Providers                                                                 */
/* ------------------------------------------------------------------------- */

/** One field a provider connection needs, as the engine's catalogue states it. */
export interface CredentialField {
  /** The engine's field name, sent back unchanged. */
  readonly key: string;
  /** Whether the value is a secret that must never be drawn after entry. */
  readonly secret: boolean;
  /** Whether the engine requires it. */
  readonly required: boolean;
}

/**
 * How far the host's deep provider check has got.
 *
 * `unchecked` is not a failure: it is the ordinary state of a host that has not
 * been asked to verify. Only the host can move this, and only the host decides
 * what counts as verified.
 */
export type ProviderVerification = "unchecked" | "checking" | "verified" | "failed";

/** One provider row the page draws. */
export interface ProviderRow {
  /** The engine's provider id, sent back unchanged. */
  readonly id: string;
  /** The engine's display name for it. */
  readonly displayName: string;
  /** The fields a connection needs. */
  readonly fields: readonly CredentialField[];
  /** Whether a stored connection exists. Stored, not live. */
  readonly configured: boolean;
  /** The host's deep verification verdict, which only the host can produce. */
  readonly verification: ProviderVerification;
}

/** One connection request: the provider and the values the reader typed. */
export interface ProviderConnectRequest {
  readonly providerId: string;
  /** The typed values. Secrets travel here and nowhere else. */
  readonly fields: Readonly<Record<string, string>>;
}

/* ------------------------------------------------------------------------- */
/* Models and agents                                                         */
/* ------------------------------------------------------------------------- */

/**
 * One selectable model.
 *
 * Built from the engine's explicit catalogue entries rather than from a
 * convenience handle list: a measured engine answered an empty handle list while
 * its entries carried the one usable handle, so a page that read the list alone
 * would report "no models" for a working connection. `handle` is therefore
 * always the engine's own spelling, never a name composed here.
 */
export interface ModelEntry {
  /** The exact handle the engine expects back. */
  readonly handle: string;
  /** The label to show, or the handle when the engine sent none. */
  readonly label: string;
  /** Optional engine description. */
  readonly description: string | null;
  /**
   * The engine's own "this is the default" mark, when it sent one.
   *
   * Optional and not derived: only the engine may nominate a default, and a
   * build that chose one itself would be answering with a handle nobody offered.
   */
  readonly isDefault?: boolean;
}

/** One agent the reader may continue with. */
export interface AgentRow {
  readonly description?: string;
  /** The engine's agent id. */
  readonly id: string;
  /**
   * The model handle this agent is configured with, or `null`/absent when the
   * engine named none.
   *
   * It is drawn beside the name because a stored provider connection does not
   * change the model of an agent that already exists: the agent keeps the handle
   * it was created with, and the model picker on this page only chooses the
   * handle a *new* agent gets. Without this field the page cannot say which
   * model a listed agent would run, so connecting a provider leaves a reader
   * with no way to see that the conversation still uses the one they picked
   * earlier. The value is copied from the engine's own record, never derived
   * from the catalogue or from the provider that is connected.
   */
  readonly model?: string | null;
  /** The name it was created with, when the engine reports one. */
  readonly name: string | null;
}

/**
 * The preset personalities the contract accepts for a preset create.
 *
 * Copied as a closed set from the capability contract rather than composed here:
 * the engine refuses a value outside it, and a list this build invented would
 * offer choices that cannot work. The visible label for each comes from
 * {@link SettingsMainCopy}, so the set is an identifier list and not wording.
 */
export const AGENT_PERSONALITIES = ["memo", "tutorial", "blank", "linus", "kawaii"] as const;

/** One of the accepted preset personalities. */
export type AgentPersonality = (typeof AGENT_PERSONALITIES)[number];

/** Whether a value is one of the accepted preset personalities. */
export function isAgentPersonality(value: unknown): value is AgentPersonality {
  return typeof value === "string" && (AGENT_PERSONALITIES as readonly string[]).includes(value);
}

/**
 * One explicit agent creation.
 *
 * This is the preset create the contract registers: a personality plus an
 * optional model handle. There is deliberately no name field -- the contract does
 * not accept one, so a name this page collected could only be dropped on the
 * wire, and a form that asks for something it cannot send is a form that lies.
 */
export interface AgentCreateRequest {
  /** The preset the agent is created from. Required by the contract. */
  readonly personality: AgentPersonality;
  /** The model handle, from {@link ModelEntry}; omitted when none was chosen. */
  readonly modelHandle: string | null;
}

/**
 * The reply to an explicit preset create.
 *
 * `agentId` is what the composer hand-off needs, and the contract makes it
 * optional. It is modelled as nullable rather than assumed: a reply without an id
 * cannot be bound, and this page would rather report that than open a
 * conversation against an agent it cannot name.
 */
export interface AgentCreateReply {
  /** The created agent's id, when the reply carried one. */
  readonly agentId: string | null;
  /** The name the engine gave it, when it reported one. */
  readonly name: string | null;
}

/**
 * One agent's model change: which agent, and one handle from the catalogue.
 *
 * The handle is the engine's own spelling from {@link ModelEntry} and is never
 * composed here. A page that answered with a model nobody listed would be
 * choosing a model on the engine's behalf.
 */
export interface AgentModelWriteRequest {
  /** The listed agent whose model changes. */
  readonly agentId: string;
  /** The catalogue handle to put in force, verbatim. */
  readonly modelHandle: string;
}

/**
 * One agent's model as the engine named it after the write.
 *
 * This is the applied value, not an echo of the request: the host re-reads the
 * agent after the write and reports what the record now says. A handle the
 * engine normalized therefore arrives in the engine's own spelling, and a write
 * the engine declined arrives as the handle that is still in force.
 */
export interface AgentModelReading {
  /** The agent the reading describes. */
  readonly agentId: string;
  /** The handle the engine's re-read names, or `null` when it named none. */
  readonly model: string | null;
}

/* ------------------------------------------------------------------------- */
/* Session settings                                                          */
/* ------------------------------------------------------------------------- */

/**
 * The permission tier that answers every tool request without asking.
 *
 * Spelled out here rather than imported: the tier names live in the engine, and
 * this package may only take types from it, not values. The string is the engine's
 * own -- a different spelling would silently never match and the warning below
 * would never appear, which is a failure mode worth naming in a comment.
 */
export const ALLOW_ALL_PERMISSION_MODE = "unrestricted";

/** Whether a reported tier is the one that asks nothing. */
export function isAllowAllMode(mode: string | null): boolean {
  return mode === ALLOW_ALL_PERMISSION_MODE;
}

/**
 * The tiers the engine accepts, in the order the section offers them.
 *
 * Spellings are the engine's own, for the same reason as the constant above: a
 * translated name would have to be mapped back before it could be sent, and the
 * mapping is the one place a "read only" switch could silently become "allow
 * everything". The labels a reader sees are injected copy, keyed by these values.
 */
export const PERMISSION_MODE_CHOICES = [
  "strict",
  "standard",
  "acceptEdits",
  "unrestricted",
] as const;

/** One tier the engine accepts. */
export type PermissionModeChoice = (typeof PERMISSION_MODE_CHOICES)[number];

/**
 * Whether this session's tier may be changed, as the host read it.
 *
 * Only `unlocked` offers a control. `unreported` is an engine older than the lock
 * field and `unreadable` is a lock this build could not parse; both are drawn as
 * read only, because silence about a permission gate is not permission.
 */
export type SessionModeLock = "unlocked" | "locked" | "unreported" | "unreadable";

/**
 * Whether the once-per-agent notice has already been closed.
 *
 * `unreadable` is a third arm, not a synonym for `open`: a host that could not
 * answer must not get the notice repeated at the reader, and it must not be
 * reported as "already seen" either. Both non-open arms draw nothing; the tier
 * itself is still stated by the section, so nothing is hidden.
 */
export type AllowAllNoticeState = "open" | "dismissed" | "unreadable";

/** One request about the per-agent notice. */
export interface AllowAllNoticeRequest {
  /** The agent the notice belongs to. */
  readonly agentId: string;
}

/** One read-only permission rule, in the engine's own words. */
export interface PermissionRuleView {
  /** The rule text, drawn verbatim. */
  readonly rule: string;
  /** What the rule does. */
  readonly type: "allow" | "deny" | "ask" | "alwaysAsk";
  /** The settings layer it came from. */
  readonly scope: "project" | "local" | "user" | "session";
}

/**
 * The permission-rule reading.
 *
 * `none` and `unreadable` are deliberately different arms: an empty rule list is
 * a security statement, so a list this build could not read must never be drawn
 * as "no rules". `reason` is passed through for a log or a test id and is not
 * interpreted here.
 */
export type RuleList =
  | { readonly state: "listed"; readonly rules: readonly PermissionRuleView[] }
  | { readonly state: "none" }
  | { readonly state: "unreadable"; readonly reason: string };

/** One toolset preset the engine offers. */
export interface ToolsetChoice {
  /** The engine's own id, sent back unchanged. */
  readonly id: string;
  /** The label to show, or the id when the engine sent none. */
  readonly label: string;
}

/**
 * The toolset catalogue.
 *
 * `absent` is "the engine did not report a catalogue", which is not "it offers
 * none"; `unreadable` is a catalogue this build could not read. Neither may be
 * drawn as a choice with nothing in it, and neither may be written to: the
 * engine drops an id outside its own list without answering at all, so an id
 * this page never saw cannot be confirmed by anything.
 */
export type ToolsetList =
  | { readonly state: "listed"; readonly choices: readonly ToolsetChoice[] }
  | { readonly state: "absent" }
  | { readonly state: "unreadable"; readonly reason: string };

/**
 * One authoritative reading of a session's settings.
 *
 * `scope` and `generation` are carried by the reading itself so a page can
 * decide whether the answer is still about the question it asked. They are not
 * bookkeeping: a reading for another conversation, or from before the connection
 * was rebound, must be dropped rather than painted.
 */
export interface SessionReading {
  /** The exact pair this reading is about. */
  readonly scope: SessionScope;
  /** The connection generation the caller stamped when it asked. */
  readonly generation: number;
  /** The permission mode, or `null` when absent. */
  readonly permissionMode: string | null;
  /**
   * Whether the engine would accept a change to that mode for this session.
   *
   * Optional because a host built before the lock existed answers without it, and
   * an absent lock is read as `unreported` rather than as `unlocked`: silence
   * about a permission gate is not permission. A host that reads the field always
   * supplies it.
   */
  readonly permissionModeLock?: SessionModeLock;
  /** The rules, with "none" kept apart from "unreadable". */
  readonly rules: RuleList;
  /** The effective working directory, or `null` when absent. */
  readonly cwd: string | null;
  /** The listener's cwd revision, the cheap staleness signal. */
  readonly cwdRevision: number | null;
  /** The offered toolsets. */
  readonly toolsets: ToolsetList;
  /** The recorded toolset preference, or `null` when absent. */
  readonly toolsetPreference: string | null;
}

/** One session read, scoped and stamped with the caller's generation. */
export interface SessionReadRequest {
  readonly scope: SessionScope;
  readonly generation: number;
}

/** One working-directory write for a scoped session. */
export interface SessionCwdWriteRequest extends SessionReadRequest {
  /** The directory to switch to. */
  readonly cwd: string;
}

/** One toolset write for a scoped session. */
export interface SessionToolsetWriteRequest extends SessionReadRequest {
  /** The id to switch to; it must be one the engine listed. */
  readonly preference: string;
}

/** One permission-tier write for a scoped session. */
export interface SessionModeWriteRequest extends SessionReadRequest {
  /** The tier to switch to; it must be one of {@link PERMISSION_MODE_CHOICES}. */
  readonly mode: string;
}

/* ------------------------------------------------------------------------- */
/* The injected actions                                                      */
/* ------------------------------------------------------------------------- */

/**
 * What a host supplies to mount a settings or first-run body.
 *
 * Each write answers with the authoritative reading it re-read, so the page
 * never has to trust an echo of its own request. A write the engine accepted
 * but never confirmed answers `{ ok: false, failure: { phase: "effect" } }`:
 * the caller keeps the previous value on screen and says it is unconfirmed.
 */
export interface SettingsMainActions {
  /** Read the provider catalogue and the configured rows. */
  readonly readProviders: () => Promise<Settled<readonly ProviderRow[]>>;
  /** Connect one provider with the typed values. The secret goes nowhere else. */
  readonly connectProvider: (
    request: ProviderConnectRequest,
  ) => Promise<Settled<readonly ProviderRow[]>>;
  /** Disconnect one provider. */
  readonly disconnectProvider: (request: {
    readonly providerId: string;
  }) => Promise<Settled<readonly ProviderRow[]>>;
  /** Read the model catalogue entries. */
  readonly readModels: () => Promise<Settled<readonly ModelEntry[]>>;
  /** Read the agents that already exist. */
  readonly readAgents: () => Promise<Settled<readonly AgentRow[]>>;
  /** Create one agent from an explicit preset and answer with its id. */
  readonly createAgent: (request: AgentCreateRequest) => Promise<Settled<AgentCreateReply>>;
  /**
   * Change one listed agent's model and answer with the engine's own re-read.
   *
   * The answer is the reading, not the request: a host re-reads the agent after
   * the write, so the page can put on screen what the record now says instead of
   * what the reader just picked. A refusal keeps the previous handle on screen and
   * carries the host's own words in its failure detail.
   *
   * Optional until every host wires it, like the tier editor: a body mounted with
   * an action object that predates this verb draws each row's handle read only,
   * exactly as it did before, rather than offering a control whose click would go
   * nowhere.
   */
  readonly writeAgentModel?: (
    request: AgentModelWriteRequest,
  ) => Promise<Settled<AgentModelReading>>;
  /**
   * Read whether this agent's allow-everything notice was already closed.
   *
   * The host owns the record. A renderer body that kept it in memory would show
   * the notice again after a reload, which is the opposite of "once per agent".
   */
  readonly readAllowAllNotice: (
    request: AllowAllNoticeRequest,
  ) => Promise<Settled<AllowAllNoticeState>>;
  /**
   * Close this agent's notice, and answer with the recorded state.
   *
   * A dismissal is a reader acknowledgement, not a permission change: nothing
   * about the tier is written, and a failed dismissal leaves the notice up rather
   * than pretending it was seen.
   */
  readonly dismissAllowAllNotice: (
    request: AllowAllNoticeRequest,
  ) => Promise<Settled<AllowAllNoticeState>>;
  /** Read one session's settings. */
  readonly readSession: (request: SessionReadRequest) => Promise<Settled<SessionReading>>;
  /** Change the working directory and answer with the re-read state. */
  readonly writeCwd: (request: SessionCwdWriteRequest) => Promise<Settled<SessionReading>>;
  /** Change the toolset and answer with the re-read state. */
  readonly writeToolset: (request: SessionToolsetWriteRequest) => Promise<Settled<SessionReading>>;
  /**
   * Change the permission tier, and answer with a re-read that agrees.
   *
   * A host refuses this without sending when the engine reports the tier pinned
   * (or does not report a lock at all), and confirms it only from the engine's
   * own later status naming the requested tier for this exact session. The page
   * therefore never treats its own request as the new value.
   *
   * Optional until every host wires it: a body mounted with an action object that
   * predates this verb draws the tier read only, exactly as it did before, rather
   * than offering a control whose click would go nowhere.
   */
  readonly writePermissionMode?: (
    request: SessionModeWriteRequest,
  ) => Promise<Settled<SessionReading>>;
  /**
   * Hand one agent to the ordinary conversation composer.
   *
   * The page never sends a turn: the first message is the conversation page's
   * job, with the agent id this page created or chose.
   */
  readonly openComposer: (request: { readonly agentId: string }) => void;
}

/* ------------------------------------------------------------------------- */
/* Wording                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * The wording the optional permission-tier editor needs.
 *
 * Every field exists because the sentence cannot be derived from the tier id: the
 * allow-everything confirmation names what the tier costs, which is the one thing
 * a reader must understand before a write that removes every prompt.
 */
export interface PermissionModeEditorCopy {
  /** The action that starts a tier change. */
  readonly apply: string;
  /** That action while the write is travelling. */
  readonly applying: string;
  /** What choosing the allow-everything tier would change, shown before it is sent. */
  readonly allowAllWarning: string;
  /** The confirmation of that warning: the explicit second step. */
  readonly allowAllConfirm: string;
  /** What each tier means, keyed by the engine's own spelling. */
  readonly labels: Readonly<Record<PermissionModeChoice, string>>;
}

/**
 * The wording both bodies are handed.
 *
 * Every sentence is injected rather than declared here: the catalogues are a
 * separate surface with their own key set, and hard-coding English in a
 * component is one locale with extra steps. The translation pack attaches to
 * these fields; until it does, a host supplies its own. The few generic labels
 * that already have catalogue keys are read through `t()` instead, so this
 * object never restates a word the catalogue already owns.
 */
export interface SettingsMainCopy {
  /** The first-run heading. */
  readonly firstRunTitle: string;
  /** The provider section heading. */
  readonly providerTitle: string;
  /** The model section heading. */
  readonly modelTitle: string;
  /** The agent section heading. */
  readonly agentTitle: string;
  /** The session section heading. */
  readonly sessionTitle: string;
  /** One line under the provider heading explaining what connecting does. */
  readonly providerHint: string;
  /** Heading of a provider's credentials. */
  readonly credentialsTitle: string;
  /** The label for a secret field. */
  readonly secretFieldLabel: string;
  /** The label for the base-URL field. */
  readonly baseUrlFieldLabel: string;
  /** The connect action. */
  readonly connect: string;
  /** The connect action while it travels. */
  readonly connecting: string;
  /** The disconnect action. */
  readonly disconnect: string;
  /** The disconnect action while it travels. */
  readonly disconnecting: string;
  /** What disconnecting would change, shown before it is sent. */
  readonly disconnectWarning: string;
  /** The confirmation of the warning. */
  readonly disconnectConfirm: string;
  /** Leaving a confirmation without acting. */
  readonly cancel: string;
  /** A stored connection is configured, not proven. */
  readonly configuredStored: string;
  /** The host's deep check passed. */
  readonly verifiedLive: string;
  /** The host's deep check failed. */
  readonly verificationFailed: string;
  /** The host has not run a deep check. */
  readonly verificationUnchecked: string;
  /** Nothing is configured yet. */
  readonly providersEmpty: string;
  /** No model entries were listed. */
  readonly modelsEmpty: string;
  /** No agents exist yet. */
  readonly agentsEmpty: string;
  /** The label of one agent row's model switch. */
  readonly agentModelLabel: string;
  /** Changing one agent's model. */
  readonly agentModelApply: string;
  /** Changing one agent's model while the write travels. */
  readonly agentModelApplying: string;
  /** The model row's "chosen" marker. */
  readonly chosen: string;
  /** The preset personality field's label. */
  readonly personalityLabel: string;
  /**
   * The visible label for each accepted preset personality.
   *
   * Keyed by the contract's identifiers so the copy pack supplies one string per
   * value; a missing key is a type error rather than an untranslated identifier
   * leaking into the panel.
   */
  readonly personalityLabels: Readonly<Record<AgentPersonality, string>>;
  /** Creating an agent explicitly. */
  readonly createAgent: string;
  /** Creating an agent while it travels. */
  readonly creatingAgent: string;
  /** Continuing with an existing agent. */
  readonly useAgent: string;
  /** Opening the ordinary conversation page with a bound agent. */
  readonly openConversation: string;
  /** What to do when the reading could not be loaded. */
  readonly readFailed: string;
  /** What to do when the command was refused. */
  readonly saveFailed: string;
  /** What to say when a command was accepted and never confirmed. */
  readonly effectUnconfirmed: string;
  /**
   * What to say when a write was accepted but the engine's re-read still shows
   * the previous value.
   *
   * A directory change the engine declines is silent on the wire: it restores the
   * previous directory and bumps the revision, so the only evidence is the re-read
   * itself. Saying so is the difference between "the field ignored me" and "the
   * engine kept the old directory".
   */
  readonly applyKept: string;
  /** Retrying a failed read. */
  readonly retry: string;
  /** The permission mode's label. Read only. */
  readonly permissionModeLabel: string;
  /** What the row says when the reading carried no tier. */
  readonly permissionModeUnknown: string;
  /**
   * That this view does not change the level.
   *
   * Deliberately free of any claim about why: this panel does not know whether a
   * run is in flight, and wording that said "while automation runs" would assert a
   * state the body never read.
   */
  readonly permissionReadOnly: string;
  /**
   * The scope note: a terminal session's level is its own.
   *
   * A terminal's own switch changes that terminal's session only, so a reader who
   * flipped it there must not conclude this graphical session moved with it.
   */
  readonly permissionScopeNote: string;
  /**
   * The tier editor's own wording, supplied only by a host that offers it.
   *
   * Absent keeps the session read only, exactly as this surface was before the
   * editor existed: a write that removes every prompt needs a sentence naming what
   * it costs, and this module will not invent that sentence. A host that supplies
   * it gets the control; one that does not gets the read-only row and its rule.
   */
  readonly permissionModeEditor?: PermissionModeEditorCopy;
  /** The permission rules' label. */
  readonly rulesLabel: string;
  /** No rules are in effect. */
  readonly rulesNone: string;
  /** The rules could not be read. */
  readonly rulesUnreadable: string;
  /** The working directory's label. */
  readonly cwdLabel: string;
  /** Applying the typed working directory. */
  readonly cwdApply: string;
  /** Applying while it travels. */
  readonly cwdApplying: string;
  /** The toolset's label. */
  readonly toolsetLabel: string;
  /** Applying the chosen toolset. */
  readonly toolsetApply: string;
  /** Applying while it travels. */
  readonly toolsetApplying: string;
  /** The engine reported no toolset catalogue. */
  readonly toolsetAbsent: string;
  /** The toolset catalogue could not be read. */
  readonly toolsetUnreadable: string;
  /** The scope this reading belongs to. */
  readonly scopeLabel: string;
  /** A late reading for another scope was dropped. */
  readonly staleDiscarded: string;
  /** The heading of the once-per-agent allow-everything notice. */
  readonly allowAllTitle: string;
  /** What the notice says about the session it describes. */
  readonly allowAllBody: string;
  /** That the notice is shown once per agent. */
  readonly allowAllOnce: string;
  /** Closing the notice. */
  readonly allowAllDismiss: string;
  /** Closing the notice while the record is being written. */
  readonly allowAllDismissing: string;
  /** The dismissal could not be recorded, so the notice stays. */
  readonly allowAllDismissFailed: string;
}
