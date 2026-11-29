/**
 * check-module-ownership.mjs - gate: module ownership boundaries and no barrel forwarding.
 *
 * Usage:
 *   node scripts/check-module-ownership.mjs               # scan packages, apps, scripts
 *   node scripts/check-module-ownership.mjs --root <dir>  # scan another tree (self-tests only)
 *   node scripts/check-module-ownership.mjs --verbose     # diagnostics on stderr only
 *
 * Two checks share one pass over the tree. Parsing and path resolution live in
 * ./lib/module-ownership-sources.mjs; this file owns the policy and the verdicts.
 *
 *   A. module-ownership
 *      Every dependency edge is resolved to a real repo-relative path. If the
 *      resolved target matches a `modules[].path` domain, the importing file must
 *      match one of that entry's `allowedImporters` globs, otherwise the edge is a
 *      violation. Matching happens on resolved paths, not on the specifier, so a
 *      relative import such as ../../core/src/engine/x.ts is caught exactly like
 *      @haruyuki/core/src/engine/x.ts. An edge whose importer also lives inside the
 *      same domain is always allowed, so a domain never has to allow-list itself.
 *      A rule in a non-empty rule set that matches no imported file at all is a
 *      configuration failure (exit 2), not a pass: a trailing slash or a renamed
 *      directory would otherwise disable the boundary silently.
 *
 *      Resolved paths are canonical (realpath relative to the canonical root, see
 *      ./lib/module-ownership-sources.mjs) and globs are matched case-insensitively
 *      by folding both sides to lower case. A case variant of a protected directory
 *      on Windows, or a junction that aliases it, therefore cannot bypass a rule.
 *
 *   B. barrel
 *      A pure forwarding module is a violation unless `barrels.allow` matches its
 *      path. A file is a barrel when it has at least one forwarding export
 *      (`export * from "x"` / `export {...} from "x"`) and every statement is a
 *      forwarding export, an import or an empty statement. Any local declaration
 *      (function, class, const, type, interface, enum, namespace), any executable
 *      statement, `export {a}` without `from`, `export default`, `export =` and
 *      `export {}` all disqualify the file, so
 *      `export * from "./a"; export const own = 1;` is NOT a barrel and the current
 *      placeholder index.ts files (one exported const each) are NOT barrels.
 *      Declaration files (*.d.ts / *.d.mts / *.d.cts) are excluded.
 *
 * Config: scripts/module-ownership.json, read from the scanned root.
 *   The file must exist: a missing policy is a script failure (exit 2), never an
 *   empty one, because a gate that silently stops protecting anything is worse than
 *   a red gate. A `--root` self-test tree therefore has to create its own copy at
 *   <root>/scripts/module-ownership.json. Unknown keys are rejected so a typo cannot
 *   silently disable a rule; keys prefixed with "_" are documentation and ignored.
 *
 * Resolution boundary (stated so a miss is visible rather than assumed; details in
 * ./lib/module-ownership-sources.mjs)
 *   in-repo   Relative specifiers and workspace package specifiers. They must
 *             resolve; a failure becomes an "unresolved" violation.
 *   external  Node builtins and bare names installed in a node_modules directory.
 *   host      The bare specifier "vscode" imported from a module that the VS Code
 *             extension host entry bundles. The host injects that module, so no
 *             file exists to resolve; see "Host-provided modules" below. Every
 *             other name, every "vscode/..." subpath and every "vscode" import
 *             outside that graph stays unresolved.
 *   else      Unresolved: an in-repo specifier matching nothing, a path escaping the
 *             root, or a bare name that is neither workspace, builtin, installed nor
 *             host-provided. --verbose lists each one, and a non-empty config adds one
 *             `unresolved` violation, because a blind resolver disables check A without
 *             saying so.
 *
 * Host-provided modules
 *   `vscode` is injected by the VS Code extension host; it is not installed under
 *   node_modules (only its types are), so the resolver alone reports it unresolved.
 *   Recognising it as external is deliberately narrower than "every bare name in
 *   apps/vscode":
 *     - only the exact specifier "vscode": the host injects no subpaths, so
 *       `vscode/foo` and a typo remain unresolved imports that a reader must fix;
 *     - only a file under apps/vscode/src/ that the extension host entry
 *       (apps/vscode/src/extension.ts) bundles and the core child entry
 *       (apps/vscode/src/core/entry.ts) does not, both computed by following the
 *       resolved import edges, so the allowance tracks the bundles instead of a
 *       hand-copied directory list;
 *     - never apps/vscode/src/webview/**, the panel document: it is built by Vite
 *       and loaded in an iframe, where no host module exists;
 *     - never apps/vscode/src/core/** (the child's own Node entry, forked as a
 *       separate bundle) and never a module the child bundle also reaches: no
 *       host module exists in either place;
 *     - never another app or an internal package, even one the extension bundle
 *       also inlines: the same file loads in the Electron shell or the core child,
 *       where the host API is absent.
 *   A `vscode` import anywhere else, and any other unknown bare name, still
 *   produces the unresolved violation. Refusing is the safe direction: the gate
 *   goes red instead of silently going blind.
 *
 * Scope
 *   Directories: packages, apps, scripts.
 *   Extensions:  .ts .tsx .mts .cts .js .mjs .cjs .jsx. Declaration files are scanned
 *   for ownership edges but excluded from check B.
 *   Skipped dirs (any depth): node_modules, dist, out, build, coverage, fixtures,
 *   _research, docs. Symbolic links are skipped.
 *
 * Failure policy (exit 2, never a pass)
 *   Missing, unreadable or malformed config, unknown config keys, a bad --root, zero
 *   source files, a workspace package.json that does not parse, or a `modules[]` rule
 *   in a non-empty rule set that matched no imported file.
 *
 * Output
 *   One violation per line: <file>:<line> <rule> <message>. Paths are posix and every
 *   message is English. Rules: module-ownership, barrel, unresolved.
 *
 * Exit codes: 0 = pass, 1 = violation, 2 = the script or its configuration is broken.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { runGate, toPosix } from "./lib/gate-cli.mjs";
import {
  analyzeSource,
  isDeclarationFile,
  isDirectory,
  loadWorkspacePackages,
  parseSource,
  resolveDependency,
  SOURCE_EXTENSIONS,
} from "./lib/module-ownership-sources.mjs";

/** Repo-relative location of the policy file. */
const CONFIG_PATH = "scripts/module-ownership.json";

/**
 * The VS Code extension host entry. `apps/vscode/package.json` names the built
 * artifact; this is the source the apps/vscode build bundles into it.
 */
const VSCODE_HOST_ENTRY = "apps/vscode/src/extension.ts";

/**
 * The core child's own entry, forked by the extension host as a separate Node
 * process. It is a second bundle: the host API is absent there.
 */
const VSCODE_CHILD_ENTRY = "apps/vscode/src/core/entry.ts";

/** Directory a host-provided allowance is confined to. */
const VSCODE_HOST_ROOT = "apps/vscode/src/";

/**
 * Bare specifiers the shell host injects instead of installing them. The value
 * is documentation only; membership is the whole allowance.
 */
const HOST_PROVIDED_MODULES = new Set(["vscode"]);

/** Top-level directories that belong to this gate. */
const SCAN_DIRS = ["packages", "apps", "scripts"];

/** Directory names skipped at any depth. */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "fixtures",
  "_research",
  "docs",
]);

await runGate(collectViolations, { flags: ["verbose"] });

/**
 * Gate body: scan once, run both checks, return every violation.
 *
 * @param {{ root: string, flags: Record<string, boolean> }} args
 * @returns {import("./lib/gate-cli.mjs").Violation[]}
 */
function collectViolations({ root, flags }) {
  const verbose = flags.verbose === true;
  const config = readConfig(root);
  const files = scanSourceFiles(root);
  const workspace = loadWorkspacePackages(root);

  // Read, parse and resolve once. The two checks and the host-entry graph below
  // all consume the same answers, and resolving twice would repeat every probe.
  const sources = files.map((file) => ({
    file,
    analysis: analyzeSource(parseSource(file, readFileSync(path.posix.join(root, file), "utf8"))),
  }));
  const edges = resolveEdges(root, sources, workspace);
  const hostEntries = hostEntryFiles(edges);

  if (verbose) {
    console.error(
      `config: ${CONFIG_PATH} (${config.modules.length} module rule(s), ` +
        `barrels.forbid=${String(config.barrels.forbid)}, ${config.barrels.allow.length} allowed barrel(s))`,
    );
    console.error(`scanned: ${files.length} source file(s) under ${root}`);
  }

  /** @type {import("./lib/gate-cli.mjs").Violation[]} */
  const violations = [];
  /** @type {{ file: string, line: number, specifier: string, form: string }[]} */
  const unresolved = [];
  /** @type {{ file: string, line: number, specifier: string, form: string }[]} */
  const hostProvided = [];
  /** @type {number[]} */
  const matchedByRule = config.modules.map(() => 0);
  /** @type {string[]} */
  const barrels = [];
  let repoEdges = 0;
  let externalEdges = 0;

  for (const { file, analysis } of sources) {
    // Check B: a pure forwarding module hides ownership.
    if (
      config.barrels.forbid &&
      analysis.isBarrel &&
      !isDeclarationFile(file) &&
      !matchesAny(config.barrels.allowGlobs, file)
    ) {
      barrels.push(file);
      violations.push({
        file,
        line: analysis.firstForwardingLine,
        rule: "barrel",
        message:
          `pure forwarding module: ${analysis.forwarding} re-export statement(s) and no local ` +
          `declaration; import from the defining module instead, or add the path to ` +
          `"barrels.allow" in ${CONFIG_PATH}`,
      });
    }

    // Check A: a protected module may only be imported by its allow list.
    for (const { dependency, resolution } of edges.get(file) ?? []) {
      if (resolution.kind === "external") {
        externalEdges += 1;
        continue;
      }

      if (resolution.kind === "unresolved") {
        // A host-injected module has no file by design. It is external only for
        // the bundle that the host loads; see "Host-provided modules" above.
        if (isHostProvided(dependency.specifier, file, hostEntries)) {
          hostProvided.push({
            file,
            line: dependency.line,
            specifier: dependency.specifier,
            form: dependency.form,
          });
          externalEdges += 1;
          continue;
        }

        unresolved.push({
          file,
          line: dependency.line,
          specifier: dependency.specifier,
          form: dependency.form,
        });
        continue;
      }

      repoEdges += 1;

      for (const [index, rule] of config.modules.entries()) {
        if (!rule.pathRegExp.test(foldPath(resolution.file))) {
          continue;
        }

        matchedByRule[index] += 1;

        // Inside the same domain is the normal case and needs no allow entry.
        if (rule.pathRegExp.test(foldPath(file)) || matchesAny(rule.importerGlobs, file)) {
          continue;
        }

        const allowed =
          rule.allowedImporters.length === 0 ? "(nobody)" : rule.allowedImporters.join(", ");
        const reason = rule.reason === "" ? "" : `; reason: ${rule.reason}`;

        violations.push({
          file,
          line: dependency.line,
          rule: "module-ownership",
          message:
            `${dependency.form} "${dependency.specifier}" resolves to ${resolution.file}, a protected ` +
            `module; allowed importers: ${allowed}${reason}`,
        });
      }
    }
  }

  if (verbose) {
    for (const item of hostProvided) {
      console.error(`host-provided: ${item.file}:${item.line} "${item.specifier}" (${item.form})`);
    }

    for (const item of unresolved) {
      console.error(`unresolved: ${item.file}:${item.line} "${item.specifier}" (${item.form})`);
    }

    for (const [index, rule] of config.modules.entries()) {
      if (matchedByRule[index] === 0) {
        console.error(
          `warning: modules[${index}].path "${rule.path}" matched no imported file; ` +
            "the rule protects nothing in this tree",
        );
      }
    }

    console.error(
      `edges: ${repoEdges} in-repo, ${externalEdges} external ` +
        `(${hostProvided.length} host-provided), ${unresolved.length} unresolved; ` +
        `barrels: ${barrels.length === 0 ? "none" : barrels.join(", ")}`,
    );
  }

  // A resolver that cannot resolve an in-repo import is a blind check, so the
  // failure itself is reported instead of being dropped.
  if (unresolved.length > 0 && isConfigActive(config)) {
    const shown = unresolved
      .slice(0, 5)
      .map((item) => `"${item.specifier}" in ${item.file}:${item.line}`)
      .join(", ");
    const more = unresolved.length > 5 ? ` (+${unresolved.length - 5} more)` : "";

    violations.push({
      file: unresolved[0].file,
      line: unresolved[0].line,
      rule: "unresolved",
      message:
        `${unresolved.length} in-repo import(s) do not resolve to a repository path: ${shown}${more}; ` +
        "an unresolved import makes this gate blind, so fix the specifier or declare the dependency",
    });
  }

  // A rule in a non-empty rule set that matched nothing is a typo (a trailing
  // slash, a renamed directory), not protection. Failing here is the only way to
  // keep the boundary from silently protecting nothing.
  const unmatchedRules = config.modules.filter((_, index) => matchedByRule[index] === 0);

  if (unmatchedRules.length > 0) {
    const listed = unmatchedRules.map((rule) => `"${rule.path}"`).join(", ");

    throw new Error(
      `${CONFIG_PATH}: modules[].path ${listed} matched no imported file under ${root}; ` +
        "a rule that protects nothing is a configuration error, not a pass",
    );
  }

  return violations;
}

/**
 * Resolve every dependency of every scanned file exactly once.
 *
 * @param {string} root absolute scan root
 * @param {{ file: string, analysis: ReturnType<typeof analyzeSource> }[]} sources
 * @param {Map<string, import("./lib/module-ownership-sources.mjs").WorkspacePackage>} workspace
 * @returns {Map<string, { dependency: import("./lib/module-ownership-sources.mjs").Dependency, resolution: import("./lib/module-ownership-sources.mjs").Resolution }[]>}
 */
function resolveEdges(root, sources, workspace) {
  /** @type {Map<string, { dependency: import("./lib/module-ownership-sources.mjs").Dependency, resolution: import("./lib/module-ownership-sources.mjs").Resolution }[]>} */
  const edges = new Map();

  for (const { file, analysis } of sources) {
    edges.set(
      file,
      analysis.dependencies.map((dependency) => ({
        dependency,
        resolution: resolveDependency(root, file, dependency.specifier, workspace),
      })),
    );
  }

  return edges;
}

/**
 * Files the VS Code extension host entry bundles, as repo-relative paths.
 *
 * The host provides `vscode` to the modules inside its own bundle, so the set is
 * what only the extension host entry's resolved module graph contains: the graph
 * from apps/vscode/src/extension.ts, cut to apps/vscode/src, minus every file the
 * core child entry also reaches. Following the edges the resolver already
 * produced ties the allowance to the bundles the build actually makes, instead
 * of a hand-maintained directory list that can drift. A tree without the host
 * entry yields an empty set: the allowance does not exist there, so its imports
 * stay unresolved.
 *
 * @param {Map<string, { resolution: import("./lib/module-ownership-sources.mjs").Resolution }[]>} edges
 * @returns {Set<string>}
 */
function hostEntryFiles(edges) {
  const hostBundle = reachableFrom(edges, VSCODE_HOST_ENTRY);
  const childBundle = reachableFrom(edges, VSCODE_CHILD_ENTRY);

  for (const file of [...hostBundle]) {
    // The extension bundle inlines internal packages too, but the same files
    // load in the Electron shell and the core child, where no host module
    // exists. A file in both apps/vscode bundles is just as unsafe.
    if (!file.startsWith(VSCODE_HOST_ROOT) || childBundle.has(file)) {
      hostBundle.delete(file);
    }
  }

  return hostBundle;
}

/**
 * Every file reachable from an entry through resolved in-repo edges, the entry
 * included. Edges are followed across packages on purpose: reachability is a
 * property of the bundle, and callers decide which paths they may keep.
 *
 * @param {Map<string, { resolution: import("./lib/module-ownership-sources.mjs").Resolution }[]>} edges
 * @param {string} entry repo-relative entry path
 * @returns {Set<string>}
 */
function reachableFrom(edges, entry) {
  const reachable = new Set();

  if (!edges.has(entry)) {
    return reachable;
  }

  /** @type {string[]} */
  const pending = [entry];

  while (pending.length > 0) {
    const file = pending.pop();

    if (file === undefined || reachable.has(file)) {
      continue;
    }

    reachable.add(file);

    for (const { resolution } of edges.get(file) ?? []) {
      if (resolution.kind === "resolved" && !reachable.has(resolution.file)) {
        pending.push(resolution.file);
      }
    }
  }

  return reachable;
}

/**
 * True when a bare specifier is injected by a shell host for this importer.
 *
 * @param {string} specifier
 * @param {string} file repo-relative importer path
 * @param {Set<string>} hostEntries
 * @returns {boolean}
 */
function isHostProvided(specifier, file, hostEntries) {
  return HOST_PROVIDED_MODULES.has(specifier) && hostEntries.has(file);
}

/**
 * Read and validate the policy file.
 *
 * Anything unexpected throws: the caller maps it to exit code 2, so a broken policy
 * can never be mistaken for a clean tree.
 *
 * @param {string} root
 * @returns {{ modules: { path: string, pathRegExp: RegExp, allowedImporters: string[], importerGlobs: { pattern: string, regexp: RegExp }[], reason: string }[], barrels: { forbid: boolean, allow: string[], allowGlobs: { pattern: string, regexp: RegExp }[] } }}
 */
function readConfig(root) {
  const configFile = path.posix.join(root, CONFIG_PATH);
  let text;

  try {
    text = readFileSync(configFile, "utf8");
  } catch (error) {
    throw new Error(
      `cannot read ${CONFIG_PATH} under ${root}: ${messageOf(error)}; ` +
        "a gate without a policy file must not report PASS",
    );
  }

  let parsed;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    // Node repeats "is not valid JSON" at the end of its SyntaxError message.
    const detail = messageOf(error).replace(/\s*is not valid JSON$/i, "");

    throw new Error(`${CONFIG_PATH} is not valid JSON: ${detail}`);
  }

  if (!isRecord(parsed)) {
    throw new Error(`${CONFIG_PATH} must contain a JSON object`);
  }

  rejectUnknownKeys(parsed, ["modules", "barrels"], CONFIG_PATH);

  if (!Array.isArray(parsed.modules)) {
    throw new Error(`${CONFIG_PATH}: "modules" must be an array`);
  }

  const modules = parsed.modules.map((entry, index) => readModuleEntry(entry, index));
  const barrels = parsed.barrels;

  if (!isRecord(barrels)) {
    throw new Error(`${CONFIG_PATH}: "barrels" must be an object with "forbid" and "allow"`);
  }

  rejectUnknownKeys(barrels, ["forbid", "allow"], `${CONFIG_PATH}: barrels`);

  if (typeof barrels.forbid !== "boolean") {
    throw new Error(`${CONFIG_PATH}: "barrels.forbid" must be a boolean`);
  }

  const allow = barrels.allow === undefined ? [] : barrels.allow;

  if (!Array.isArray(allow)) {
    throw new Error(`${CONFIG_PATH}: "barrels.allow" must be an array of globs`);
  }

  return {
    modules,
    barrels: {
      forbid: barrels.forbid,
      allow: allow.map((pattern, index) => readPattern(pattern, `barrels.allow[${index}]`)),
      allowGlobs: readGlobList(allow, "barrels.allow"),
    },
  };
}

/**
 * Validate one entry of `modules`.
 *
 * @param {unknown} entry
 * @param {number} index
 * @returns {{ path: string, pathRegExp: RegExp, allowedImporters: string[], importerGlobs: { pattern: string, regexp: RegExp }[], reason: string }}
 */
function readModuleEntry(entry, index) {
  const where = `modules[${index}]`;

  if (!isRecord(entry)) {
    throw new Error(`${CONFIG_PATH}: ${where} must be an object`);
  }

  rejectUnknownKeys(entry, ["path", "allowedImporters", "reason"], `${CONFIG_PATH}: ${where}`);

  const pattern = readPattern(entry.path, `${where}.path`);

  if (!Array.isArray(entry.allowedImporters)) {
    throw new Error(`${CONFIG_PATH}: ${where}.allowedImporters must be an array of globs`);
  }

  const allowedImporters = entry.allowedImporters.map((item, itemIndex) =>
    readPattern(item, `${where}.allowedImporters[${itemIndex}]`),
  );

  if (entry.reason !== undefined && typeof entry.reason !== "string") {
    throw new Error(`${CONFIG_PATH}: ${where}.reason must be a string when present`);
  }

  return {
    path: pattern,
    pathRegExp: compileGlob(pattern),
    allowedImporters,
    importerGlobs: allowedImporters.map((item) => ({ pattern: item, regexp: compileGlob(item) })),
    reason: entry.reason ?? "",
  };
}

/**
 * Validate an array of glob strings.
 *
 * @param {unknown[]} values
 * @param {string} where
 * @returns {{ pattern: string, regexp: RegExp }[]}
 */
function readGlobList(values, where) {
  return values.map((value, index) => {
    const pattern = readPattern(value, `${where}[${index}]`);

    return { pattern, regexp: compileGlob(pattern) };
  });
}

/**
 * Validate one repo-relative posix glob string.
 *
 * @param {unknown} value
 * @param {string} where
 * @returns {string}
 */
function readPattern(value, where) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${CONFIG_PATH}: ${where} must be a non-empty string`);
  }

  if (value.includes("\\")) {
    throw new Error(`${CONFIG_PATH}: ${where} contains backslashes; use posix "/" separators`);
  }

  let pattern = value.trim();

  while (pattern.startsWith("./")) {
    pattern = pattern.slice(2);
  }

  if (pattern.startsWith("/")) {
    throw new Error(`${CONFIG_PATH}: ${where} must be repo-relative, not absolute`);
  }

  if (pattern.split("/").includes("..")) {
    throw new Error(`${CONFIG_PATH}: ${where} must not climb out of the repository with ".."`);
  }

  return pattern;
}

/**
 * Compile a repo-relative posix glob into an anchored regular expression.
 *
 * Supported: "?" (one non-slash character), "*" (any run inside one segment), "**"
 * (any run across segments) and "**\/" (zero or more leading segments, so "**\/*.ts"
 * also matches a file at the repository root).
 *
 * The pattern is folded to lower case here and candidates are folded with
 * foldPath(), so matching is case-insensitive on every platform: the repository
 * lives on Windows, where "ENGINE" and "engine" are the same directory.
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
function compileGlob(pattern) {
  const folded = pattern.toLowerCase();
  let source = "";

  for (let index = 0; index < folded.length; index += 1) {
    const char = folded[index];

    if (char === "*") {
      if (folded[index + 1] === "*") {
        if (folded[index + 2] === "/") {
          source += "(?:[^/]+/)*";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }

      continue;
    }

    if (char === "?") {
      source += "[^/]";
      continue;
    }

    source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  return new RegExp(`^${source}$`);
}

/**
 * Drop the files git ignores, leaving the ones a reviewer would call source.
 *
 * The gate judges the repository, not whatever is on disk. `apps/desktop/runtime`
 * and `apps/desktop/release` are written by the packaging pipeline and gitignored;
 * a walk that trusts the filesystem reads the bundled engine as source and reports
 * forty-six unresolved imports nobody wrote. On a clean checkout the gate is green,
 * on a developer's machine after `package` it is red.
 *
 * Ignore rules are asked for rather than inferring "tracked is source": a file a
 * developer has just written is untracked and still deserves judging, while a build
 * artifact is both untracked and ignored. One call for the whole list - exit 1
 * means nothing was ignored, and any other failure drops nothing, because a noisy
 * gate is better than a blind one.
 *
 * @param {string} root absolute scan root
 * @param {string[]} files root-relative posix paths
 * @returns {string[]}
 */
function dropIgnoredFiles(root, files) {
  if (files.length === 0) {
    return files;
  }

  try {
    const listed = execFileSync("git", ["check-ignore", "-z", "--stdin"], {
      cwd: root,
      input: files.join("\0"),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
    });

    const ignored = new Set(
      listed
        .split("\0")
        .filter((entry) => entry !== "")
        .map((entry) => toPosix(entry)),
    );

    return files.filter((file) => !ignored.has(toPosix(file)));
  } catch (error) {
    if (error !== null && typeof error === "object" && "status" in error && error.status === 1) {
      return files;
    }

    return files;
  }
}

/**
 * List repo-relative posix paths of every in-scope source file.
 *
 * @param {string} root
 * @returns {string[]}
 */
function scanSourceFiles(root) {
  /** @type {string[]} */
  const collected = [];

  for (const dirName of SCAN_DIRS) {
    const directory = path.posix.join(root, dirName);

    if (!isDirectory(directory)) {
      continue;
    }

    walk(directory, root, collected);
  }

  const files = dropIgnoredFiles(root, collected).sort();

  if (files.length === 0) {
    throw new Error(
      `no source files found under ${SCAN_DIRS.join(", ")} in ${root}; ` +
        "refusing to report PASS without inspecting anything",
    );
  }

  return files;
}

/**
 * Depth-first walk collecting in-scope files as repo-relative posix paths.
 *
 * @param {string} directory Absolute posix directory.
 * @param {string} root Absolute posix scan root.
 * @param {string[]} files Accumulator.
 * @returns {void}
 */
function walk(directory, root, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.posix.join(directory, entry.name);

    if (entry.isSymbolicLink()) {
      continue;
    }

    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        walk(absolute, root, files);
      }

      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (!SOURCE_EXTENSIONS.has(path.posix.extname(entry.name).toLowerCase())) {
      continue;
    }

    files.push(toPosix(path.posix.relative(root, absolute)));
  }
}

/**
 * True when at least one check is enabled by the config.
 *
 * @param {{ modules: unknown[], barrels: { forbid: boolean } }} config
 * @returns {boolean}
 */
function isConfigActive(config) {
  return config.modules.length > 0 || config.barrels.forbid;
}

/**
 * @param {{ pattern: string, regexp: RegExp }[]} globs
 * @param {string} file
 * @returns {boolean}
 */
function matchesAny(globs, file) {
  const folded = foldPath(file);

  return globs.some((glob) => glob.regexp.test(folded));
}

/**
 * Fold a repo-relative path for glob comparison only.
 *
 * Windows file systems are case-insensitive, so "ENGINE" and "engine" denote the
 * same directory there. Folding both the compiled glob and the candidate keeps a
 * rule from being bypassed by a case variant. Never use the folded form in output.
 *
 * @param {string} value
 * @returns {string}
 */
function foldPath(value) {
  return toPosix(value).toLowerCase();
}

/**
 * Reject keys that are neither expected nor documentation ("_" prefix).
 *
 * @param {Record<string, unknown>} record
 * @param {string[]} allowed
 * @param {string} where
 * @returns {void}
 */
function rejectUnknownKeys(record, allowed, where) {
  const known = new Set(allowed);

  for (const key of Object.keys(record)) {
    if (key.startsWith("_") || known.has(key)) {
      continue;
    }

    throw new Error(`${where}: unknown key "${key}"; expected one of ${allowed.join(", ")}`);
  }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
