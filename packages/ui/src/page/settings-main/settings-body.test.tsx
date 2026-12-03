/**
 * Tests for the settings body's session half: the permission rows that are drawn,
 * the two writable fields, the once-per-agent notice, and the rule that an answer
 * for another pair never paints.
 *
 * The provider, agent and resync halves live in `stored-sections.test.tsx`, because
 * one file per responsibility keeps both readable and under the size limit.
 */

// @vitest-environment jsdom

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";

import type {
  AgentCreateReply,
  AgentRow,
  AllowAllNoticeState,
  ModelEntry,
  ProviderRow,
  SessionReadRequest,
  SessionReading,
  SessionScope,
  SettingsFailurePhase,
  SettingsMainActions,
  SettingsMainCopy,
  Settled,
} from "./contract.js";
import { SettingsBody } from "./settings-body.js";
import {
  actions,
  copy,
  editorCopyOf,
  failed,
  ok,
  provider,
  reading,
  renderBody,
  scope,
} from "./test-fixtures.js";

describe("the read-only half", () => {
  it("draws the permission mode and says this view does not change it", async () => {
    renderBody(actions());

    expect(await screen.findByTestId("settings-main-permission-mode")).toBeDefined();
    expect(screen.getByTestId("settings-main-mode-readonly").textContent).toContain(
      "does not change the level",
    );
    expect(screen.queryByRole("textbox", { name: /permission mode/i })).toBeNull();
  });

  it("explains that a terminal session's own level is not this session's", async () => {
    renderBody(actions());

    expect((await screen.findByTestId("settings-main-mode-scope")).textContent).toContain(
      "terminal session",
    );
  });

  it("keeps the tier read only when the engine did not report a lock", async () => {
    // An engine older than the lock field says nothing about whether a change is
    // accepted, and silence is not permission: the row is drawn, and drawn once.
    renderBody(
      actions({
        readSession: vi.fn(async () =>
          ok(reading({ permissionModeLock: "unreported", permissionMode: "standard" })),
        ),
      }),
      { copyOverride: editorCopyOf() },
    );

    expect(await screen.findByTestId("settings-main-permission-mode")).toBeDefined();
    expect(screen.getByTestId("settings-main-mode-readonly").textContent).toContain(
      "does not change the level",
    );
    expect(screen.queryByRole("radiogroup", { name: /permission mode/i })).toBeNull();
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();
  });

  it("keeps the tier read only when the lock could not be read", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () => ok(reading({ permissionModeLock: "unreadable" }))),
      }),
      { copyOverride: editorCopyOf() },
    );

    expect(await screen.findByTestId("settings-main-mode-readonly")).toBeDefined();
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();
  });

  it("keeps the tier read only while the engine has pinned it", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () =>
          ok(reading({ permissionModeLock: "locked", permissionMode: "restricted" })),
        ),
      }),
      { copyOverride: editorCopyOf() },
    );

    expect((await screen.findByTestId("settings-main-permission-mode")).textContent).toBe(
      "restricted",
    );
    expect(screen.getByTestId("settings-main-mode-readonly")).toBeDefined();
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();
  });

  it("keeps the tier read only when the host supplied no editor wording", async () => {
    // The confirmation names what removing every prompt costs, and this module
    // will not invent that sentence: without the host's words there is no write.
    renderBody(
      actions({ readSession: vi.fn(async () => ok(reading({ permissionModeLock: "unlocked" }))) }),
    );

    expect(await screen.findByTestId("settings-main-mode-readonly")).toBeDefined();
    expect(screen.queryByTestId("settings-main-mode-editor")).toBeNull();
  });

  it("draws the permission rows with no control in them", async () => {
    renderBody(actions());

    const rows = [
      await screen.findByTestId("settings-main-permission-mode"),
      screen.getByTestId("settings-main-mode-readonly"),
      screen.getByTestId("settings-main-mode-scope"),
    ];

    for (const row of rows) {
      // No input, select, textarea or button inside the statements about the level:
      // they are text, and the only two writable fields in this section are the
      // directory and the published toolset list, which live in their own rows.
      expect(row.querySelectorAll("input, select, textarea, button")).toHaveLength(0);
    }

    expect(screen.queryByRole("combobox", { name: /permission level/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /permission level/i })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: /permission level/i })).toBeNull();
  });

  it("does not claim to know whether automation is running", () => {
    // The sample copy these tests ship stands in for the copy pack. Wording that
    // asserted a run state would be asserting something this body never reads, so
    // the sample must not model it either.
    const wording = Object.values(copy).filter(
      (value): value is string => typeof value === "string",
    );

    expect(wording.filter((line) => /automation|in flight|currently running/i.test(line))).toEqual(
      [],
    );
  });

  it("keeps an unreadable rule list apart from an empty one", async () => {
    renderBody(
      actions({ readSession: vi.fn(async () => ok(reading({ rules: { state: "none" } }))) }),
    );

    expect(await screen.findByTestId("settings-main-rules-none")).toBeDefined();
  });

  it("says the rules were unreadable when they were, instead of saying there are none", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () =>
          ok(reading({ rules: { state: "unreadable", reason: "invalid" } })),
        ),
      }),
    );

    expect(await screen.findByTestId("settings-main-rules-unreadable")).toBeDefined();
    expect(screen.queryByTestId("settings-main-rules-none")).toBeNull();
  });

  it("draws the confirmed rules verbatim", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () =>
          ok(
            reading({
              rules: {
                state: "listed",
                rules: [{ rule: "Bash(rm:*)", type: "deny", scope: "project" }],
              },
            }),
          ),
        ),
      }),
    );

    expect(await screen.findByText(/Bash\(rm:\*\)/)).toBeDefined();
    expect(screen.getByText("project/deny")).toBeDefined();
  });

  it("does not claim there is no toolset catalogue when the engine reported none", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () => ok(reading({ toolsets: { state: "absent" } }))),
      }),
    );

    expect(await screen.findByTestId("settings-main-toolset-absent")).toBeDefined();
  });
});

describe("the tier editor", () => {
  /** A reading the engine says may change, with the editor's wording supplied. */
  function editable(overrides: Partial<SessionReading> = {}) {
    return actions({
      readSession: vi.fn(async () => ok(reading({ permissionModeLock: "unlocked", ...overrides }))),
    });
  }

  it("offers the engine's own four tiers, each with its own spelling", async () => {
    renderBody(editable(), { copyOverride: editorCopyOf() });

    const group = await screen.findByRole("radiogroup", { name: /permission mode/i });

    expect(group.querySelectorAll("input[type=radio]")).toHaveLength(4);
    // The wire spelling stays visible beside the translated label: the label is
    // what a reader chooses by, and the id is what the engine is sent.
    expect(screen.getByText("acceptEdits")).toBeDefined();
    expect(screen.getByRole("radio", { name: "Allow file edits" })).toBeDefined();
  });

  it("writes a tier that needs no warning on the explicit apply", async () => {
    const user = userEvent.setup();
    const actionSet = editable();
    renderBody(actionSet, { copyOverride: editorCopyOf() });

    await user.click(await screen.findByRole("radio", { name: "Allow file edits" }));
    await user.click(screen.getByRole("button", { name: "Change the level" }));

    await waitFor(() => {
      expect(actionSet.writePermissionMode).toHaveBeenCalledWith({
        scope,
        generation: 1,
        mode: "acceptEdits",
      });
    });
  });

  it("asks a second time, on every pick, before allowing everything", async () => {
    const user = userEvent.setup();
    const actionSet = editable();
    renderBody(actionSet, { copyOverride: editorCopyOf() });

    await user.click(await screen.findByRole("radio", { name: "Allow everything" }));

    // Picking the tier does not send: the confirmation has replaced the offers.
    expect(screen.getByTestId("settings-main-mode-confirm")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Change the level" })).toBeNull();
    expect(actionSet.writePermissionMode).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByTestId("settings-main-mode-confirm")).toBeNull();

    // A second pick asks again: the notice a reader may have dismissed is not a
    // confirmation, so the warning is never skipped the second time round.
    await user.click(screen.getByRole("radio", { name: "Allow everything" }));
    expect(screen.getByTestId("settings-main-mode-confirm")).toBeDefined();
    expect(actionSet.writePermissionMode).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Allow every request" }));

    await waitFor(() => {
      expect(actionSet.writePermissionMode).toHaveBeenCalledWith({
        scope,
        generation: 1,
        mode: "unrestricted",
      });
    });
  });

  it("backs out of the confirmation on Escape without writing", async () => {
    const user = userEvent.setup();
    const actionSet = editable();
    renderBody(actionSet, { copyOverride: editorCopyOf() });

    await user.click(await screen.findByRole("radio", { name: "Allow everything" }));
    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("settings-main-mode-confirm")).toBeNull();
    expect(actionSet.writePermissionMode).not.toHaveBeenCalled();
  });

  it("keeps the confirmed value on screen and disables the control while a write travels", async () => {
    const user = userEvent.setup();
    let settle: (result: Settled<SessionReading>) => void = () => undefined;
    const travelling = new Promise<Settled<SessionReading>>((resolve) => {
      settle = resolve;
    });
    const actionSet = actions({
      readSession: vi.fn(async () => ok(reading({ permissionModeLock: "unlocked" }))),
      writePermissionMode: vi.fn(async () => travelling),
    });
    renderBody(actionSet, { copyOverride: editorCopyOf() });

    await user.click(await screen.findByRole("radio", { name: "Allow file edits" }));
    await user.click(screen.getByRole("button", { name: "Change the level" }));

    // The reading still names the tier in force, and the control cannot be used
    // again until the engine's own answer arrives.
    expect(screen.getByTestId("settings-main-permission-mode").textContent).toBe("standard");
    expect(screen.getByRole("radio", { name: "Allow file edits" })).toHaveProperty(
      "disabled",
      true,
    );

    settle(ok(reading({ permissionMode: "acceptEdits", permissionModeLock: "unlocked" })));

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-permission-mode").textContent).toBe("acceptEdits");
    });
  });
});

describe("the writable half", () => {
  it("writes the typed directory and shows the re-read value", async () => {
    const user = userEvent.setup();
    const actionSet = actions();
    renderBody(actionSet);

    const field = await screen.findByLabelText("Working directory");
    await user.type(field, "/work/b");
    await user.click(screen.getByRole("button", { name: "Use this directory" }));

    await waitFor(() => {
      expect(actionSet.writeCwd).toHaveBeenCalledWith({
        scope,
        generation: 1,
        cwd: "/work/b",
      });
    });

    expect(await screen.findByTestId("settings-main-cwd")).toHaveProperty("textContent", "/work/b");
    // The field shows what is in force, not a copy of what was typed: the engine
    // may have kept the previous directory.
    expect(screen.getByLabelText("Working directory")).toHaveProperty("value", "");
  });

  it("keeps the value in force when the engine refused the directory", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      writeCwd: vi.fn(async () => failed<SessionReading>("save", "refused")),
    });
    renderBody(actionSet);

    await user.type(await screen.findByLabelText("Working directory"), "/work/blocked");
    await user.click(screen.getByRole("button", { name: "Use this directory" }));

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/a");
    });
  });

  it("says a write was sent but not confirmed, keeping the old value", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      writeCwd: vi.fn(async () => failed<SessionReading>("effect", null)),
    });
    renderBody(actionSet);

    await user.type(await screen.findByLabelText("Working directory"), "/work/maybe");
    await user.click(screen.getByRole("button", { name: "Use this directory" }));

    expect(await screen.findByTestId("settings-main-unconfirmed")).toBeDefined();
    expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/a");
  });

  it("offers only the toolsets the engine listed", async () => {
    renderBody(
      actions({
        readSession: vi.fn(async () =>
          ok(
            reading({
              toolsets: {
                state: "listed",
                choices: [
                  { id: "auto", label: "Auto" },
                  { id: "default", label: "Default" },
                ],
              },
            }),
          ),
        ),
      }),
    );

    expect(await screen.findByRole("radio", { name: /Auto/ })).toBeDefined();
    expect(screen.getByRole("radio", { name: /Default/ })).toBeDefined();
    // Nothing outside the published catalogue is offered: the engine drops an id
    // it does not know without answering, so such a choice could never confirm.
    expect(screen.queryByRole("radio", { name: /none/ })).toBeNull();
  });
});

describe("the allow-everything notice", () => {
  function unrestrictedActions(overrides: Partial<SettingsMainActions> = {}): SettingsMainActions {
    return actions({
      readSession: vi.fn(async () => ok(reading({ permissionMode: "unrestricted" }))),
      ...overrides,
    });
  }

  it("says once that this agent answers every request, and closes on acknowledgement", async () => {
    const user = userEvent.setup();
    const actionSet = unrestrictedActions({
      readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("open")),
      dismissAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
    });
    renderBody(actionSet);

    const notice = await screen.findByTestId("settings-main-allow-all");

    expect(notice.textContent).toContain("Everything is allowed for this agent");
    expect(notice.textContent).toContain("Shown once per agent");

    await user.click(screen.getByRole("button", { name: "Got it" }));

    await waitFor(() => {
      expect(actionSet.dismissAllowAllNotice).toHaveBeenCalledWith({ agentId: "agent-a" });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("settings-main-allow-all")).toBeNull();
    });
  });

  it("never appears for a session whose level is not the allow-everything one", async () => {
    const actionSet = actions({
      readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("open")),
    });
    renderBody(actionSet);

    await screen.findByTestId("settings-main-permission-mode");

    expect(screen.queryByTestId("settings-main-allow-all")).toBeNull();
    // Not even asked: a read per panel for a notice that cannot appear is a call
    // the host should not have to answer.
    expect(actionSet.readAllowAllNotice).not.toHaveBeenCalled();
  });

  it("stays closed for an agent that already acknowledged it", async () => {
    renderBody(
      unrestrictedActions({
        readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("dismissed")),
      }),
    );

    await screen.findByTestId("settings-main-permission-mode");

    expect(screen.queryByTestId("settings-main-allow-all")).toBeNull();
  });

  it("does not repeat the notice when the record could not be read", async () => {
    renderBody(
      unrestrictedActions({
        readAllowAllNotice: vi.fn(async () => failed<AllowAllNoticeState>("read", null)),
      }),
    );

    await screen.findByTestId("settings-main-permission-mode");

    expect(screen.queryByTestId("settings-main-allow-all")).toBeNull();
    // The tier itself is still stated, so the silence hides no permission fact.
    expect(screen.getByTestId("settings-main-permission-mode").textContent).toBe("unrestricted");
  });

  it("keeps the notice up when the acknowledgement was not recorded", async () => {
    const user = userEvent.setup();
    renderBody(
      unrestrictedActions({
        readAllowAllNotice: vi.fn(async () => ok<AllowAllNoticeState>("open")),
        dismissAllowAllNotice: vi.fn(async () => failed<AllowAllNoticeState>("save", null)),
      }),
    );

    await screen.findByTestId("settings-main-allow-all");
    await user.click(screen.getByRole("button", { name: "Got it" }));

    expect(await screen.findByTestId("settings-main-allow-all-failed")).toBeDefined();
    expect(screen.getByTestId("settings-main-allow-all")).toBeDefined();
  });

  it("records the acknowledgement per agent, not per panel", async () => {
    const user = userEvent.setup();
    const readAllowAllNotice = vi.fn(async (request: { agentId: string }) =>
      ok<AllowAllNoticeState>(request.agentId === "agent-a" ? "dismissed" : "open"),
    );
    const actionSet = actions({
      readSession: vi.fn(async (request: { scope: SessionScope; generation: number }) =>
        ok(
          reading({
            scope: request.scope,
            generation: request.generation,
            permissionMode: "unrestricted",
          }),
        ),
      ),
      readAllowAllNotice,
    });

    renderBody(actionSet);

    await screen.findByTestId("settings-main-permission-mode");
    expect(screen.queryByTestId("settings-main-allow-all")).toBeNull();

    const nextScope: SessionScope = { agentId: "agent-b", conversationId: "conversation-b" };

    const { rerender } = renderBody(actionSet);

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actionSet}
          copy={copy}
          scope={nextScope}
          generation={1}
          view="session"
        />
      </LocaleProvider>,
    );

    expect(await screen.findByTestId("settings-main-allow-all")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "Got it" }));

    await waitFor(() => {
      expect(readAllowAllNotice).toHaveBeenCalledWith({ agentId: "agent-b" });
    });
  });
});

describe("the toolset write", () => {
  /** The two presets the engine published for these tests. */
  const listed: SessionReading["toolsets"] = {
    state: "listed",
    choices: [
      { id: "auto", label: "Auto" },
      { id: "default", label: "Default" },
    ],
  };

  function withToolsets(): SettingsMainActions {
    return actions({ readSession: vi.fn(async () => ok(reading({ toolsets: listed }))) });
  }

  it("sends the picked id with the pair and generation it was read for", async () => {
    const user = userEvent.setup();
    const actionSet = withToolsets();
    renderBody(actionSet);

    await user.click(await screen.findByRole("radio", { name: /Default/ }));
    await user.click(screen.getByRole("button", { name: "Use this toolset" }));

    await waitFor(() => {
      expect(actionSet.writeToolset).toHaveBeenCalledWith({
        scope,
        generation: 1,
        preference: "default",
      });
    });
  });

  it("shows the value in force, not the one that was asked for, when the engine kept the old one", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readSession: vi.fn(async () => ok(reading({ toolsets: listed }))),
      // The engine accepted the command and re-read the same preference: the
      // change did not take effect, and the panel must say so rather than leave
      // the picked radio selected.
      writeToolset: vi.fn(async () => ok(reading({ toolsets: listed, toolsetPreference: "auto" }))),
    });
    renderBody(actionSet);

    await user.click(await screen.findByRole("radio", { name: /Default/ }));
    await user.click(screen.getByRole("button", { name: "Use this toolset" }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: /Auto/ })).toHaveProperty("checked", true);
    });

    expect(screen.getByRole("radio", { name: /Default/ })).toHaveProperty("checked", false);
    expect(screen.getByTestId("settings-main-kept")).toBeDefined();
  });

  it("states a refused toolset write and leaves the value in force", async () => {
    const user = userEvent.setup();
    const actionSet = actions({
      readSession: vi.fn(async () => ok(reading({ toolsets: listed }))),
      writeToolset: vi.fn(async () => failed<SessionReading>("save", "refused")),
    });
    renderBody(actionSet);

    await user.click(await screen.findByRole("radio", { name: /Default/ }));
    await user.click(screen.getByRole("button", { name: "Use this toolset" }));

    expect(await screen.findByText("Could not save")).toBeDefined();
    expect(screen.getByRole("radio", { name: /Auto/ })).toHaveProperty("checked", true);
  });
});

describe("scope", () => {
  it("works with a strict host that refuses a generation it did not issue", async () => {
    // The desktop's check, in one place: every request must carry the generation
    // the host is serving, and every answer carries that same number. A page that
    // bumped its own generation on a pair change would be refused on every read
    // after the first switch, and would then discard the answers it did get.
    const serving = 1;
    const requests: { scope: SessionScope; generation: number }[] = [];
    const readSession = vi.fn(async (request: SessionReadRequest) => {
      requests.push(request);

      if (request.generation !== serving) {
        return failed<SessionReading>("read", "the connection changed");
      }

      return ok(reading({ scope: request.scope, generation: serving, cwd: "/work/ok" }));
    });

    const { rerender } = renderBody(actions({ readSession }));

    await screen.findByTestId("settings-main-session");
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/ok");
    });

    const nextScope: SessionScope = { agentId: "agent-b", conversationId: "conversation-b" };

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actions({ readSession })}
          copy={copy}
          scope={nextScope}
          generation={serving}
          view="session"
        />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-scope").textContent).toContain("agent-b");
    });
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/ok");
    });

    // Every request asked with the host's own number, before and after the switch.
    expect(requests.map((request) => request.generation)).toEqual([serving, serving]);
    expect(screen.queryByTestId("settings-main-stale")).toBeNull();
    expect(screen.queryByText(/could not be read/i)).toBeNull();
  });

  it("drops a late reading for another pair instead of painting it", async () => {
    let resolveFirst: ((value: Settled<SessionReading>) => void) | null = null;

    const readSession = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve as never;
          }),
      )
      .mockImplementation(async (request: { scope: SessionScope; generation: number }) =>
        ok(reading({ scope: request.scope, generation: request.generation, cwd: "/work/b" })),
      );

    const { rerender } = renderBody(actions({ readSession }));

    await screen.findByTestId("settings-main-session");

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actions({ readSession })}
          copy={copy}
          scope={{ agentId: "agent-b", conversationId: "conversation-b" }}
          generation={1}
          view="session"
        />
      </LocaleProvider>,
    );

    expect(resolveFirst).not.toBeNull();

    // The first read answers for the previous pair. It must not paint.
    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/b");
    });

    expect(screen.getByTestId("settings-main-scope").textContent).toContain("agent-b");
  });

  it("drops the late answer itself, not just the request that asked for it", async () => {
    let resolveFirst: ((value: Settled<SessionReading>) => void) | null = null;

    const readSession = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Settled<SessionReading>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementation(async (request: { scope: SessionScope; generation: number }) =>
        ok(reading({ scope: request.scope, generation: request.generation, cwd: "/work/next" })),
      );

    const { rerender } = renderBody(actions({ readSession }));

    await screen.findByTestId("settings-main-session");

    const nextScope: SessionScope = { agentId: "agent-b", conversationId: "conversation-b" };

    rerender(
      <LocaleProvider locale="en">
        <SettingsBody
          actions={actions({ readSession })}
          copy={copy}
          scope={nextScope}
          generation={1}
          view="session"
        />
      </LocaleProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/next");
    });

    // Now the answer to the first question lands. It names the pair that was on
    // screen a moment ago and its own generation is old, so it must be dropped:
    // painting it would show one conversation's directory under another's.
    await act(async () => {
      resolveFirst?.(ok(reading({ cwd: "/work/stale" })));
    });

    expect(screen.getByTestId("settings-main-cwd").textContent).toBe("/work/next");
    expect(screen.getByTestId("settings-main-stale")).toBeDefined();
  });

  it("says nothing was read when no pair is bound", async () => {
    renderBody(actions(), { initialScope: null });

    expect(await screen.findByTestId("settings-main-session")).toBeDefined();
    expect(screen.queryByTestId("settings-main-cwd")).toBeNull();
  });
});
