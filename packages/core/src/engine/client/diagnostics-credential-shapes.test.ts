/**
 * Tests for the credential half of the fence, the pass a second consumer calls.
 *
 * Scope: `redactCredentialShapes` - which shapes it removes, the marker it
 * writes, and the two properties that make it usable outside the record writer:
 * it leaves every path alone, and it survives an 11 MB single line. The last
 * one is a regression: the table this replaced used a counted quantifier
 * (`{32,}`), which makes V8's regexp engine throw `RangeError: Maximum call
 * stack size exceeded` on a run that long, and a crash record's stack can be
 * exactly that.
 *
 * Shapes are the real ones (a three-segment JWT, a provider key, the engine's
 * 64-hex token, an opaque run), not `"secret"`: a test that feeds a word to a
 * regex proves nothing about the regex.
 */

import { describe, expect, it } from "vitest";

import { redactCredentialShapes, redactDiagnosticText, TOKEN_PLACEHOLDER } from "./diagnostics";

/** A three-segment JWT; every segment is long enough for the JWT rule. */
const JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

/** The engine's own token shape: 32 random bytes as 64 hex characters. */
const HEX_TOKEN = "9f2c4b8e1a7d3056c9be42f81d6a7053e0c9d8174b2a6f35e8d1c07b49a2e6f3";

/** A provider-style key. */
const PROVIDER_KEY = "sk-live-8c2f14ab77de4e0b9a3f6d5c2e1b7a90";

describe("redactCredentialShapes: the shared credential pass", () => {
  it("removes the documented shapes with the diagnostic marker", () => {
    const out = redactCredentialShapes(
      `Authorization: Bearer ${JWT} key ${PROVIDER_KEY} token ${HEX_TOKEN} sent`,
    );

    expect(out).not.toContain(JWT);
    expect(out).not.toContain(PROVIDER_KEY);
    expect(out).not.toContain(HEX_TOKEN);
    expect(out).toContain(`Bearer ${TOKEN_PLACEHOLDER}`);
  });

  it("writes the caller's marker, because a bundle documents [redacted]", () => {
    // The Desktop diagnostic bundle keeps its own documented marker; the shapes
    // are shared, the marker is the caller's.
    expect(
      redactCredentialShapes(`provider key ${PROVIDER_KEY} is invalid`, {
        placeholder: "[redacted]",
      }),
    ).toBe("provider key [redacted] is invalid");
  });

  it("leaves every path alone, because the caller keeps paths home-relative", () => {
    const text = [
      "cannot open ~/proj/a.ts",
      "or /home/ada/proj/b.ts",
      `or ${String.raw`C:\Users\ada\proj\c.ts`}`,
      `while ${PROVIDER_KEY} is rejected`,
    ].join(" ");

    const out = redactCredentialShapes(text);

    expect(out).toContain("~/proj/a.ts");
    expect(out).toContain("/home/ada/proj/b.ts");
    expect(out).toContain(String.raw`C:\Users\ada\proj\c.ts`);
    expect(out).not.toContain(PROVIDER_KEY);
  });

  it("does not let the opaque safety net eat a relative path with a digit", () => {
    const text = "rooted at ~/projects/haruyuki-desktop-2026/packages/core";

    // The alphabet used when paths are kept has no `/`: every segment is far
    // shorter than the opaque floor, so the path survives whole.
    expect(redactCredentialShapes(text)).toBe(text);
  });

  it("masks an 11 MB opaque run without overflowing the regexp stack", () => {
    // A crash record's stack can be one such line. The table this replaced used a
    // counted quantifier (`{32,}`), which throws RangeError at this size.
    const huge = "z9".repeat(5_500_000);

    expect(() => redactCredentialShapes(huge)).not.toThrow();
    expect(redactCredentialShapes(huge)).toBe(TOKEN_PLACEHOLDER);
  });

  it("does not overflow in the diagnostic pass either, which now shares the rule", () => {
    const huge = "z9".repeat(5_500_000);

    expect(() => redactDiagnosticText(huge)).not.toThrow();
    expect(redactDiagnosticText(huge)).toBe(TOKEN_PLACEHOLDER);
  });

  it("still removes a credential from a large single line", () => {
    const pad = "q".repeat(1_000_000);

    const out = redactCredentialShapes(`${pad} ${HEX_TOKEN} ${pad}`);

    expect(out).not.toContain(HEX_TOKEN);
    expect(out).toContain(TOKEN_PLACEHOLDER);
  });

  it("leaves ordinary text alone", () => {
    for (const text of [
      "tokenizer=byte-pair",
      "the token bucket is full",
      "GET /api/v1/health 200 3ms",
    ]) {
      expect(redactCredentialShapes(text)).toBe(text);
    }
  });
});
