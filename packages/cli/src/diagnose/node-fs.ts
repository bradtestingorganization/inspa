import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectFiles } from "./start-failure.js";

/** The real project folder for `diagnoseStartFailure` (#1446): reads relative to `dir`. */
export function nodeProjectFiles(dir: string): ProjectFiles {
  return {
    readFile(relPath) {
      try {
        return readFileSync(join(dir, relPath), "utf8");
      } catch {
        return null;
      }
    },
    exists: (relPath) => existsSync(join(dir, relPath)),
    list() {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
  };
}
