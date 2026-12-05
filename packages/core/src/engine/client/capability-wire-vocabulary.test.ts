/**
 * Wire-vocabulary containment for `client/`.
 *
 * Same rule as `capability-names.test.ts`, split into its own file so both stay
 * under the source-size limit: `packages/core/src/engine/client/` must not
 * contain a wire id literal. Business code writes capability names; the wire ids
 * stop at this module's own table.
 *
 * The scan is a substring/token scan, not an AST one, so the two ids that are
 * also plain English words are skipped and cross-checked against the contract:
 * an excluded id must still be a capability-name segment, so a future rename
 * cannot quietly widen the hole.
 *
 * Two files are exempt, both because a guard has to show it can fail: this file
 * plants a wire id to prove the scanner fires, and `types.test.ts` plants ids to
 * prove the capability-typed field rejects them. Every other file - production
 * and test alike - is scanned.
 *
 * To see it fail: add a bare wire id to any file under `client/` and run this
 * suite; the offender list names the file and the id.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CAPABILITY_NAMES, wireIdOf } from "./capability-names";

/**
 * Ids that are also ordinary English words.
 *
 * A pattern cannot tell a leak from prose, and flagging them would force the
 * source to stop using the right word, which is the opposite of what the rule
 * wants. `capability-names.test.ts` cross-checks that each is a capability-name
 * segment.
 */
const PROSE_COLLIDING_WIRES: readonly string[] = ["input", "sync"];

const SNAPSHOT = JSON.parse(
  readFileSync(new URL("../../../../protocol/src/contract/snapshot.json", import.meta.url), "utf8"),
) as {
  readonly commands: readonly { readonly wire: string }[];
  readonly messages: readonly { readonly wire: string }[];
};

const CLIENT_DIR = fileURLToPath(new URL(".", import.meta.url));

/**
 * Every wire id the contract knows: the capability table's own mapping plus the
 * snapshot's command and message records, so a wire with no capability row is
 * still scanned.
 */
const WIRE_IDS: ReadonlySet<string> = new Set([
  ...CAPABILITY_NAMES.map((name) => wireIdOf(name)),
  ...SNAPSHOT.commands.map((command) => command.wire),
  ...SNAPSHOT.messages.map((message) => message.wire),
]);

/**
 * Find wire ids that appear in a source text as whole, dot-delimited tokens.
 *
 * Three boundary rules, each for a reason:
 *
 * - No adjacent `[A-Za-z0-9_]`, so `async` does not contain `sync` and a longer
 *   identifier does not contain a shorter wire id.
 * - No adjacent `.`, so the dot-separated *capability* names are not mistaken for
 *   wire ids: `terminal.input` and `conversation.sync` are the sanctioned
 *   spelling of a capability, while a bare `input` would be a leak.
 * - Prose-colliding ids are skipped entirely; they cannot be distinguished from
 *   English text by pattern alone.
 *
 * @param source text to scan
 * @returns the wire ids found, in contract order
 */
function findWireLeaks(source: string): string[] {
  const leaked: string[] = [];

  for (const wire of WIRE_IDS) {
    if (PROSE_COLLIDING_WIRES.includes(wire)) {
      continue;
    }
    const pattern = new RegExp(`(?<![A-Za-z0-9_.])${wire}(?![A-Za-z0-9_.])`);

    if (pattern.test(source)) {
      leaked.push(wire);
    }
  }

  return leaked;
}

/** Where the client sources live, resolved from this file. */
const SCAN_DIR = CLIENT_DIR;

/** Files exempt from the directory scan, each explained above. */
const ALLOWED = new Set(["capability-wire-vocabulary.test.ts", "types.test.ts"]);

describe("wire vocabulary containment, this module", () => {
  it("contains no wire id literal in capability-names.ts", () => {
    const source = readFileSync(new URL("./capability-names.ts", import.meta.url), "utf8");

    expect(findWireLeaks(source)).toEqual([]);
  });

  it("flags a planted wire id, so the scan above is not vacuous", () => {
    // A guard that cannot fail proves nothing. The planted sample is a wire id
    // that is not also a plain English word, so a red here means the scanner
    // works rather than that the prose tripped it.
    const planted = `const leak = "${"update_toolset"}";`;

    expect(findWireLeaks(planted)).toEqual(["update_toolset"]);
  });

  it("does not flag a dotted capability name that happens to contain a wire word", () => {
    // `terminal.input` / `conversation.sync` are the sanctioned capability
    // spelling even though `input` and `sync` are also wire ids; the dot-aware
    // boundary is what keeps the guard from punishing correct code.
    expect(findWireLeaks("capability: terminal.input")).toEqual([]);
    expect(findWireLeaks("capability: conversation.sync")).toEqual([]);
    expect(findWireLeaks("the async wrapper")).toEqual([]);
  });

  it("only exempts prose colliding ids that are capability-name segments", () => {
    // The exemption stays honest: each skipped id must still be part of a
    // capability name, so a rename cannot leave a stale hole in the scan.
    const segments = new Set(CAPABILITY_NAMES.flatMap((name) => name.split(".")));

    for (const wire of PROSE_COLLIDING_WIRES) {
      expect(segments.has(wire), `${wire} is exempt but is not a capability-name segment`).toBe(
        true,
      );
    }
  });
});

describe("wire vocabulary containment, whole directory", () => {
  // Wire vocabulary is a property of the *module*, not of one file: the scan runs
  // on `client/`, and a per-file guard leaves every sibling unguarded. One test
  // file once wrote four wire literals into itself before noticing, because at
  // that point nothing scanned its file - the guard it had only covered this one.
  //
  // Two exemptions, both narrow and both for the same reason: a guard has to be
  // able to show it can fail. A test that plants a wire id to prove the scan
  // works *must* contain that literal, so it is exempt from the scan it proves.
  // Every other file - production and test alike - is scanned.

  it("finds no wire id literal in any other source file under client/", () => {
    const offenders: string[] = [];

    for (const file of readdirSync(SCAN_DIR, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".ts") || ALLOWED.has(file.name)) {
        continue;
      }
      const source = readFileSync(join(SCAN_DIR, file.name), "utf8");
      const leaked = findWireLeaks(source);

      if (leaked.length > 0) {
        offenders.push(`${file.name}: ${leaked.join(", ")}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("scans a file set that is not empty, so the check above cannot pass vacuously", () => {
    // If the directory walk silently matched nothing (wrong extension, renamed
    // folder), the test above would pass while checking zero files.
    const scanned = readdirSync(SCAN_DIR, { withFileTypes: true }).filter(
      (file) => file.isFile() && file.name.endsWith(".ts") && !ALLOWED.has(file.name),
    );

    expect(scanned.length).toBeGreaterThan(5);
  });

  it("keeps the exemption list from growing silently", () => {
    // Each name here is a deliberate, explained hole. A third entry means someone
    // widened the scan's blind spot rather than fixing a leak, so it has to be
    // argued for in review instead of added in passing.
    expect([...ALLOWED]).toHaveLength(2);
  });
});
