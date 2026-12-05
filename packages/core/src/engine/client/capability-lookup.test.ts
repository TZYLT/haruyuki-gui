/**
 * Lookup-helper tests for the client capability table.
 *
 * The spellings are the two vocabularies business code touches: a capability
 * name is what a module writes, and the wire id is what it must never write. The
 * table itself is covered in `capability-names.test.ts`; this file only proves
 * the recognition helpers behave on both vocabularies, so the two concerns stay
 * in files that fit the source-size rule.
 */

import { describe, expect, it } from "vitest";

import { CAPABILITY_NAMES, findCapability, isCapabilityName, wireIdOf } from "./capability-names";

describe("name lookup helpers", () => {
  it("recognises every capability name and rejects anything else", () => {
    for (const name of CAPABILITY_NAMES) {
      expect(isCapabilityName(name)).toBe(true);
      expect(findCapability(name)?.wire).toBe(wireIdOf(name));
    }
    expect(isCapabilityName("agent.createPresetX")).toBe(false);
    expect(isCapabilityName("")).toBe(false);
    expect(findCapability("agent.createPresetX")).toBeUndefined();
  });

  it("rejects a wire id offered where a capability name is expected", () => {
    // The two vocabularies must not be interchangeable: accepting a wire id here
    // is how a wire literal would find its way back into business code.
    for (const name of CAPABILITY_NAMES) {
      const wire = wireIdOf(name);
      if (wire === name) {
        continue; // a wire that happens to spell the name is not a leak
      }
      expect(isCapabilityName(wire), `${wire} must not be a capability name`).toBe(false);
    }
  });
});
