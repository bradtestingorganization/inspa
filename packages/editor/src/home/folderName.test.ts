import { describe, expect, it } from "vitest";
import { nextFolderName } from "./folderName.js";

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
