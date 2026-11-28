"use client";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import Marked from "./Marked";
import Big from "./Big";

export default function App() {
  const [rows, setRows] = useState(0);
  useEffect(() => {
    // The runner calls this to time one synchronous client render of rows * 5 host elements.
    window.__spikeRender = (n) => {
      const t0 = performance.now();
      flushSync(() => setRows(n));
      return performance.now() - t0;
    };
    window.__spikeReady = true;
  }, []);
  return (
    <>
      <Marked />
      <Big rows={rows} />
    </>
  );
}
