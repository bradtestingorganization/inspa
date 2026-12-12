/**
 * A lane's own dev server (#144, master doc › AG-Runtime › Lease rules › Limits: "Each lane shares the package store
 * and runs its own dev server on a free port"). The run scheduler starts one in the lane's app root when the lane
 * opens and stops it when the lane closes; this is the daemon's starter for it, backed by the launcher's dev-server
 * manager with the same command the launcher would run (the project's dev script, `--port {port}`).
 *
 * A project the launcher can't start (no package.json, no dev script) or a dev server that fails to come up gets no
 * lane dev server: the starter throws, and the scheduler keeps the lane working without one.
 */
import type { DevServerStarter } from "@inspa/core";
import { createDevServerManager } from "./launcher/devserver-manager.js";
import { detectPackageManager } from "./launcher/package-manager.js";
import { launcherDevCommand } from "./launcher/routes/devserver.js";

/** How long a lane's dev server may take to come up. */
const LANE_START_MS = 60_000;

export function laneDevServer(): DevServerStarter {
  return async ({ cwd, port }) => {
    const pm = detectPackageManager(cwd).name;
    const command = launcherDevCommand(cwd, pm); // throws for a project with no dev script
    const manager = createDevServerManager({ dir: cwd, pm, command, port, timeoutMs: LANE_START_MS });
    const status = await manager.start();
    if (status.state !== "running") {
      await manager.stop();
      throw new Error(status.state === "crashed" ? status.reason : `The lane's dev server is ${status.state}.`);
    }
    return { url: status.url, stop: () => manager.stop() };
  };
}
