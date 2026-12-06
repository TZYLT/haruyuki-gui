/**
 * Tests for reading a Task Scheduler definition out of `/Query /XML`.
 *
 * The fixtures are whole documents in the shape `schtasks` returns, with the
 * five sections that matter (`RegistrationInfo`, `Triggers`, `Principals`,
 * `Settings`, `Actions`), because the point of this module is to read a payload
 * the shell did not write. Every case is a string: no test spawns `schtasks`.
 *
 * The matrix covers a normal one-minute repetition task, a task that runs as a
 * different account, a task with no trigger, a trigger that does not repeat, a
 * disabled definition, a payload that is not a task document at all, a truncated
 * document, and a UTF-16 document that arrived decoded as UTF-8.
 */

import { describe, expect, it } from "vitest";

import {
  describeScheduledTaskRegistration,
  parseScheduledTaskRegistration,
  parseScheduledTaskXml,
  type ScheduledTaskRegistration,
} from "./task-xml";

const WSCRIPT = String.raw`C:\Windows\System32\wscript.exe`;
const LAUNCHER = String.raw`C:\Users\Example User\AppData\Roaming\Haruyuki\autostart\4f2c9a1b7e3d5062.vbs`;

/** Escape a value for XML text, as the string is what `schtasks` stored. */
function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** The `<Actions>` section of a task that runs one launcher through wscript. */
function actions(launcherPath = LAUNCHER): string {
  return [
    '<Actions Context="Author"><Exec>',
    `<Command>${xmlEscape(WSCRIPT)}</Command>`,
    `<Arguments>${xmlEscape(`"${launcherPath}"`)}</Arguments>`,
    "</Exec></Actions>",
  ].join("");
}

/** The `<Principals>` section for one stored account identifier. */
function principal(options: {
  userId?: string;
  groupId?: string;
  logonType?: string;
  runLevel?: string;
}): string {
  const elements = [
    options.userId === undefined ? "" : `<UserId>${xmlEscape(options.userId)}</UserId>`,
    options.groupId === undefined ? "" : `<GroupId>${xmlEscape(options.groupId)}</GroupId>`,
    options.logonType === undefined ? "" : `<LogonType>${options.logonType}</LogonType>`,
    options.runLevel === undefined ? "" : `<RunLevel>${options.runLevel}</RunLevel>`,
  ];
  return `<Principals><Principal id="Author">${elements.join("")}</Principal></Principals>`;
}

/** A one-minute `<TimeTrigger>`, the trigger this shell's registration creates. */
function minuteTrigger(
  options: { interval?: string; duration?: string; enabled?: string } = {},
): string {
  const interval = options.interval ?? "PT1M";
  const duration = options.duration ?? "P1D";
  const enabled = options.enabled ?? "true";
  return [
    "<Triggers><TimeTrigger><Repetition>",
    `<Interval>${interval}</Interval>`,
    `<Duration>${duration}</Duration>`,
    "<StopAtDurationEnd>false</StopAtDurationEnd>",
    "</Repetition>",
    "<StartBoundary>2026-01-05T09:00:00</StartBoundary>",
    `<Enabled>${enabled}</Enabled>`,
    "</TimeTrigger></Triggers>",
  ].join("");
}

/** A `<Settings>` section that carries the definition's enabled switch. */
function settings(enabled = "true"): string {
  return [
    "<Settings>",
    "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<DisallowStartIfOnBatteries>true</DisallowStartIfOnBatteries>",
    `<Enabled>${enabled}</Enabled>`,
    "<Hidden>false</Hidden>",
    "</Settings>",
  ].join("");
}

/** Wrap sections in the document envelope `schtasks /Query /XML` returns. */
function taskDocument(...sections: string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    ...sections,
    "</Task>",
  ].join("");
}

/** The registration a payload must produce, failing the test when it is rejected. */
function registrationOf(xml: string): ScheduledTaskRegistration {
  const parsed = parseScheduledTaskRegistration(xml);
  expect(parsed, "the payload was rejected").not.toBeNull();
  if (parsed === null) throw new Error("the payload was rejected");
  return parsed;
}

/** A document encoded as UTF-16LE with a byte-order mark, like the real output. */
function utf16LittleEndian(xml: string): Uint8Array {
  const bytes = new Uint8Array(2 + xml.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let index = 0; index < xml.length; index += 1) {
    const code = xml.charCodeAt(index);
    bytes[2 + index * 2] = code & 0xff;
    bytes[3 + index * 2] = code >> 8;
  }
  return bytes;
}

describe("reading a real task payload", () => {
  it("states the action, the run-as account, the minute repetition and the enabled switch", () => {
    const xml = taskDocument(
      principal({
        userId: "CONTOSO\\example",
        logonType: "InteractiveToken",
        runLevel: "LeastPrivilege",
      }),
      minuteTrigger(),
      settings(),
      actions(),
    );

    const registration = registrationOf(xml);

    expect(registration.action).toEqual({
      command: WSCRIPT,
      arguments: `"${LAUNCHER}"`,
      launcher: LAUNCHER,
    });
    expect(registration.principal).toEqual({
      runAs: "CONTOSO\\example",
      runAsKind: "user",
      logonType: "InteractiveToken",
      runLevel: "LeastPrivilege",
    });
    expect(registration.trigger).toEqual({
      kind: "TimeTrigger",
      repetition: { interval: "PT1M", duration: "P1D", stopAtDurationEnd: false },
      enabled: true,
      startBoundary: "2026-01-05T09:00:00",
    });
    expect(registration.definitionEnabled).toBe(true);

    expect(describeScheduledTaskRegistration(registration)).toBe(
      `The task action is ${WSCRIPT} "${LAUNCHER}". The task runs as CONTOSO\\example (logon type InteractiveToken, run level LeastPrivilege). The trigger is TimeTrigger and repeats every PT1M for P1D. The task definition is enabled.`,
    );
  });

  it("reports a different run-as account by the identifier the payload stores", () => {
    const sid = "S-1-5-21-1004336348-1177238915-682003330-1001";
    const xml = taskDocument(
      principal({ userId: sid, logonType: "Password", runLevel: "HighestAvailable" }),
      minuteTrigger(),
      settings(),
      actions(),
    );

    const registration = registrationOf(xml);

    expect(registration.principal.runAs).toBe(sid);
    expect(registration.principal.runAsKind).toBe("user");
    expect(registration.principal.logonType).toBe("Password");
    expect(registration.principal.runLevel).toBe("HighestAvailable");
    expect(describeScheduledTaskRegistration(registration)).toContain(
      `The task runs as ${sid} (logon type Password, run level HighestAvailable).`,
    );
  });

  it("reports a group principal as a group rather than as a user account", () => {
    const groupSid = "S-1-5-32-545";
    const registration = registrationOf(
      taskDocument(
        principal({ groupId: groupSid, logonType: "InteractiveToken" }),
        minuteTrigger(),
        settings(),
        actions(),
      ),
    );

    expect(registration.principal.runAs).toBe(groupSid);
    expect(registration.principal.runAsKind).toBe("group");
    expect(describeScheduledTaskRegistration(registration)).toContain(
      `The task runs for the group ${groupSid}`,
    );
  });

  it("keeps reading the action through the narrower reader", () => {
    const xml = taskDocument(principal({ userId: "CONTOSO\\example" }), minuteTrigger(), actions());

    expect(parseScheduledTaskXml(xml)).toEqual({
      command: WSCRIPT,
      arguments: `"${LAUNCHER}"`,
      launcher: LAUNCHER,
    });
  });

  it("reads namespace-prefixed elements as well as the plain ones", () => {
    const xml = [
      '<t:Task xmlns:t="http://schemas.microsoft.com/windows/2004/02/mit/task">',
      "<t:Triggers><t:TimeTrigger><t:Repetition><t:Interval>PT1M</t:Interval>",
      "<t:Duration>P1D</t:Duration></t:Repetition></t:TimeTrigger></t:Triggers>",
      '<t:Principals><t:Principal id="Author"><t:UserId>CONTOSO\\example</t:UserId>',
      "</t:Principal></t:Principals>",
      "<t:Settings><t:Enabled>true</t:Enabled></t:Settings>",
      "<t:Actions><t:Exec><t:Command>wscript.exe</t:Command>",
      "<t:Arguments>&quot;C:\\Data\\tick.vbs&quot;</t:Arguments>",
      "</t:Exec></t:Actions></t:Task>",
    ].join("");

    const registration = registrationOf(xml);

    expect(registration.action.launcher).toBe(String.raw`C:\Data\tick.vbs`);
    expect(registration.principal.runAs).toBe("CONTOSO\\example");
    expect(registration.trigger?.repetition?.interval).toBe("PT1M");
    expect(registration.trigger?.kind).toBe("TimeTrigger");
    expect(registration.definitionEnabled).toBe(true);
  });
});

describe("what the payload does not state", () => {
  it("reports a task with no trigger as having no stored schedule", () => {
    const registration = registrationOf(
      taskDocument(principal({ userId: "CONTOSO\\example" }), settings(), actions()),
    );

    expect(registration.trigger).toBeNull();
    expect(describeScheduledTaskRegistration(registration)).toContain(
      "The payload stores no trigger, so the task has no stored schedule.",
    );
  });

  it("reports a trigger without a repetition block as one that does not repeat", () => {
    const registration = registrationOf(
      taskDocument(
        principal({ userId: "CONTOSO\\example" }),
        "<Triggers><BootTrigger><Enabled>true</Enabled></BootTrigger></Triggers>",
        settings(),
        actions(),
      ),
    );

    expect(registration.trigger).toEqual({
      kind: "BootTrigger",
      repetition: null,
      enabled: true,
      startBoundary: null,
    });
    expect(describeScheduledTaskRegistration(registration)).toContain(
      "The trigger is BootTrigger and does not repeat.",
    );
  });

  it("reports a repetition with no stored duration as having no stored end", () => {
    const registration = registrationOf(
      taskDocument(
        principal({ userId: "CONTOSO\\example" }),
        minuteTrigger({ duration: "", interval: "PT1M" }),
        settings(),
        actions(),
      ),
    );

    expect(registration.trigger?.repetition).toEqual({
      interval: "PT1M",
      duration: null,
      stopAtDurationEnd: false,
    });
    expect(describeScheduledTaskRegistration(registration)).toContain(
      "The trigger is TimeTrigger and repeats every PT1M with no stored end.",
    );
  });

  it("reports a disabled definition as disabled rather than as absent", () => {
    const registration = registrationOf(
      taskDocument(
        principal({ userId: "CONTOSO\\example" }),
        minuteTrigger(),
        settings("false"),
        actions(),
      ),
    );

    expect(registration.definitionEnabled).toBe(false);
    expect(describeScheduledTaskRegistration(registration)).toContain(
      "The task definition is disabled.",
    );
  });

  it("reports a disabled trigger alongside the enabled definition", () => {
    const registration = registrationOf(
      taskDocument(
        principal({ userId: "CONTOSO\\example" }),
        minuteTrigger({ enabled: "false" }),
        settings(),
        actions(),
      ),
    );

    expect(registration.trigger?.enabled).toBe(false);
    expect(describeScheduledTaskRegistration(registration)).toContain("That trigger is disabled.");
  });

  it("names an unstated account and an unstated definition switch as unstated", () => {
    const xml = taskDocument(minuteTrigger(), actions());
    const registration = registrationOf(xml);

    expect(registration.principal).toEqual({
      runAs: null,
      runAsKind: null,
      logonType: null,
      runLevel: null,
    });
    expect(registration.definitionEnabled).toBeNull();

    const summary = describeScheduledTaskRegistration(registration);
    expect(summary).toContain("The payload does not state which account the task runs as.");
    expect(summary).toContain("The payload does not state whether the task definition is enabled.");
  });
});

describe("payloads that are not a task definition", () => {
  it("rejects a payload that is not a task document, even when it contains action-shaped text", () => {
    const notATask = [
      "<html><body>",
      "<Command>wscript.exe</Command>",
      `<Arguments>"${LAUNCHER}"</Arguments>`,
      "</body></html>",
    ].join("");

    expect(parseScheduledTaskRegistration(notATask)).toBeNull();
    expect(parseScheduledTaskRegistration("")).toBeNull();
    expect(parseScheduledTaskRegistration("ERROR: Access is denied.")).toBeNull();
    expect(parseScheduledTaskRegistration("<Tasks />")).toBeNull();
  });

  it("rejects a task document whose action is missing", () => {
    expect(parseScheduledTaskRegistration("<Task><Actions /></Task>")).toBeNull();
  });

  it("reads an action out of a truncated document without inventing the rest", () => {
    const truncated = `<Task version="1.2"><Triggers><TimeTrigger><Repetition><Interval>PT1M</Interval>${actions()}`;

    const registration = registrationOf(truncated);

    expect(registration.action.launcher).toBe(LAUNCHER);
    expect(registration.principal.runAs).toBeNull();
    expect(registration.trigger).toBeNull();
    expect(registration.definitionEnabled).toBeNull();
    expect(describeScheduledTaskRegistration(registration)).toContain(
      "does not state which account",
    );
  });
});

describe("a UTF-16 stream decoded as UTF-8", () => {
  it("reads the same definition as the correctly decoded document", () => {
    const xml = taskDocument(
      principal({ userId: "CONTOSO\\example", logonType: "InteractiveToken" }),
      minuteTrigger(),
      settings(),
      actions(),
    );
    const decodedAsUtf8 = Buffer.from(utf16LittleEndian(xml)).toString("utf8");

    // The payload really is damaged the way a UTF-8 runner damages it: the
    // byte-order mark became replacement characters and a NUL sits after every
    // ASCII character. Reading it is tolerance for that transport, and the
    // assertions below prove the tolerance loses nothing for an ASCII document.
    expect(decodedAsUtf8.startsWith("\uFFFD")).toBe(true);
    expect(decodedAsUtf8).toContain("\u0000");
    expect(parseScheduledTaskRegistration(decodedAsUtf8)).toEqual(registrationOf(xml));
  });
});
