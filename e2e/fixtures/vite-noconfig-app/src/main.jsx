// Vite with no vite.config file and no React plugin: Vite's own JSX transform, no Inspa import.
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";

createRoot(document.getElementById("root")).render(<App />);
