/**
 * The route classification the desktop command gate reads.
 *
 * Every entry must be a real capability, and the Composer/list paths must stay
 * out of it. The gate's own test proves the refusal; this one proves the table
 * it reads is a subset of the vocabulary rather than a drifting spelling.
 */

import { describe, expect, it } from "vitest";

import type { CapabilityName } from "./capability-names.js";
import { CAPABILITY_NAMES, SETTINGS_ROUTE_CAPABILITIES } from "./capability-names.js";

describe("settings route capabilities", () => {
  it("names only capabilities in the generated vocabulary", () => {
    const known = new Set(CAPABILITY_NAMES);

    for (const capability of SETTINGS_ROUTE_CAPABILITIES) {
      expect(known.has(capability)).toBe(true);
    }
  });

  it("keeps the Composer and list paths generic", () => {
    for (const capability of [
      "message.send",
      "message.abort",
      "message.list",
      "conversation.list",
      "agent.list",
    ]) {
      expect(SETTINGS_ROUTE_CAPABILITIES.has(capability as CapabilityName)).toBe(false);
    }

    // The unscoped row read is the hidden transcript's identity proof, not a
    // normal history path: history uses `message.list` and `conversation.list`.
    expect(SETTINGS_ROUTE_CAPABILITIES.has("conversation.get")).toBe(true);
    expect(SETTINGS_ROUTE_CAPABILITIES.has("model.update")).toBe(true);
  });

  it("classifies agent mutators as settings-only but leaves listing generic", () => {
    for (const capability of [
      "agent.create",
      "agent.createPreset",
      "agent.delete",
      "agent.secretApply",
      "agent.update",
    ]) {
      expect(SETTINGS_ROUTE_CAPABILITIES.has(capability as CapabilityName)).toBe(true);
    }

    expect(SETTINGS_ROUTE_CAPABILITIES.has("agent.list")).toBe(false);
  });
});
