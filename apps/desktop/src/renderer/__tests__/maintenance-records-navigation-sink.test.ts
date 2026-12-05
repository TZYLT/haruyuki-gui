/**
 * The window's registered navigation for the hidden-record panel.
 *
 * The registration exists because the command section is built by the command
 * slot, which never receives the frame host. These cases pin the one thing that
 * registration has to keep true: a window that offers no navigation answers
 * `null` rather than an invented action, and a boundary that unmounts after a
 * newer one registered cannot clear the newer action.
 */

import { describe, expect, it, vi } from "vitest";

import {
  readMaintenanceRecordsNavigation,
  registerMaintenanceRecordsNavigation,
} from "../maintenance-records-navigation-sink.js";

describe("maintenance records navigation", () => {
  it("answers null before a window registers one", () => {
    registerMaintenanceRecordsNavigation(null);

    expect(readMaintenanceRecordsNavigation()).toBeNull();
  });

  it("reads the action a window registered, and answers from it", () => {
    const navigation = vi.fn(() => true);
    const dispose = registerMaintenanceRecordsNavigation(navigation);

    expect(readMaintenanceRecordsNavigation()).toBe(navigation);
    expect(readMaintenanceRecordsNavigation()?.()).toBe(true);

    dispose();

    expect(readMaintenanceRecordsNavigation()).toBeNull();
  });

  it("keeps a newer registration when an older one is disposed", () => {
    const older = registerMaintenanceRecordsNavigation(() => true);
    const newer = vi.fn(() => false);

    registerMaintenanceRecordsNavigation(newer);
    older();

    expect(readMaintenanceRecordsNavigation()).toBe(newer);
  });
});
