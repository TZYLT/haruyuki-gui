/**
 * The viewer's reading of an answer.
 *
 * These tests are about the decisions the page makes from the two facts a read
 * returns -- the path and the encoding -- and about the sentences a failure is
 * headed by. The component test then draws what these functions decide.
 */

import { describe, expect, it } from "vitest";

import { createViewerTranslator } from "./copy.js";
import type { ViewerFailure, ViewerFileContent } from "./types.js";
import {
  viewerContentKindOf,
  viewerDataUrlOf,
  viewerExtensionOf,
  viewerFailureBodyOf,
  viewerFailureTitleOf,
  viewerFileNameOf,
  viewerLanguageOf,
  viewerStateOf,
} from "./viewer-state.js";

/**
 * One opened file.
 *
 * @param overrides fields to replace
 * @returns the file
 */
function fileFixture(overrides: Partial<ViewerFileContent> = {}): ViewerFileContent {
  return {
    path: "/repo/notes/today.md",
    content: "# Today\n",
    encoding: "utf8",
    mediaType: null,
    truncated: false,
    ...overrides,
  };
}

/** A translator that draws the English defaults. */
const T = createViewerTranslator();

describe("viewer state", () => {
  it("reads a name and an extension from either separator", () => {
    expect(viewerFileNameOf("D:\\repo\\notes\\today.md")).toBe("today.md");
    expect(viewerFileNameOf("/repo/notes/today.md")).toBe("today.md");
    expect(viewerExtensionOf("D:\\repo\\notes\\today.MD")).toBe("md");
    expect(viewerExtensionOf("/repo/Makefile")).toBe("");
    expect(viewerFileNameOf("notes/")).toBe("notes/");
  });

  it("names the grammar an extension maps to, and no grammar for the rest", () => {
    expect(viewerLanguageOf("src/app.ts")).toBe("typescript");
    expect(viewerLanguageOf("src/app.tsx")).toBe("typescript");
    expect(viewerLanguageOf("scripts/build.sh")).toBe("bash");
    expect(viewerLanguageOf("conf/app.yml")).toBe("yaml");
    expect(viewerLanguageOf("Makefile")).toBeNull();
    expect(viewerLanguageOf("src/app.unknown")).toBeNull();
  });

  it("draws Markdown as prose and a known code extension as code", () => {
    expect(viewerContentKindOf(fileFixture())).toBe("markdown");
    expect(viewerContentKindOf(fileFixture({ path: "src/app.ts" }))).toBe("code");
    expect(viewerContentKindOf(fileFixture({ path: "notes/readme.txt" }))).toBe("text");
  });

  it("draws a base64 answer as an image only when the path or host says image", () => {
    const png = fileFixture({ path: "assets/logo.png", encoding: "base64", content: "AAAA" });

    expect(viewerContentKindOf(png)).toBe("image");
    expect(viewerContentKindOf(fileFixture({ path: "assets/doc.pdf", encoding: "base64" }))).toBe(
      "binary",
    );
    expect(
      viewerContentKindOf(
        fileFixture({ path: "assets/unknown.bin", encoding: "base64", mediaType: "image/png" }),
      ),
    ).toBe("image");
  });

  it("draws an SVG the host read as text as source, not as an image", () => {
    expect(viewerContentKindOf(fileFixture({ path: "assets/logo.svg" }))).toBe("code");
  });

  it("builds an image's data URL from the host's media type, or the extension", () => {
    const png = fileFixture({ path: "assets/logo.png", encoding: "base64", content: "AAAA" });

    expect(viewerDataUrlOf(png)).toBe("data:image/png;base64,AAAA");
    expect(viewerDataUrlOf({ ...png, mediaType: "image/x-png" })).toBe(
      "data:image/x-png;base64,AAAA",
    );
    expect(
      viewerDataUrlOf(fileFixture({ path: "assets/logo.jpg", encoding: "base64", content: "AA" })),
    ).toBe("data:image/jpeg;base64,AA");
    expect(viewerDataUrlOf(fileFixture({ path: "assets/logo.svg", encoding: "base64" }))).toBe(
      "data:image/svg+xml;base64,# Today\n",
    );
    expect(viewerDataUrlOf(fileFixture())).toBeNull();
  });

  it("turns a successful answer into a ready state and a refusal into a failed one", () => {
    const file = fileFixture();

    expect(viewerStateOf("/repo/notes/today.md", { ok: true, file })).toEqual({
      kind: "ready",
      file,
    });
    expect(
      viewerStateOf("/repo/notes/today.md", {
        ok: false,
        failure: { kind: "missing", message: "no such file" },
      }),
    ).toEqual({
      kind: "failed",
      path: "/repo/notes/today.md",
      failure: { kind: "missing", message: "no such file" },
    });
  });

  it("keeps the engine's sentence as the detail, and falls back per kind", () => {
    const withText: ViewerFailure = { kind: "permission", message: "policy refused this path" };

    expect(viewerFailureTitleOf(withText, T)).toBe("The engine refused access to this file");
    expect(viewerFailureBodyOf(withText, T)).toBe("policy refused this path");

    expect(viewerFailureTitleOf({ kind: "missing", message: "" }, T)).toBe(
      "This file does not exist",
    );
    expect(viewerFailureBodyOf({ kind: "missing", message: "" }, T)).toBe(
      "The path names no file in this project.",
    );
    expect(viewerFailureTitleOf({ kind: "too-large", message: " " }, T)).toBe(
      "This file is too large to open",
    );
    expect(viewerFailureBodyOf({ kind: "too-large", message: " " }, T)).toBe(
      "The file is larger than the limit this view opens.",
    );
    expect(viewerFailureBodyOf({ kind: "transport", message: "" }, T)).toBe(
      "The engine did not name a reason.",
    );
  });
});
