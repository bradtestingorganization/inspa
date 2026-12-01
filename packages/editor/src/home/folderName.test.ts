import { describe, expect, it } from "vitest";
import { deleteFolderAsk, nextFolderName } from "./folderName.js";

describe("deleteFolderAsk", () => {
  it("does not ask for an empty folder", () => expect(deleteFolderAsk("Ideas", 0)).toBeNull());
  it("asks, with the count, for a full one", () => {
    expect(deleteFolderAsk("Ideas", 1)?.body).toContain("Its 1 project moves back to Home");
    expect(deleteFolderAsk("Ideas", 3)?.body).toContain("Its 3 projects move back to Home");
  });
});

describe("nextFolderName", () => {
  it("is New folder when no folder has that name", () => {
    expect(nextFolderName([])).toBe("New folder");
    expect(nextFolderName(["Client work", "Ideas"])).toBe("New folder");
  });

  it("counts up past the names already taken, ignoring case and spaces", () => {
    expect(nextFolderName(["New folder"])).toBe("New folder 2");
    expect(nextFolderName([" new FOLDER ", "New folder 2"])).toBe("New folder 3");
    expect(nextFolderName(["New folder", "New folder 3"])).toBe("New folder 2");
  });
});
