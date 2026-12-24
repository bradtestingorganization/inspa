import { NavLink } from "react-router-dom";
import { useBasket } from "../basket.jsx";

export default function Nav() {
  const { items } = useBasket();
  return (
    <header className="nav">
      <NavLink to="/" className="brand">
        Pollen
      </NavLink>
      <nav>
        <NavLink to="/seeds">Seeds</NavLink>
        <NavLink to="/planner">Planner</NavLink>
        <NavLink to="/journal">Journal</NavLink>
        <NavLink to="/orders">Orders</NavLink>
      </nav>
      <NavLink to="/basket" className="bag">
        Basket · {items.length}
      </NavLink>
    </header>
  );
}
