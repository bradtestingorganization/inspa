import { useNavigate } from "react-router-dom";
import Flower from "../components/Flower.jsx";
import Nav from "../components/Nav.jsx";
import SeedCard from "../components/SeedCard.jsx";
import { SEEDS } from "../data.js";

export default function Home() {
  const go = useNavigate();
  return (
    <div className="page page-green">
      <Nav />
      <section className="hero">
        <div className="hero-words">
          <h1 className="hero-title">Grow something loud</h1>
          <p className="hero-lede">Forty flowers that want attention, in packets that tell you exactly when to sow them.</p>
          <button type="button" className="button" onClick={() => go("/seeds")}>
            Shop seeds
          </button>
        </div>
        <div className="bouquet">
          <Flower {...SEEDS[1]} size={330} />
          <Flower {...SEEDS[0]} size={270} />
          <Flower {...SEEDS[3]} size={220} />
          <Flower {...SEEDS[4]} size={190} />
          <Flower {...SEEDS[5]} size={170} />
        </div>
      </section>
      <section className="row">
        {SEEDS.slice(0, 4).map((s) => (
          <SeedCard key={s.name} seed={s} />
        ))}
      </section>
    </div>
  );
}
