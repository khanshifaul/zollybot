// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type MaintenanceReport, machineNotice } from "./maintenance";

const healthy: MaintenanceReport = {
  worktrees: 0,
  events: 0,
  orchestrationEvents: 0,
  channelEvents: 0,
  providerItems: 0,
  providerTurns: 0,
  providerImports: 0,
  receipts: 0,
  databaseCopies: 0,
  tempWritable: true,
  tempError: null,
  tempFreeBytes: 50_000_000_000,
  tempTotalBytes: 100_000_000_000,
};

describe("machine notice", () => {
  it("says nothing about a healthy machine", () => {
    expect(machineNotice(healthy)).toBeNull();
  });

  it("sends an unwritable temp directory to Butler with the club and the managers named", () => {
    const notice = machineNotice({ ...healthy, tempWritable: false, tempError: "EDQUOT" });

    expect(notice?.condition).toBe("temp-unwritable");
    expect(notice?.text).toContain("EDQUOT");
    expect(notice?.text).toContain("Business Club");
    expect(notice?.text).toContain("every office manager");
    expect(notice?.text).toContain("send_to_channel");
  });

  it("sends a disk that passed the floor, with the number", () => {
    const notice = machineNotice({ ...healthy, tempFreeBytes: 5_000_000_000 }, 0.1);

    expect(notice?.condition).toBe("low-disk");
    expect(notice?.text).toContain("5% full");
    expect(notice?.text).toContain("every office manager");
  });

  it("ignores a disk above the floor", () => {
    expect(machineNotice({ ...healthy, tempFreeBytes: 12_000_000_000 }, 0.1)).toBeNull();
  });
});
