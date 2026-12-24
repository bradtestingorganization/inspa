import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "./app.css";
import { BasketProvider } from "./basket.jsx";
import "./edit.js";
import Basket from "./pages/Basket.jsx";
import Home from "./pages/Home.jsx";
import Journal from "./pages/Journal.jsx";
import Orders from "./pages/Orders.jsx";
import Planner from "./pages/Planner.jsx";
import Seeds from "./pages/Seeds.jsx";

createRoot(document.getElementById("root")).render(
  <MemoryRouter>
    <BasketProvider>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/seeds" element={<Seeds />} />
        <Route path="/planner" element={<Planner />} />
        <Route path="/journal" element={<Journal />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/basket" element={<Basket />} />
      </Routes>
    </BasketProvider>
  </MemoryRouter>,
);
