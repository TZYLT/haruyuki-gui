// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { ConversationCommandTransport } from "../conversation-transport.js";
import type { SessionCwdWriteRequest, SettingsMainActions } from "../settings/index.js";
import { SettingsPageProvider } from "../settings/provider.js";
import {
  stripConversationSecretValue,
  useConversationSettingsCommands,
} from "./conversation-settings-commands.js";

describe("conversation settings commands", () => {
  it("uses the settings write and reports the effective cwd only for its own pane", async () => {
    const scope = { agentId: "agent-a", conversationId: "default" };
    const writeCwd = vi.fn(async (request: SessionCwdWriteRequest) => ({
      ok: true as const,
      value: {
        scope: request.scope,
        generation: request.generation,
        cwd: "C:/working dir",
        cwdRevision: 7,
        rules: { state: "none" as const },
        permissionMode: null,
        toolsets: { state: "absent" as const },
        toolsetPreference: null,
      },
    }));
    const unsupported = async () => {
      throw new Error("Unexpected settings action");
    };
    const main: SettingsMainActions = {
      writeCwd,
      readProviders: unsupported,
      connectProvider: unsupported,
      disconnectProvider: unsupported,
      readModels: unsupported,
      readAgents: unsupported,
      createAgent: unsupported,
      readAllowAllNotice: unsupported,
      dismissAllowAllNotice: unsupported,
      readSession: unsupported,
      writeToolset: unsupported,
      openComposer: () => undefined,
    };
    const commands: ConversationCommandTransport = {
      scopeKey: "current-engine",
      supports: () => false,
      run: vi.fn(async () => ({ kind: "unknown" as const })),
    };

    function wrapper({ children }: { readonly children: ReactNode }) {
      return (
        <SettingsPageProvider value={{ actions: { main }, scope, generation: 11 }}>
          {children}
        </SettingsPageProvider>
      );
    }

    const { result, rerender } = renderHook(
      ({ agentId }) => useConversationSettingsCommands(commands, agentId, "default"),
      { wrapper, initialProps: { agentId: "agent-b" } },
    );

    expect(result.current.transport?.supports("cd")).toBe(false);
    rerender({ agentId: "agent-a" });
    expect(await result.current.transport?.run("cd", "./working dir")).toEqual({
      kind: "completed",
      output: "C:/working dir",
    });
    expect(writeCwd).toHaveBeenCalledExactlyOnceWith({
      scope,
      generation: 11,
      cwd: "./working dir",
    });
    expect(commands.run).not.toHaveBeenCalled();
  });

  it("answers from the host's route when no settings page provider is above the page", async () => {
    const routeScope = { agentId: "agent-a", conversationId: "default" };
    const writeCwd = vi.fn(async (request: SessionCwdWriteRequest) => ({
      ok: true as const,
      value: {
        scope: request.scope,
        generation: request.generation,
        cwd: "C:/route dir",
        cwdRevision: 3,
        rules: { state: "none" as const },
        permissionMode: null,
        toolsets: { state: "absent" as const },
        toolsetPreference: null,
      },
    }));
    const commands: ConversationCommandTransport = {
      scopeKey: "current-engine",
      supports: () => false,
      run: vi.fn(async () => ({ kind: "unknown" as const })),
      settings: {
        scope: routeScope,
        generation: 4,
        sections: { secrets: true, experiments: true, compaction: true },
        writeCwd,
      },
    };

    const { result } = renderHook(() =>
      useConversationSettingsCommands(commands, "agent-a", "default"),
    );

    expect(result.current.sectionFor("config connect")).toBe("providers");
    expect(result.current.sectionFor("config secret")).toBe("secrets");
    expect(result.current.sectionFor("config experiments")).toBe("experiments");
    expect(result.current.sectionFor("compact config")).toBe("compaction");
    expect(result.current.transport?.supports("cd")).toBe(true);
    await expect(result.current.transport?.run("cd", "./route dir")).resolves.toEqual({
      kind: "completed",
      output: "C:/route dir",
    });
    expect(writeCwd).toHaveBeenCalledExactlyOnceWith({
      scope: routeScope,
      generation: 4,
      cwd: "./route dir",
    });
    expect(commands.run).not.toHaveBeenCalled();
  });

  it("closes the scoped entries a route names another conversation for", () => {
    const commands: ConversationCommandTransport = {
      scopeKey: "current-engine",
      supports: () => false,
      run: vi.fn(async () => ({ kind: "unknown" as const })),
      settings: {
        scope: { agentId: "agent-a", conversationId: "other" },
        generation: 4,
        sections: { secrets: true, experiments: true, compaction: true },
      },
    };

    const { result } = renderHook(() =>
      useConversationSettingsCommands(commands, "agent-a", "default"),
    );

    expect(result.current.sectionFor("config secret")).toBeUndefined();
    expect(result.current.sectionFor("compact config")).toBeUndefined();
    // The experiment switchboard is device-wide, so it is not this pane's pair.
    expect(result.current.sectionFor("config experiments")).toBe("experiments");
    expect(result.current.transport?.supports("cd")).toBe(false);
  });

  it.each([
    ["/config secret set API_KEY accidental-value", "/config secret set API_KEY"],
    ["/secret set API_KEY=accidental-value", "/secret set API_KEY"],
    ["/secret set API_KEY", "/secret set API_KEY"],
    ["/config secret unset API_KEY", "/config secret unset API_KEY"],
    ["/cd C:/working dir", "/cd C:/working dir"],
  ])("keeps secret values out of the draft for %s", (draft, expected) => {
    expect(stripConversationSecretValue(draft)).toBe(expected);
  });
});
