/**
 * The engine-home section speaks the shell's locale.
 *
 * The section is the desktop's own node inside the shared settings page, and its
 * wording lived in an English constant until the catalogue owned it: a Chinese
 * shell drew the whole section, error lines included, in English. These cases
 * pin both directions -- a zh-CN shell gets Chinese, an en shell keeps the exact
 * English it had -- so a future edit to either catalogue is visible here.
 *
 * No renderer bridge exists under the test DOM, so the section takes its own
 * degraded path: the read fails with the host's reason, which is exactly the
 * surface whose language was wrong.
 */

// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { LocaleProvider } from "@haruyuki/ui";
import { describe, expect, it, vi } from "vitest";

// The section reads its bridge from the renderer's boot module, which refuses to
// load without the shell's real document. Stubbing the one export it reads keeps
// the section itself under test and puts it on its own degraded path.
vi.mock("../boot.js", () => ({ shellBridge: undefined }));

import { EngineHomeSection } from "../settings-home-section.js";

describe("the engine-home section's wording", () => {
  it("draws the Chinese catalogue in a zh-CN shell", async () => {
    render(
      <LocaleProvider locale="zh-CN">
        <EngineHomeSection />
      </LocaleProvider>,
    );

    expect(await screen.findByRole("heading", { name: "引擎 Home" })).toBeDefined();
    // The sentence the acceptance found in English, plus the host's own reason
    // framed in the shell's language.
    expect(await screen.findByText("引擎 Home 读取失败。")).toBeDefined();
    expect(screen.getByText("宿主报告：the shell bridge is unavailable")).toBeDefined();
  });

  it("keeps the English wording an en shell already had", async () => {
    render(
      <LocaleProvider locale="en">
        <EngineHomeSection />
      </LocaleProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Engine home" })).toBeDefined();
    expect(await screen.findByText("The engine home could not be read.")).toBeDefined();
    expect(screen.getByText("The host reported: the shell bridge is unavailable")).toBeDefined();
  });
});
