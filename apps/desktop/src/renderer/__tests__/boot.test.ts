// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function resetDocumentRoot(): void {
  document.body.innerHTML = '<div id="root"></div>';

  for (const attr of [
    "data-theme",
    "data-contrast",
    "data-font-scale",
    "data-theme-preset",
    "data-titlebar-overlay",
  ]) {
    document.documentElement.removeAttribute(attr);
  }
}

describe("renderer boot parameters", () => {
  beforeEach(() => {
    vi.resetModules();
    resetDocumentRoot();
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    resetDocumentRoot();
  });

  it("applies valid themePreset and titlebarOverlay from boot URL", async () => {
    window.history.replaceState(
      null,
      "",
      "/?theme=dark&contrast=high&fontScale=s&themePreset=warm&titlebarOverlay=1",
    );

    const { boot } = await import("../boot.js");

    expect(boot.theme).toEqual({ mode: "dark", contrast: "high" });
    expect(boot.themePreset).toBe("warm");
    expect(boot.fontScale).toBe("s");
    expect(boot.titlebarOverlay).toBe(true);
    expect(document.documentElement.getAttribute("data-theme-preset")).toBe("warm");
    expect(document.documentElement.getAttribute("data-titlebar-overlay")).toBe("true");
  });

  it("defaults invalid or absent themePreset to neutral and omits overlay attribute", async () => {
    window.history.replaceState(null, "", "/?themePreset=invalid");

    const { boot } = await import("../boot.js");

    expect(boot.themePreset).toBe("neutral");
    expect(boot.titlebarOverlay).toBe(false);
    expect(document.documentElement.getAttribute("data-theme-preset")).toBe("neutral");
    expect(document.documentElement.getAttribute("data-titlebar-overlay")).toBeNull();
  });
});
