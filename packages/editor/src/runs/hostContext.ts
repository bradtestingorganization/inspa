/** The runs host (store and commands) for surfaces that show the runs besides the pill: the History sheet's Now section. */
import { createContext } from "react";
import type { RunsHost } from "./Runs.js";

export const RunsHostContext = createContext<RunsHost | null>(null);
