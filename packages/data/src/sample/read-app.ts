/** The worker `readAppForSample` starts. */
import { parentPort, workerData } from "node:worker_threads";
import { makeSampleModel, type SampleModel } from "./index.js";

const { root, old } = workerData as { root: string; old: SampleModel | null };
parentPort?.postMessage(makeSampleModel(root, old));
