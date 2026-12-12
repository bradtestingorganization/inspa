// webpack entry (webpack.config.js), React 19, no Inspa import.
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
