import { existsSync, readFileSync } from "node:fs";
import type { DetectFs } from "./project.js";

/** The real file system for `detectProject` (#1426). */
export const nodeDetectFs: DetectFs = {
  readFile(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  exists: (path) => existsSync(path),
};
