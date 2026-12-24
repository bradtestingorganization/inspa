import { useState } from "react";
import Nav from "../components/Nav.jsx";
import SeedCard from "../components/SeedCard.jsx";
import { SEEDS } from "../data.js";

const CHIPS = {
  Everything: () => true,
  "Sow in March": (s) => s.sow === "March",
  "Sow in April": (s) => s.sow === "April",
  "Sow in May": (s) => s.sow === "May",
};

export default function Seeds() {
  const [chip, setChip] = useState("Everything");
  return (
    <div className="page">
      <Nav />
      <div className="title-row">
        <h1 className="title">All seeds</h1>
        <div className="chips">
          {Object.keys(CHIPS).map((name) => (
            <button type="button" key={name} className={name === chip ? "chip chip-on" : "chip"} aria-pressed={name === chip} onClick={() => setChip(name)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <section className="grid">
        {SEEDS.filter(CHIPS[chip]).map((s) => (
          <SeedCard key={s.name} seed={s} />
        ))}
      </section>
    </div>
  );
}
