/**
 * The two-language copy for the paths the command completion offers.
 *
 * ## What this module is
 *
 * A table of one line per offered canonical path, in Chinese and in English,
 * plus the lookup the candidate list and the help surface call. The command tree
 * owns which paths exist and why one cannot run; this module owns how each path
 * is described to a reader in either language. Neither restates the other's
 * decision: the tree's barriers are compared against {@link COMMAND_BARRIERS} by
 * a test, and a path that the tree can run is never marked unavailable here.
 *
 * ## Why the English side is a copy rather than a lookup
 *
 * English is the frozen content: the terminal application's own wording, carried
 * through the GUI unchanged. It is repeated here so that a consumer calls one
 * function and gets one shape, instead of branching between a catalogue row and
 * a local sentence. The repetition is pinned by a test that reads the catalogue
 * and fails when the two disagree, so it cannot drift silently.
 *
 * ## Why unavailability is stated per path
 *
 * "Not wired yet" is a property of this build, not of a session, and a reader
 * looking at one row needs the answer for that row. The barrier table names each
 * affected path and the code the tree gives it; the sentence is resolved from
 * that code, so the wording stays identical everywhere the code is drawn. The
 * codes are the tree's own -- this module does not invent a sixth one.
 *
 * ## The one fallback
 *
 * A runtime-declared mod command has no row here: its description is the mod's
 * own text and arrives from the runtime. {@link runtimeCommandCopy} states that
 * case explicitly -- a description in, one row out, no path lookup -- so a
 * canonical path can never be dressed in a runtime sentence to cover a missing
 * row. The candidate list only reaches for it after {@link commandCopyOf} has
 * said the path is not canonical, which is the mod case by construction.
 *
 * Hidden paths are deliberately absent. They are accepted as input but never
 * offered, so they are not part of "what completion shows"; a caller that needs
 * their wording for another surface should get it from the translation
 * catalogue, not from here.
 */

/*
 * eslint-disable haruyuki-i18n/no-cjk-in-source --
 * The Chinese lines below are the translation table itself, not a component
 * hard-coding one language: both languages ship together in this module and the
 * lookup selects one, which is the shape the rule's requirement asks for. The
 * shared catalogues could hold the same text keyed per path, but that surface
 * belongs to the serial wiring owner, and the fallback path -- a runtime-declared
 * mod command that has no key -- has to be answered here in either case. This is
 * the same narrow, single-file exception as the diagnostics bundle, and it goes
 * away when the catalogue gains the keys.
 */
/* eslint-disable haruyuki-i18n/no-cjk-in-source */

import type { Locale } from "../i18n/index.js";
import type { ConversationCommandBarrier } from "./conversation-command-tree.js";

/**
 * The Chinese line for every offered path, in the order the menu presents them.
 *
 * The keys are the canonical paths without the leading slash: the string a
 * dispatcher switches on. A path the tree offers and this table lacks is a test
 * failure, and the enumerated key type is what makes the English table unable to
 * omit one at compile time.
 */
const COMMAND_DETAIL_ZH = {
  agent: "Agent：浏览、置顶、改名、描述、系统提示、人格、工具集",
  "agent list": "浏览 Agent：已置顶、Haruyuki、全部",
  "agent pin": "置顶当前 Agent",
  "agent unpin": "取消置顶当前 Agent",
  "agent pinned": "浏览已置顶的 Agent",
  "agent rename": "重命名当前 Agent",
  "agent describe": "设置当前 Agent 的描述",
  "agent system": "切换系统提示；重新编译后生效",
  "agent personality": "切换人格",
  "agent toolset": "切换工具集",
  "agent subagents": "管理自定义的子 Agent",
  "agent profile": "保存、加载或删除本地 Agent 配置",
  model: "切换模型",
  doctor: "排查当前会话中这个 Agent 的问题",
  memory: "记忆：查看、初始化、文件系统后端、远端、图谱、召回",
  "memory recall": "配置对早期会话的被动召回",
  "memory recall status": "被动召回当前的状态",
  "memory recall on": "开启被动召回，并清除熔断标记",
  "memory recall off": "关闭被动召回",
  "memory recall build": "构建对话记录索引",
  "memory recall now": "执行一次检索并显示命中的段落",
  "memory recall config": "调优项：timeout、dedup、limit、excerpt、chars、ratio、diversity",
  "memory recall embedding": "向量召回：状态、开启、关闭、连接、模型、构建、配置、设备",
  "memory recall embedding on": "启用向量召回；未配置时进入连接步骤",
  "memory recall embedding off": "停用向量召回；已保存的向量仍留在磁盘",
  "memory recall embedding status": "后端、空间、覆盖率、设备、校准与构建状态",
  "memory recall embedding connect": "连接向量来源：模型、端点、精度、构建",
  "memory recall embedding model": "选择、删除或置顶已保存的模型",
  "memory recall embedding build": "构建或刷新向量索引；--cancel 可中止",
  "memory recall embedding config":
    "构建项：chunk-target、chunk-max、chunk-overlap、max-chunks、threads",
  "memory recall embedding device": "查看构建设备，或以只读方式测速",
  "memory init": "初始化（或重新初始化）这个 Agent 的记忆",
  "memory memfs": "管理文件系统承载的记忆",
  "memory remote": "把这个 Agent 的记忆仓库推送到另一个 git 远端",
  "memory palace": "在记忆页面打开记忆图谱",
  "memory config": "睡时反思的触发条件与上限",
  search: "跨所有 Agent 搜索消息",
  recall: "配置对早期会话与记忆的被动召回",
  "recall status": "被动召回当前的状态",
  "recall on": "开启被动召回，并清除熔断标记",
  "recall off": "关闭被动召回",
  "recall build": "构建对话记录索引",
  "recall now": "执行一次检索并显示命中的段落",
  "recall config": "调优项：timeout、dedup、limit、excerpt、chars、ratio、diversity",
  "recall embedding": "向量召回：状态、开启、关闭、连接、模型、构建、配置、设备",
  "recall embedding on": "启用向量召回；未配置时进入连接步骤",
  "recall embedding off": "停用向量召回；已保存的向量仍留在磁盘",
  "recall embedding status": "后端、空间、覆盖率、设备、校准与构建状态",
  "recall embedding connect": "连接向量来源：模型、端点、精度、构建",
  "recall embedding model": "选择、删除或置顶已保存的模型",
  "recall embedding build": "构建或刷新向量索引；--cancel 可中止",
  "recall embedding config": "构建项：chunk-target、chunk-max、chunk-overlap、max-chunks、threads",
  "recall embedding device": "查看构建设备，或以只读方式测速",
  cd: "切换工作目录",
  resume: "恢复之前的会话",
  new: "开始新会话，同时保留 Agent 记忆",
  session: "会话：显示会话 ID、重命名本会话、登出",
  "session id": "显示本会话的 ID",
  "session rename": "重命名本会话",
  fork: "分叉当前会话",
  btw: "分叉会话并追问一个旁支问题",
  reload: "重载设置与本地 mods",
  skill: "技能：列出可用技能，或新建一个",
  "skill list": "列出可用技能",
  "skill skill-creator": "进入技能创建模式",
  config: "配置：供应商、MCP、hooks、密钥、实验、mods、外观",
  "config connect": "连接你的 LLM API 密钥",
  "config mcp": "管理 MCP 服务器（添加、通过 OAuth 连接）",
  "config hooks": "管理 hooks 配置",
  "config secret": "管理 shell 命令使用的密钥",
  "config experiments": "开关实验功能",
  "config mods": "列出当前 Mod 命令或生成学习环境",
  "config system-reminders": "显示或隐藏系统提醒",
  settings: "打开设置页",
  messages: "消息：历史、清空",
  "messages history": "打开消息历史",
  usage: "打开用量页：总览与明细",
  context: "上下文：用量、上限、待应用的前缀变更",
  "context limit": "设置或重置最大上下文窗口",
  "context pending": "显示已登记但尚未应用的前缀变更",
  recompile: "重新编译当前 Agent 与会话",
  help: "显示可用命令",
  maintenance: "维护：反馈、后台进程、工作流、GitHub App、会话",
  "maintenance feedback": "把反馈报告保存到本地日志",
  "maintenance bg": "查看后台 shell 进程",
  "maintenance workflows": "查看工作流运行、其中的 Agent 与 token 用量",
  "maintenance install-github-app": "在本仓库配置 GitHub Action",
  "maintenance sessions": "以只读方式浏览隐藏会话",
  schedule: "定时任务：列出、查看、新增、运行、暂停、恢复、删除、日志",
  "schedule list": "列出任务，默认只列当前 Agent 的",
  "schedule show": "查看单个任务",
  "schedule add": "创建任务；旗标齐全时一步完成，否则由向导逐步询问",
  "schedule run": "立即运行一次，不消耗下一次定时触发",
  "schedule pause": "暂停单个任务",
  "schedule resume": "恢复单个任务并重置其失败计数",
  "schedule delete": "删除单个任务",
  "schedule logs": "单个任务的运行历史，按每次运行分组",
  "schedule autostart": "操作系统级自启动",
  dream: "Dream：运行、状态、配置、笔记",
  "dream status": "显示 Dream 设置、最近运行与账本花费",
  "dream run": "在配置的预算内立即发起一次 Dream 运行",
  "dream config": "打开设置页中的 Dream 一节",
  "dream on": "启用 Dream 并完成首次运行设置",
  "dream off": "停用 Dream",
  "dream note": "排入一条笔记，下一次 Dream 运行会优先读取",
  "dream note remove": "移除一条排队中的 Dream 笔记",
  "dream notes": "列出排队中的 Dream 笔记",
  reflect: "反思当前会话并更新 Agent 记忆",
  compact: "在你选定的话题边界压缩较早的上下文",
  "compact config": "配置压缩设置",
  topic: "标记话题边界，或列出、搜索、查看话题标记",
  "topic list": "打开本会话定义的话题块",
  "topic search": "搜索这个 Agent 记录过的所有话题",
  "topic show": "读回单个话题，需要时给出完整文本",
  "topic mark": "在本会话中标记一个话题边界",
  "topic export": "把话题标记导出为文本",
} as const satisfies Readonly<Record<string, string>>;

/**
 * One offered canonical path.
 *
 * The union is derived from the table above rather than declared twice, so a
 * path can never be in the union without a Chinese line. Whether its members are
 * exactly the paths the tree offers is checked against the tree, not against a
 * second hand-written list.
 */
export type ConversationCommandCopyPath = keyof typeof COMMAND_DETAIL_ZH;

/**
 * The English line for every offered path, keyed exactly like the Chinese table.
 *
 * These are the frozen terminal application's own descriptions, carried through
 * unchanged; the typed key set makes a missing one a compile error and the test
 * compares each value with the command catalogue so an edit to either side shows
 * up as a failure.
 */
const COMMAND_DETAIL_EN: Readonly<Record<ConversationCommandCopyPath, string>> = {
  agent: "Agent: browse, pin, rename, describe, system, personality, tools",
  "agent list": "Browse agents: pinned, Haruyuki, all",
  "agent pin": "Pin this agent",
  "agent unpin": "Unpin this agent",
  "agent pinned": "Browse the pinned agents",
  "agent rename": "Rename this agent",
  "agent describe": "Set this agent's description",
  "agent system": "Switch the system prompt; it takes effect after a recompile",
  "agent personality": "Switch the personality",
  "agent toolset": "Switch the toolset",
  "agent subagents": "Manage the custom subagents",
  "agent profile": "Save, load or delete a local agent profile",
  model: "Switch the model",
  doctor: "Investigate an agent issue in this conversation",
  memory: "Memory: view, initialize, filesystem backend, remote, palace, recall",
  "memory recall": "Configure passive recall of earlier conversations",
  "memory recall status": "What passive recall is doing right now",
  "memory recall on": "Switch passive recall on, which also clears the breaker",
  "memory recall off": "Switch passive recall off",
  "memory recall build": "Build the transcript index",
  "memory recall now": "Run a search and show the passages",
  "memory recall config": "Tuning keys: timeout, dedup, limit, excerpt, chars, ratio, diversity",
  "memory recall embedding":
    "Vector recall: status, on, off, connect, model, build, config, device",
  "memory recall embedding on": "Enable vector recall; unconfigured opens the connect step",
  "memory recall embedding off": "Disable vector recall; stored vectors stay on disk",
  "memory recall embedding status": "Backend, space, coverage, device, calibration and build state",
  "memory recall embedding connect": "Connect a vector source: model, endpoint, precision, build",
  "memory recall embedding model": "Choose, delete or pin a stored model",
  "memory recall embedding build": "Build or refresh the vector index; --cancel stops it",
  "memory recall embedding config":
    "Build keys: chunk-target, chunk-max, chunk-overlap, max-chunks, threads",
  "memory recall embedding device": "Show the build device, or measure it read-only",
  "memory init": "Initialize (or re-initialize) this agent's memory",
  "memory memfs": "Manage the filesystem-backed memory",
  "memory remote": "Push this agent's memory repo to another git remote",
  "memory palace": "Open the memory graph in the memory page",
  "memory config": "Sleep-time reflection triggers and limits",
  search: "Search messages across every agent",
  recall: "Configure passive recall of earlier conversations and memory",
  "recall status": "What passive recall is doing right now",
  "recall on": "Switch passive recall on, which also clears the breaker",
  "recall off": "Switch passive recall off",
  "recall build": "Build the transcript index",
  "recall now": "Run a search and show the passages",
  "recall config": "Tuning keys: timeout, dedup, limit, excerpt, chars, ratio, diversity",
  "recall embedding": "Vector recall: status, on, off, connect, model, build, config, device",
  "recall embedding on": "Enable vector recall; unconfigured opens the connect step",
  "recall embedding off": "Disable vector recall; stored vectors stay on disk",
  "recall embedding status": "Backend, space, coverage, device, calibration and build state",
  "recall embedding connect": "Connect a vector source: model, endpoint, precision, build",
  "recall embedding model": "Choose, delete or pin a stored model",
  "recall embedding build": "Build or refresh the vector index; --cancel stops it",
  "recall embedding config":
    "Build keys: chunk-target, chunk-max, chunk-overlap, max-chunks, threads",
  "recall embedding device": "Show the build device, or measure it read-only",
  cd: "Change the working directory",
  resume: "Resume a previous conversation",
  new: "Start a new conversation, keeping agent memory",
  session: "Session: show the conversation id, rename this conversation, log out",
  "session id": "Show this conversation's id",
  "session rename": "Rename this conversation",
  fork: "Fork the current conversation",
  btw: "Fork the conversation and ask a side question",
  reload: "Reload the settings and the local mods",
  skill: "Skill: list the available skills, or create a new one",
  "skill list": "List the available skills",
  "skill skill-creator": "Enter skill creation mode",
  config: "Config: providers, MCP, hooks, secrets, experiments, mods, appearance",
  "config connect": "Connect your LLM API keys",
  "config mcp": "Manage MCP servers (add, connect with OAuth)",
  "config hooks": "Manage the hooks configuration",
  "config secret": "Manage secrets for shell commands",
  "config experiments": "Toggle experiments",
  "config mods": "List active mod commands or generate a learning environment",
  "config system-reminders": "Show or hide the system reminders",
  settings: "Open the settings page",
  messages: "Messages: history, clear",
  "messages history": "Open the message history",
  usage: "Open the usage page, overview and breakdown",
  context: "Context: usage, limit, pending prefix changes",
  "context limit": "Set or reset the max context window",
  "context pending": "Show prefix changes registered but not yet applied",
  recompile: "Recompile the current agent and conversation",
  help: "Show the available commands",
  maintenance: "Maintenance: feedback, background shells, workflows, GitHub app, sessions",
  "maintenance feedback": "Save a feedback report to the local log",
  "maintenance bg": "Show the background shell processes",
  "maintenance workflows": "Show workflow runs, their agents and token usage",
  "maintenance install-github-app": "Set up the GitHub action in this repository",
  "maintenance sessions": "Browse the hidden sessions, read-only",
  schedule: "Scheduled tasks: list, show, add, run, pause, resume, delete, logs",
  "schedule list": "List tasks, the current agent's only by default",
  "schedule show": "Show one task",
  "schedule add": "Create a task; complete flags create in one step, otherwise the wizard asks",
  "schedule run": "Run once now without consuming the next scheduled trigger",
  "schedule pause": "Pause one task",
  "schedule resume": "Resume one task and reset its failure streak",
  "schedule delete": "Delete one task",
  "schedule logs": "Run history for one task, grouped by run",
  "schedule autostart": "Operating-system autostart",
  dream: "Dream: run, status, configure, notes",
  "dream status": "Show dream settings, recent runs and ledger spend",
  "dream run": "Start one dream run now, within the configured budget",
  "dream config": "Open the dream section of the settings page",
  "dream on": "Enable dream and finish first-run setup",
  "dream off": "Disable dream",
  "dream note": "Queue a note the next dream run reads first",
  "dream note remove": "Remove a queued dream note",
  "dream notes": "List the queued dream notes",
  reflect: "Reflect on this conversation and update the agent's memory",
  compact: "Trim older context at a topic boundary you pick",
  "compact config": "Configure the compaction settings",
  topic: "Mark a topic boundary, or list, search or show the topic markers",
  "topic list": "Open the topic blocks this conversation defines",
  "topic search": "Search every topic this agent has recorded",
  "topic show": "Read one topic back, complete text on request",
  "topic mark": "Mark a topic boundary in this conversation",
  "topic export": "Export the topic markers as text",
};

/**
 * The English sentence for every declared option flag, keyed by path and flag.
 *
 * The command tree declares which flags exist and how their values are read; this
 * table only says what each one does. The key is `path flag`, so a flag that moves
 * with its command moves the row with it, and a test compares the key set with
 * the catalogue rather than with a second hand-written list.
 */
const COMMAND_OPTION_DETAIL_EN: Readonly<Record<string, string>> = {
  "search --all-agents": "Search every agent, not only the current one",
  "search --limit": "Show at most this many matches",
  "search --from": "Only messages at or after this ISO 8601 date or instant",
  "search --to": "Only messages at or before this ISO 8601 date or instant",
  "search --mode": "Match messages with full-text, vector or hybrid search",
  "topic list --all": "List every topic this agent has recorded",
  "topic list --context": "List only this conversation's topic blocks",
  "topic show --full": "Read the topic's complete text instead of an excerpt",
  "topic show --out": "Write the topic text to this file path",
  "topic mark --summary": "Store a short summary with the topic marker",
  "topic export --full": "Export complete topic text instead of excerpts",
  "topic export --out": "Write the export to this file path",
};

/** The option slots this module describes, as `path flag`, in declaration order. */
export const COMMAND_OPTION_COPY_KEYS: readonly string[] = Object.freeze(
  Object.keys(COMMAND_OPTION_DETAIL_EN),
);

/**
 * The English sentence for one declared option flag, or `undefined` when this
 * module does not describe it.
 *
 * There is no locale argument: a flag is typed as `--name` in both languages, so
 * the one sentence that explains it belongs to the same spelling and is not
 * translated twice.
 *
 * @param path canonical path the flag belongs to
 * @param flag the flag spelling, leading dashes included
 * @returns the sentence, or `undefined` for a slot outside the table
 */
export function commandOptionCopyOf(path: string, flag: string): string | undefined {
  return COMMAND_OPTION_DETAIL_EN[`${path} ${flag}`];
}

/**
 * Every offered path this build cannot run yet, and the tree's reason code.
 *
 * The codes are the command catalogue's barrier codes; the wording for each one
 * lives in {@link BARRIER_TEXT}, so this table only has to be right about which
 * paths are affected. A path absent here is offered as runnable, which is why
 * the test compares this table with the catalogue instead of trusting it.
 */
const COMMAND_BARRIERS: Readonly<
  Partial<Record<ConversationCommandCopyPath, ConversationCommandBarrier>>
> = {
  memory: "not-wired",
  "memory recall": "not-wired",
  "memory recall status": "not-wired",
  "memory recall on": "not-wired",
  "memory recall off": "not-wired",
  "memory recall build": "not-wired",
  "memory recall now": "not-wired",
  "memory recall config": "not-wired",
  "memory recall embedding": "not-wired",
  "memory recall embedding on": "not-wired",
  "memory recall embedding off": "not-wired",
  "memory recall embedding status": "not-wired",
  "memory recall embedding connect": "not-wired",
  "memory recall embedding model": "not-wired",
  "memory recall embedding build": "not-wired",
  "memory recall embedding config": "not-wired",
  "memory recall embedding device": "not-wired",
  "memory init": "not-wired",
  "memory memfs": "not-wired",
  "memory remote": "not-wired",
  "memory palace": "not-wired",
  "memory config": "not-wired",
  search: "not-wired",
  recall: "not-wired",
  "recall status": "not-wired",
  "recall on": "not-wired",
  "recall off": "not-wired",
  "recall build": "not-wired",
  "recall now": "not-wired",
  "recall config": "not-wired",
  "recall embedding": "not-wired",
  "recall embedding on": "not-wired",
  "recall embedding off": "not-wired",
  "recall embedding status": "not-wired",
  "recall embedding connect": "not-wired",
  "recall embedding model": "not-wired",
  "recall embedding build": "not-wired",
  "recall embedding config": "not-wired",
  "recall embedding device": "not-wired",
  "config mcp": "not-wired",
  "config hooks": "not-wired",
  "config system-reminders": "not-wired",
  maintenance: "not-wired",
  "maintenance feedback": "not-wired",
  "maintenance bg": "not-wired",
  "maintenance workflows": "not-wired",
  "maintenance install-github-app": "not-wired",
  "maintenance sessions": "not-wired",
  schedule: "not-wired",
  "schedule list": "not-wired",
  "schedule show": "not-wired",
  "schedule add": "not-wired",
  "schedule run": "not-wired",
  "schedule pause": "not-wired",
  "schedule resume": "not-wired",
  "schedule delete": "not-wired",
  "schedule logs": "not-wired",
  "schedule autostart": "not-wired",
  dream: "not-wired",
  "dream status": "not-wired",
  "dream run": "not-wired",
  "dream config": "not-wired",
  "dream on": "not-wired",
  "dream off": "not-wired",
  "dream note": "not-wired",
  "dream note remove": "not-wired",
  "dream notes": "not-wired",
  topic: "not-wired",
  "topic list": "not-wired",
  "topic search": "not-wired",
  "topic show": "not-wired",
  "topic mark": "not-wired",
  "topic export": "not-wired",
};

/**
 * One sentence per barrier code, in each language.
 *
 * The English values are the existing GUI wording, and the Chinese values are
 * its existing translation, so a reason drawn from here reads exactly like the
 * same reason drawn from the feedback surface. The test compares them with the
 * translation catalogue rather than accepting a paraphrase.
 */
const BARRIER_TEXT: Readonly<Record<Locale, Readonly<Record<ConversationCommandBarrier, string>>>> =
  {
    en: {
      "not-wired": "This action is not connected in this build yet.",
      "shell-only": "This command is available in the terminal interface.",
      "host-native": "Use the window or editor controls for this action.",
      "backend-only": "This command needs a backend that this connection does not provide.",
      "unproven-backend": "This backend has no confirmed equivalent for clearing messages.",
    },
    "zh-CN": {
      "not-wired": "此版本尚未接通这项操作。",
      "shell-only": "此命令用于终端界面。",
      "host-native": "请使用窗口或编辑器自带的控件。",
      "backend-only": "当前连接的后端不提供此命令所需的功能。",
      "unproven-backend": "尚未确认此后端上等效的消息清空方式。",
    },
  };

/** What one offered path is called, and why it cannot run when it cannot. */
export interface ConversationCommandCopy {
  /** The one-line description, in the requested language. */
  readonly detail: string;
  /** The tree's barrier code, present exactly when the build cannot run the path. */
  readonly barrier?: ConversationCommandBarrier;
  /** The barrier's sentence, in the requested language; absent when it can run. */
  readonly unavailable?: string;
}

/**
 * Every offered path, in menu order.
 *
 * Read from the Chinese table's key order, which follows the catalogue's menu
 * order. The test compares the set with the tree's offered rows, so this cannot
 * quietly become a second list of paths that only agrees with itself.
 */
export const COMMAND_COPY_PATHS: readonly ConversationCommandCopyPath[] = Object.freeze(
  Object.keys(COMMAND_DETAIL_ZH) as ConversationCommandCopyPath[],
);

/** Whether a string is one of the paths this module has copy for. */
export function isCommandCopyPath(path: string): path is ConversationCommandCopyPath {
  return Object.hasOwn(COMMAND_DETAIL_ZH, path);
}

/**
 * The sentence for one barrier code, in the reader's language.
 *
 * Exported so a surface that already holds a code -- the feedback line for an
 * unavailable path, for example -- can draw the same sentence this module draws
 * for a menu row, without going through a path lookup.
 *
 * @param barrier the tree's reason code
 * @param locale the reader's language
 * @returns one sentence
 */
export function commandBarrierText(barrier: ConversationCommandBarrier, locale: Locale): string {
  return BARRIER_TEXT[locale][barrier];
}

/**
 * The copy for one canonical path, or `undefined` when this module does not know
 * it.
 *
 * A canonical offered path always answers from the tables above. Everything else
 * -- a hidden path, a retired spelling, a slash form, a runtime-declared mod
 * command -- answers `undefined`; the caller decides whether a runtime
 * description applies, and does that through {@link runtimeCommandCopy}. Keeping
 * the two apart is what stops a missing row from being silently filled by an
 * unrelated sentence.
 *
 * @param path canonical path without the leading slash, as the tree returns it
 * @param locale the reader's language
 * @returns the copy, or `undefined` for a path outside the offered set
 */
export function commandCopyOf(path: string, locale: Locale): ConversationCommandCopy | undefined {
  const table: Readonly<Record<string, string>> =
    locale === "zh-CN" ? COMMAND_DETAIL_ZH : COMMAND_DETAIL_EN;
  const detail = table[path];

  if (detail === undefined) return undefined;

  const barrier = isCommandCopyPath(path) ? COMMAND_BARRIERS[path] : undefined;

  return barrier === undefined
    ? { detail }
    : { detail, barrier, unavailable: commandBarrierText(barrier, locale) };
}

/**
 * The copy for a runtime-declared mod command.
 *
 * The runtime's description is the only text that exists for a word this build
 * did not ship, so it is returned unchanged: inventing a translation for a name
 * the build cannot see the meaning of would be worse than showing the mod's own
 * words. There is no locale argument for the same reason -- there is nothing to
 * choose between.
 *
 * @param description the runtime's description for the mod command
 * @returns the copy row the candidate list draws
 */
export function runtimeCommandCopy(description: string): ConversationCommandCopy {
  return { detail: description };
}
