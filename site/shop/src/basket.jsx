import { createContext, useContext, useState } from "react";

const Basket = createContext(null);
export const useBasket = () => useContext(Basket);

/** The packets in the basket, by the seed's place in the list. */
export function BasketProvider({ children }) {
  const [items, setItems] = useState([0, 2, 6]);
  const add = (i) => setItems((now) => [...now, i]);
  const remove = (at) => setItems((now) => now.filter((_, n) => n !== at));
  return <Basket.Provider value={{ items, add, remove }}>{children}</Basket.Provider>;
}
