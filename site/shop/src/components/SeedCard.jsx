import { useBasket } from "../basket.jsx";
import { SEEDS } from "../data.js";
import Flower from "./Flower.jsx";

export default function SeedCard({ seed }) {
  const { add } = useBasket();
  return (
    <button type="button" className="seed" aria-label={`Add ${seed.name} to the basket`} onClick={() => add(SEEDS.indexOf(seed))}>
      <span className="seed-art" style={{ background: seed.bg }}>
        <Flower {...seed} />
        <span className="seed-add">Add</span>
      </span>
      <span className="seed-name">{seed.name}</span>
      <span className="seed-sow">Sow in {seed.sow}</span>
      <span className="price">{seed.price}</span>
    </button>
  );
}
