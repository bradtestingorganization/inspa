import { useState } from "react";
import Flower from "../components/Flower.jsx";
import Nav from "../components/Nav.jsx";
import { SEEDS } from "../data.js";

const BED = "0.1..2.33.5.0.66.1.4..7.22..5.0.13".split("");

export default function Planner() {
  const [bed, setBed] = useState(BED);
  // An empty plot gets the next flower, a planted one is dug up.
  const plant = (at) => setBed((now) => now.map((c, i) => (i !== at ? c : c === "." ? String(at % SEEDS.length) : ".")));
  return (
    <div className="page page-sun">
      <Nav />
      <div className="title-row">
        <h1 className="title">Back garden</h1>
        <button type="button" className="button" onClick={() => setBed(BED.map(() => "."))}>
          Clear the bed
        </button>
      </div>
      <div className="planner">
        <div className="bed">
          {bed.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a plot is its place in the bed
            <button type="button" className="plot" key={i} aria-label={c === "." ? "Plant a flower" : `Dig up the ${SEEDS[c].name}`} onClick={() => plant(i)}>
              {c !== "." && <Flower {...SEEDS[c]} size={78} />}
            </button>
          ))}
        </div>
        <aside className="next">
          <h2>Next jobs</h2>
          <ol>
            <li>Sow marigolds indoors</li>
            <li>Thin the cornflowers</li>
            <li>Water the zinnias</li>
          </ol>
        </aside>
      </div>
    </div>
  );
}
