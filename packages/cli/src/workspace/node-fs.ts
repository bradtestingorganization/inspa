import { readdirSync } from "node:fs";
import { nodeDetectFs } from "../detect/node-fs.js";
import type { WorkspaceFs } from "./workspace.js";

/** The real file system for `findWorkspace` and `listApps` (#1439). Symlinked folders are not listed. */
export const nodeWorkspaceFs: WorkspaceFs = {
  ...nodeDetectFs,
  listDirs(path) {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  },
};
