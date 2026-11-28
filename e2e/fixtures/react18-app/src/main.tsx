// A React 18 app with no Inspa plugin and no Inspa import (e2e/runtime-source.spec.ts).
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
