/**
 * map.mjs - render `command-map.generated.ts` and compare it with the frozen
 * artifact. Validation lives in `lib/map-checks.mjs`; this module owns
 * bytes, ordering and the read-side checks around them.
 *
 * Pipeline:
 *
 *   snapshot.json + capabilities.json
 *     -> collectViolations() from lib/map-checks.mjs
 *     -> emitMap() renders the frozen export shape
 *     -> checkMap() compares the bytes with the committed artifact
 *
 * The artifact is the only definition of the wire vocabulary: it exports
 * `CapabilityScope`, `CapabilityShape`, `CapabilityName`, `CapabilityMeta`,
 * `CAPABILITY_TO_WIRE`, `CAPABILITY_META` and `CAPABILITY_SNAPSHOT_ENGINE`, and
 * nothing else. Field shapes stay in the snapshot; they are never copied here.
 *
 * Determinism
 *   Names are emitted in code-unit (lexicographic) order, keys inside one meta
 *   object follow the interface order, and the header digests come from a
 *   canonical JSON serialization (object keys sorted recursively) instead of the
 *   raw file bytes. Re-formatting `snapshot.json` or reordering a JSON object
 *   therefore does not dirty the artifact; only a content change does. The
 *   generation path never reads the clock, the locale or the environment.
 *
 * Formatting
 *   The emitter matches Prettier 3 at the repository settings (printWidth 100, 2
 *   spaces, double quotes, trailing commas, LF) byte for byte, because the
 *   artifact must pass `prettier --check` and the pre-commit hook (risk R-11).
 *   When the emitter and Prettier disagree, change the emitter - never the gate.
 *   Long string values are the one place Prettier cannot wrap, so those lines may
 *   exceed 100 columns by construction; Prettier itself makes the same choice.
 *
 * Failure semantics
 *   Broken input (missing file, unparseable JSON, unsupported `schemaVersion`)
 *   throws: that is exit code 2 territory, never a violation. Data disagreements
 *   are returned as violations (exit code 1): a snapshot that violates the v1
 *   schema is `contract-stale`, a malformed capability table is `contract-map`,
 *   and a failed parity invariant is `contract-cover`. A missing or hand-edited
 *   artifact is a `contract-stale` violation, because that is the drift this gate
 *   exists to catch. `generateMap` refuses to emit code while an error is
 *   outstanding, so a red table can never be frozen into the artifact.
 *
 * Nothing here writes to disk. `--write` belongs to the CLI layer (Lead) and the
 * gate wrapper (`check-contract.mjs`) is separate; this module only supplies
 * the generated text and the verdict.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPABILITIES_FILE,
  CAPABILITY_FLAG_KEYS,
  CAPABILITY_SCOPES,
  CAPABILITY_SHAPES,
  MAP_DETAILS_FILE,
  MAP_DETAILS_REST_FILE,
  MAP_FILE,
  MAP_RULES,
  SNAPSHOT_FILE,
  checkParityViolations,
  collectViolations,
  compareStrings,
  requireCapabilities,
  requireCapabilitiesVersion,
  requireSnapshot,
  requireSnapshotVersion,
  sortViolations,
} from "./lib/map-checks.mjs";
import { validateSnapshot } from "./lib/schema.mjs";
import { checkParityConsistency } from "./extract-parity.mjs";

export {
  CAPABILITIES_FILE,
  CAPABILITY_DOMAINS,
  CAPABILITY_SCOPES,
  CAPABILITY_SHAPES,
  MAP_CHECK_CODES,
  MAP_DETAILS_FILE,
  MAP_DETAILS_REST_FILE,
  MAP_FILE,
  MAP_RULES,
  SNAPSHOT_FILE,
} from "./lib/map-checks.mjs";

/** Repository root, resolved from this module so the gate does not depend on cwd. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Prettier `printWidth` for this repository (`.prettierrc.json`). */
const PRINT_WIDTH = 100;

/**
 * Module specifier the details artifact uses to reach the second half of
 * `CAPABILITY_META`.
 *
 * Derived from {@link MAP_DETAILS_REST_FILE} so the two paths cannot drift: the
 * generated import always names the file `contract:generate` actually writes.
 */
const DETAILS_REST_MODULE =
  `./${MAP_DETAILS_REST_FILE.slice(MAP_DETAILS_REST_FILE.lastIndexOf("/") + 1)}`.replace(
    /\.ts$/,
    ".js",
  );

/** Module specifier the details artifact uses to reach the main artifact. */
const MAIN_MODULE = `./${MAP_FILE.slice(MAP_FILE.lastIndexOf("/") + 1)}`.replace(/\.ts$/, ".js");

/** Order of the optional keys inside one `CAPABILITY_META` object (07 section 4.3). */
const META_KEY_ORDER = Object.freeze([
  "wire",
  "since",
  "scope",
  "shape",
  "proposal",
  "pending",
  "fallback",
  "legacy",
  "detail",
  "notes",
]);

/**
 * Convert a path to posix separators.
 *
 * @param {string} value
 * @returns {string}
 */
function toPosix(value) {
  return String(value).replaceAll("\\", "/");
}

/**
 * Repo-relative posix form of a path, or the absolute posix path when the file
 * lives outside the repository (the tests use a temp directory).
 *
 * @param {string} filePath
 * @returns {string}
 */
function displayPath(filePath) {
  const absolute = path.resolve(filePath);
  const relative = toPosix(path.relative(REPO_ROOT, absolute));

  return relative.startsWith("..") ? toPosix(absolute) : relative;
}

/**
 * Default absolute path of one repository artifact.
 *
 * @param {string} repoRelative
 * @returns {string}
 */
function repoPath(repoRelative) {
  return path.join(REPO_ROOT, ...repoRelative.split("/"));
}

/**
 * True for a non-null, non-array object.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Canonical JSON: object keys sorted recursively, arrays kept in order.
 *
 * This is what the header digest hashes, so the artifact stays stable when a
 * JSON file is re-indented or its keys are reordered.
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareStrings);
    const body = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",");

    return `{${body}}`;
  }

  return JSON.stringify(value);
}

/**
 * First 12 hex characters of the sha256 of a canonical serialization.
 *
 * @param {unknown} value
 * @returns {string}
 */
function digest(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex").slice(0, 12);
}

/**
 * Read one UTF-8 text file, throwing an actionable message on failure.
 *
 * @param {string} filePath
 * @param {string} label
 * @returns {string}
 */
function readTextFile(filePath, label) {
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    const reason =
      isPlainObject(error) && typeof error.code === "string" ? error.code : String(error);

    throw new Error(`cannot read ${label} at ${toPosix(filePath)}: ${reason}`);
  }
}

/**
 * Parse one JSON text, throwing an actionable message on failure.
 *
 * @param {string} text
 * @param {string} filePath used only in the message
 * @param {string} label
 * @returns {unknown}
 */
function parseJsonText(text, filePath, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(`cannot parse ${label} at ${toPosix(filePath)} as JSON: ${reason}`);
  }
}

/**
 * Read and parse one JSON file, throwing an actionable message on failure.
 *
 * @param {string} filePath
 * @param {string} label
 * @returns {unknown}
 */
function readJsonFile(filePath, label) {
  return parseJsonText(readTextFile(filePath, label), filePath, label);
}

/**
 * Emit one string-literal union type, matching Prettier's layout.
 *
 * @param {string} typeName
 * @param {string[]} members Already-quoted literals.
 * @returns {string[]}
 */
function emitUnion(typeName, members) {
  if (members.length === 0) {
    return [`export type ${typeName} = never;`];
  }

  if (members.length === 1) {
    return [`export type ${typeName} = ${members[0]};`];
  }

  const flat = `export type ${typeName} = ${members.join(" | ")};`;

  if (flat.length <= PRINT_WIDTH) {
    return [flat];
  }

  // Prettier's "assignment layout": break after `=`, then try the union flat at
  // one indent level, and fall back to one leading-pipe member per line.
  const indented = `  ${members.join(" | ")};`;

  if (indented.length <= PRINT_WIDTH) {
    return [`export type ${typeName} =`, indented];
  }

  const lines = [`export type ${typeName} =`];

  members.forEach((member, index) => {
    const suffix = index === members.length - 1 ? ";" : "";

    lines.push(`  | ${member}${suffix}`);
  });

  return lines;
}

/**
 * Render one value of a `CapabilityMeta` property.
 *
 * @param {string} key
 * @param {unknown} value
 * @returns {string}
 */
function emitMetaValue(key, value) {
  if (CAPABILITY_FLAG_KEYS.includes(key) && value === true) {
    return "true";
  }

  return JSON.stringify(value);
}

/**
 * One `CAPABILITY_META` property, laid out the way Prettier would lay it out.
 *
 * Three shapes are possible, all decided by the 100-column line:
 *   - the whole entry on one line, when it fits;
 *   - one property per line;
 *   - `key:` alone with the value on the next line, when a single property line
 *     is still too long (Prettier does exactly this for long strings).
 *
 * @param {Record<string, unknown>} entry
 * @returns {string[]}
 */
function emitMetaProperty(entry) {
  const key = `${JSON.stringify(String(entry.name))}:`;
  const properties = [];

  for (const name of META_KEY_ORDER) {
    const value = entry[name];

    if (value === undefined) {
      continue;
    }

    properties.push({ name, value: emitMetaValue(name, value) });
  }

  const inline = properties.map((property) => `${property.name}: ${property.value}`);
  const flat = `  ${key} { ${inline.join(", ")} },`;

  if (flat.length <= PRINT_WIDTH) {
    return [flat];
  }

  const lines = [`  ${key} {`];

  for (const property of properties) {
    const single = `    ${property.name}: ${property.value},`;

    if (single.length <= PRINT_WIDTH) {
      lines.push(single);
      continue;
    }

    lines.push(`    ${property.name}:`);
    lines.push(`      ${property.value},`);
  }

  lines.push("  },");

  return lines;
}

/**
 * Emit a record literal (`CAPABILITY_TO_WIRE` or `CAPABILITY_META`).
 *
 * Exactly one of `simpleEntries` / `metaEntries` is non-null, mirroring the two
 * generated constants.
 *
 * @param {string} constName
 * @param {string} typeName `string` or `CapabilityMeta`.
 * @param {{key: string, value: string}[] | null} simpleEntries
 * @param {Record<string, unknown>[] | null} metaEntries
 * @returns {string[]}
 */
function emitRecord(constName, typeName, simpleEntries, metaEntries) {
  const suffix = ` as const satisfies Record<CapabilityName, ${typeName}>;`;
  const empty = `export const ${constName} = {}${suffix}`;

  if (simpleEntries !== null) {
    if (simpleEntries.length === 0) {
      return [empty];
    }

    const body = simpleEntries.map((entry) => `${JSON.stringify(entry.key)}: ${entry.value}`);
    const flat = `export const ${constName} = { ${body.join(", ")} }${suffix}`;

    if (flat.length <= PRINT_WIDTH) {
      return [flat];
    }

    return [
      `export const ${constName} = {`,
      ...simpleEntries.map((entry) => `  ${JSON.stringify(entry.key)}: ${entry.value},`),
      `}${suffix}`,
    ];
  }

  if (metaEntries === null) {
    throw new TypeError(`${constName} needs either simple or meta entries`);
  }

  if (metaEntries.length === 0) {
    return [empty];
  }

  const rendered = metaEntries.map((entry) => emitMetaProperty(entry));

  if (rendered.every((entry) => entry.length === 1)) {
    const inline = rendered.map((entry) => entry[0].slice(2).replace(/,$/, ""));
    const flat = `export const ${constName} = { ${inline.join(", ")} }${suffix}`;

    if (flat.length <= PRINT_WIDTH) {
      return [flat];
    }
  }

  return [`export const ${constName} = {`, ...rendered.flat(), `}${suffix}`];
}

/**
 * The three header lines every generated artifact starts with.
 *
 * Both files carry them, so a reader of either file can tell what produced it and
 * which engine it describes without opening the other one.
 *
 * @param {{snapshot: unknown, capabilities: unknown}} input
 * @returns {string[]}
 */
function emitHeader({ snapshot, capabilities }) {
  const engine = requireSnapshot(snapshot).engine;

  return [
    "// AUTO-GENERATED by scripts/contract/map.mjs - DO NOT EDIT.",
    `// source: snapshot.json@sha256:${digest(snapshot)} + capabilities.json@sha256:${digest(
      capabilities,
    )}`,
    `// engine: ${engine.version} @ ${engine.commit}`,
  ];
}

/** The capability rows of one table, sorted the way the artifact orders them. */
function sortedEntries(capabilities) {
  return requireCapabilities(capabilities)
    .slice()
    .sort((left, right) => compareStrings(String(left.name), String(right.name)));
}

/**
 * Emit the main artifact text (already Prettier-clean, LF terminated).
 *
 * This half holds the closed vocabularies, the `CapabilityName` union, the
 * `CapabilityMeta` interface and `CAPABILITY_TO_WIRE`. `CAPABILITY_META` is
 * re-exported from the details file instead of being emitted here, so neither
 * generated file approaches the 1000 line limit while the import surface stays
 * exactly the one the rest of the repository already uses.
 *
 * @param {{snapshot: unknown, capabilities: unknown}} input
 * @returns {string}
 */
function emitMap({ snapshot, capabilities }) {
  const requiredSnapshot = requireSnapshot(snapshot);
  const entries = sortedEntries(capabilities);
  const engine = requiredSnapshot.engine;
  const engineLine =
    `export const CAPABILITY_SNAPSHOT_ENGINE = { version: ${JSON.stringify(engine.version)},` +
    ` commit: ${JSON.stringify(engine.commit)} } as const;`;

  const lines = [
    ...emitHeader({ snapshot, capabilities }),
    "",
    ...emitUnion(
      "CapabilityScope",
      CAPABILITY_SCOPES.map((value) => JSON.stringify(value)),
    ),
    "",
    ...emitUnion(
      "CapabilityShape",
      CAPABILITY_SHAPES.map((value) => JSON.stringify(value)),
    ),
    "",
    "/** Literal union, lexicographic order; entries are only ever added, never renamed. */",
    ...emitUnion(
      "CapabilityName",
      entries.map((entry) => JSON.stringify(String(entry.name))),
    ),
    "",
    "export interface CapabilityMeta {",
    "  readonly wire: string;",
    "  readonly since: string;",
    "  readonly scope: CapabilityScope;",
    "  readonly shape: CapabilityShape;",
    "  readonly proposal?: string;",
    "  readonly pending?: true;",
    "  readonly fallback?: CapabilityName;",
    "  readonly legacy?: true;",
    "  readonly detail?: true;",
    "  readonly notes?: string;",
    "}",
    "",
    ...emitRecord(
      "CAPABILITY_TO_WIRE",
      "string",
      entries.map((entry) => ({
        key: String(entry.name),
        value: JSON.stringify(String(entry.wire)),
      })),
      null,
    ),
    "",
    engineLine,
  ];

  // The engine constant is emitted flat first; break it like Prettier does when
  // the single line would exceed the print width.
  const last = lines.length - 1;

  if (lines[last].length > PRINT_WIDTH) {
    lines.splice(
      last,
      1,
      "export const CAPABILITY_SNAPSHOT_ENGINE = {",
      `  version: ${JSON.stringify(engine.version)},`,
      `  commit: ${JSON.stringify(engine.commit)},`,
      "} as const;",
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Emit the details artifact text (already Prettier-clean, LF terminated).
 *
 * This half holds the first part of `CAPABILITY_META`, the record that grows by
 * one block per capability. Because it outgrew the 1000 line limit the file-size
 * gate enforces, the tail lives in {@link MAP_DETAILS_REST_FILE} and this file
 * imports and spreads it: the one exported record stays total and exhaustive, and
 * a capability missing from either half is still a compile error at the
 * `satisfies` clause.
 *
 * @param {{snapshot: unknown, capabilities: unknown}} input
 * @returns {string}
 */
function emitDetails({ snapshot, capabilities }) {
  const entries = sortedEntries(capabilities);
  const head = splitMetaEntries(entries).head;

  const lines = [
    ...emitHeader({ snapshot, capabilities }),
    "",
    `import type { CapabilityMeta, CapabilityName } from "${MAIN_MODULE}";`,
    `import { CAPABILITY_META_REST } from "${DETAILS_REST_MODULE}";`,
    "",
    "export const CAPABILITY_META = {",
    ...head.map((entry) => emitMetaProperty(entry)).flat(),
    "  ...CAPABILITY_META_REST,",
    "} as const satisfies Record<CapabilityName, CapabilityMeta>;",
  ];

  return `${lines.join("\n")}\n`;
}

/**
 * Emit the tail of `CAPABILITY_META` (already Prettier-clean, LF terminated).
 *
 * The per-row format is the same as the details artifact's, so the pair reads as
 * one record split at a boundary. The `satisfies` clause is `Partial` on
 * purpose: this file owns only the tail, and the details artifact's total check
 * is what proves the two halves together cover every capability.
 *
 * @param {{snapshot: unknown, capabilities: unknown}} input
 * @returns {string}
 */
function emitDetailsRest({ snapshot, capabilities }) {
  const entries = sortedEntries(capabilities);
  const tail = splitMetaEntries(entries).tail;

  const lines = [
    ...emitHeader({ snapshot, capabilities }),
    "",
    `import type { CapabilityMeta, CapabilityName } from "${MAIN_MODULE}";`,
    "",
    "export const CAPABILITY_META_REST = {",
    ...tail.map((entry) => emitMetaProperty(entry)).flat(),
    "} as const satisfies Partial<Record<CapabilityName, CapabilityMeta>>;",
  ];

  return `${lines.join("\n")}\n`;
}

/**
 * Split the sorted capability entries into the two emitted halves.
 *
 * The head keeps the smaller half so the details artifact stays below the limit
 * with room for its import lines; both halves are balanced enough to stay far
 * from it. Purely positional, never content-based, so the split is deterministic.
 *
 * @param {Record<string, unknown>[]} entries Sorted capability entries.
 * @returns {{head: Record<string, unknown>[], tail: Record<string, unknown>[]}}
 */
function splitMetaEntries(entries) {
  const boundary = Math.floor(entries.length / 2);

  return { head: entries.slice(0, boundary), tail: entries.slice(boundary) };
}

/**
 * Extract the capability names declared inside `CAPABILITY_TO_WIRE`.
 *
 * The artifact is the second source of truth for the map, so the stale check
 * also verifies that every declared capability survived into it.
 *
 * @param {string} text Artifact bytes.
 * @returns {string[] | null} Names in file order, or null when the block is absent.
 */
export function parseGeneratedNames(text) {
  if (typeof text !== "string") {
    return null;
  }

  const anchor = "export const CAPABILITY_TO_WIRE = ";
  const start = text.indexOf(anchor);

  if (start === -1) {
    return null;
  }

  const open = text.indexOf("{", start);
  const close = text.indexOf("} as const satisfies Record<CapabilityName, string>", open);

  if (open === -1 || close === -1) {
    return null;
  }

  const body = text.slice(open + 1, close);
  const names = [];
  const keyPattern = /"((?:[^"\\]|\\.)*)"\s*:/g;
  let match = keyPattern.exec(body);

  while (match !== null) {
    try {
      names.push(JSON.parse(`"${match[1]}"`));
    } catch {
      return null;
    }

    match = keyPattern.exec(body);
  }

  return names;
}

/**
 * Generate the artifacts from the two truth sources.
 *
 * Returns `{code: 0, text, detailsText, violations}` when nothing is red
 * (violations may still hold warnings) and `{code: 1, violations}` otherwise -
 * never a partial or "plausible looking" file. `text` is the main artifact,
 * `detailsText` the details artifact and `detailsRestText` the second half of
 * the meta record; all three are written by the caller. Inputs are not mutated.
 *
 * `generatedNames` is optional and exists for the stale/consistency path: when
 * the caller passes the names read back from the committed artifact, the
 * missing / orphan checks become meaningful. A plain `contract:generate` call
 * passes nothing. `capabilitiesText` is optional too and only lets
 * `collectViolations` attach a source line to `duplicate-wire`.
 *
 * @param {{
 *   snapshot: unknown,
 *   capabilities: unknown,
 *   generatedNames?: string[] | null,
 *   capabilitiesText?: string | null,
 * }} input
 * @returns {{code: 0, text: string, detailsText: string, detailsRestText: string,
 *   violations: object[]}
 *   | {code: 1, violations: object[]}}
 *   Violations follow the `Violation` shape documented in `lib/map-checks.mjs`.
 */
export function generateMap({
  snapshot,
  capabilities,
  generatedNames = null,
  capabilitiesText = null,
}) {
  const violations = collectViolations({
    snapshot,
    capabilities,
    generatedNames,
    capabilitiesText,
  });
  const errors = violations.filter((entry) => entry.severity === "error");

  if (errors.length > 0) {
    return { code: 1, violations };
  }

  return {
    code: 0,
    text: emitMap({ snapshot, capabilities }),
    detailsText: emitDetails({ snapshot, capabilities }),
    detailsRestText: emitDetailsRest({ snapshot, capabilities }),
    violations,
  };
}

/**
 * 1-based line number where two texts first differ (`length + 1` when one is a
 * prefix of the other).
 *
 * @param {string} actual
 * @param {string} expected
 * @returns {number}
 */
function firstDifferentLine(actual, expected) {
  const actualLines = actual.split("\n");
  const expectedLines = expected.split("\n");
  const limit = Math.min(actualLines.length, expectedLines.length);

  for (let index = 0; index < limit; index += 1) {
    if (actualLines[index] !== expectedLines[index]) {
      return index + 1;
    }
  }

  return limit + 1;
}

/**
 * Best-effort summary for a run that stopped before generation.
 *
 * The gate only reads `errors` / `warnings` in this state; the remaining fields
 * stay present so `--verbose` never dereferences `undefined`.
 *
 * @param {unknown} snapshot
 * @param {number} errors
 * @returns {Record<string, unknown>}
 */
function earlySummary(snapshot, errors) {
  const engine = isPlainObject(snapshot) && isPlainObject(snapshot.engine) ? snapshot.engine : {};

  return {
    engine: {
      version: typeof engine.version === "string" ? engine.version : null,
      commit: typeof engine.commit === "string" ? engine.commit : null,
    },
    capabilities: 0,
    detail: 0,
    pending: 0,
    fieldLevel: 0,
    generated: null,
    errors,
    warnings: 0,
  };
}

/**
 * Map `validateSnapshot` violations to `contract-stale` gate violations.
 *
 * The committed snapshot is the input the map is generated from. A structural,
 * key-order or count disagreement means the artifact was generated from a
 * different snapshot than the one on disk, which is exactly what the stale
 * rule exists to catch; the schema sub-rule and JSON path stay in the message
 * so the operator can repair the record without re-reading the validator.
 *
 * @param {{violations: {path: string, rule: string, message: string}[]}} report
 * @returns {object[]}
 */
function snapshotStructureViolations(report) {
  return report.violations.map((entry) => ({
    file: SNAPSHOT_FILE,
    rule: MAP_RULES.stale,
    code: "invalid-snapshot",
    severity: "error",
    message: `invalid-snapshot: ${entry.rule} at ${entry.path}: ${entry.message}`,
  }));
}

/**
 * Read both truth sources and the committed artifact, then produce the verdict.
 *
 * Broken input (missing / unreadable / unparseable file, unsupported
 * `schemaVersion`) throws: that is exit code 2 territory, never a violation.
 * Data disagreements are returned as violations (exit code 1):
 *
 *   - a snapshot that violates the v1 schema (structure, key order, derived
 *     counts) is `contract-stale` / `invalid-snapshot`;
 *   - a capability table that is not even shaped like one is `contract-map` /
 *     `invalid-capabilities`;
 *   - the three `execute_command` parity invariants are re-evaluated from
 *     `snapshot.special.remoteCommands` and reported as `contract-cover`
 *     (P5-8), with an empty input as `contract-health` / `empty-parity`;
 *   - a missing or hand-edited artifact is `contract-stale`.
 *
 * `violations` includes warnings; gate callers must filter on
 * `severity === "error"` (or read `ok`) before handing the list to `finish()`.
 *
 * @param {{
 *   snapshotPath?: string,
 *   capabilitiesPath?: string,
 *   generatedPath?: string,
 *   generatedDetailsPath?: string,
 *   generatedDetailsRestPath?: string,
 * }} [options]
 * @returns {{ok: boolean, violations: object[], summary: Record<string, unknown>}}
 */
export function checkMap({
  snapshotPath = repoPath(SNAPSHOT_FILE),
  capabilitiesPath = repoPath(CAPABILITIES_FILE),
  generatedPath = repoPath(MAP_FILE),
  generatedDetailsPath = repoPath(MAP_DETAILS_FILE),
  generatedDetailsRestPath = repoPath(MAP_DETAILS_REST_FILE),
} = {}) {
  const snapshot = readJsonFile(snapshotPath, "snapshot");
  const capabilitiesText = readTextFile(capabilitiesPath, "capabilities");
  const capabilities = parseJsonText(capabilitiesText, capabilitiesPath, "capabilities");

  // An unsupported schema version is broken input: this module does not know
  // that shape, so guessing a verdict would be worse than stopping (P6-F6).
  requireSnapshotVersion(snapshot);
  requireCapabilitiesVersion(capabilities);

  // Structure, frozen key order and derived counts are data disagreements.
  const structural = validateSnapshot(snapshot);

  if (!structural.ok) {
    const violations = sortViolations(snapshotStructureViolations(structural));

    return { ok: false, violations, summary: earlySummary(snapshot, violations.length) };
  }

  let entries;

  try {
    entries = requireCapabilities(capabilities);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const violations = sortViolations([
      {
        file: CAPABILITIES_FILE,
        rule: MAP_RULES.map,
        code: "invalid-capabilities",
        severity: "error",
        message: `invalid-capabilities: ${reason}`,
      },
    ]);

    return { ok: false, violations, summary: earlySummary(snapshot, violations.length) };
  }

  const requiredSnapshot = requireSnapshot(snapshot);

  let generatedText = null;

  try {
    generatedText = readFileSync(generatedPath, "utf8");
  } catch {
    generatedText = null;
  }

  let generatedDetailsText = null;

  try {
    generatedDetailsText = readFileSync(generatedDetailsPath, "utf8");
  } catch {
    generatedDetailsText = null;
  }

  let generatedDetailsRestText = null;

  try {
    generatedDetailsRestText = readFileSync(generatedDetailsRestPath, "utf8");
  } catch {
    generatedDetailsRestText = null;
  }

  const generatedNames = generatedText === null ? null : parseGeneratedNames(generatedText);
  const generated = generateMap({ snapshot, capabilities, generatedNames, capabilitiesText });
  const violations = generated.violations.slice();

  if (generatedText === null) {
    violations.push({
      file: displayPath(generatedPath),
      rule: "contract-stale",
      code: "missing-artifact",
      severity: "error",
      message: "missing-artifact: generated file does not exist; run contract:generate",
    });
  } else if (generated.code === 0 && generatedText !== generated.text) {
    violations.push({
      file: displayPath(generatedPath),
      rule: "contract-stale",
      code: "stale-artifact",
      severity: "error",
      message:
        `stale-artifact: generated file differs from a fresh generation at line ` +
        `${firstDifferentLine(generatedText, generated.text)}; run contract:generate`,
    });
  } else if (generated.code === 0) {
    // The main file matches a fresh generation byte for byte, so it carries the
    // re-export of the details half: that half is required and must match too.
    // When the main file is already stale or missing, one verdict for the pair
    // is enough - a second consequence of the same drift would only bury the
    // first one.
    if (generatedDetailsText === null) {
      violations.push({
        file: displayPath(generatedDetailsPath),
        rule: "contract-stale",
        code: "missing-artifact",
        severity: "error",
        message: "missing-artifact: generated details file does not exist; run contract:generate",
      });
    } else if (generatedDetailsText !== generated.detailsText) {
      violations.push({
        file: displayPath(generatedDetailsPath),
        rule: "contract-stale",
        code: "stale-artifact",
        severity: "error",
        message:
          `stale-artifact: generated details file differs from a fresh generation at line ` +
          `${firstDifferentLine(generatedDetailsText, generated.detailsText)}; ` +
          "run contract:generate",
      });
    } else if (generatedDetailsRestText === null) {
      violations.push({
        file: displayPath(generatedDetailsRestPath),
        rule: "contract-stale",
        code: "missing-artifact",
        severity: "error",
        message:
          "missing-artifact: generated details rest file does not exist; run contract:generate",
      });
    } else if (generatedDetailsRestText !== generated.detailsRestText) {
      violations.push({
        file: displayPath(generatedDetailsRestPath),
        rule: "contract-stale",
        code: "stale-artifact",
        severity: "error",
        message:
          `stale-artifact: generated details rest file differs from a fresh generation at ` +
          `line ${firstDifferentLine(generatedDetailsRestText, generated.detailsRestText)}; ` +
          "run contract:generate",
      });
    }
  }

  // The parity surface lives in the snapshot, so it is re-computed here rather
  // than trusted from the extractor's own `consistency` copy (P5-8). This is a
  // gate-only check: `cli update` must not reject an otherwise usable
  // extraction, because the extractor self-tests drive a mini engine.
  violations.push(
    ...checkParityViolations(checkParityConsistency(requiredSnapshot.special.remoteCommands)),
  );

  const sorted = sortViolations(violations);
  const errors = sorted.filter((entry) => entry.severity === "error");
  const warnings = sorted.filter((entry) => entry.severity === "warning");

  return {
    ok: errors.length === 0,
    violations: sorted,
    summary: {
      engine: {
        version: requiredSnapshot.engine.version,
        commit: requiredSnapshot.engine.commit,
      },
      capabilities: entries.length,
      detail: entries.filter((entry) => entry.detail === true).length,
      pending: entries.filter((entry) => entry.pending === true).length,
      fieldLevel: requiredSnapshot.commands.filter((command) => command.fieldLevel === true).length,
      generated: generatedNames === null ? null : generatedNames.length,
      errors: errors.length,
      warnings: warnings.length,
    },
  };
}
