import { describe, expect, it, vi } from "vitest";

import { archiveSpecialProject, deleteSpecialAllocation, saveSpecialProject } from "../../shared/api/specials";

describe("special IPC adapters", () => {
  it("forwards project edits, archiving and allocation deletion to their commands", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    await saveSpecialProject({ id: "trip", name: "旅行", totalBudget: "1000.00" }, invoke);
    expect(invoke).toHaveBeenLastCalledWith("save_special_project", { input: { id: "trip", name: "旅行", totalBudget: "1000.00" } });
    await archiveSpecialProject({ id: "trip", archived: true }, invoke);
    expect(invoke).toHaveBeenLastCalledWith("archive_special_project", { input: { id: "trip", archived: true } });
    await deleteSpecialAllocation("allocation", invoke);
    expect(invoke).toHaveBeenLastCalledWith("delete_special_allocation", { id: "allocation" });
  });
});
