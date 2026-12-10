// A React 19 app with no Inspa plugin and no Inspa import (e2e/remote-preview-react19.spec.ts).
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
