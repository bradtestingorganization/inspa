import { Link } from "react-router-dom";
import Flower from "../components/Flower.jsx";
import Nav from "../components/Nav.jsx";
import { SEEDS } from "../data.js";

export default function Journal() {
  return (
    <div className="page page-pink">
      <Nav />
      <article className="story">
        <div>
          <h1>Poppies like to be ignored</h1>
          <p>Scatter them on bare soil in March, press them down with your hand, and leave them alone until June.</p>
          <Link to="/seeds">Find poppy seeds</Link>
        </div>
        <Flower {...SEEDS[3]} size={620} />
      </article>
    </div>
  );
}
