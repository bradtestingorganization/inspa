import { useBasket } from "../basket.jsx";
import Flower from "../components/Flower.jsx";
import Nav from "../components/Nav.jsx";
import { SEEDS } from "../data.js";

export default function Basket() {
  const { items, remove } = useBasket();
  const total = items.reduce((sum, i) => sum + Number(SEEDS[i].price.slice(1)), 0);
  return (
    <div className="page page-sky">
      <Nav />
      <div className="basket">
        <section className="lines">
          <h1 className="title">Your basket</h1>
          {items.length === 0 && <p>Nothing in it yet.</p>}
          {items.map((i, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same seed can be in the basket twice
            <div className="line" key={at}>
              <div className="thumb" style={{ background: SEEDS[i].bg }}>
                <Flower {...SEEDS[i]} size={84} />
              </div>
              <div>
                <h3>{SEEDS[i].name}</h3>
                <button type="button" className="plain" onClick={() => remove(at)}>
                  Take out
                </button>
              </div>
              <span className="price">{SEEDS[i].price}</span>
            </div>
          ))}
        </section>
        <aside className="total">
          <h2>${total.toFixed(2)}</h2>
          <p>Posted tomorrow, in a paper envelope.</p>
          <button type="button" className="button">
            Check out
          </button>
        </aside>
      </div>
    </div>
  );
}
