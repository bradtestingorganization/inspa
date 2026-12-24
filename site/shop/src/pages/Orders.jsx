import Nav from "../components/Nav.jsx";

const ROWS = [
  ["1184", "Cosmos, Zinnia", "18 March", "On its way", "way"],
  ["1161", "Marigold × 3", "2 March", "Delivered", "done"],
  ["1139", "Daisy, Buttercup", "19 February", "Delivered", "done"],
  ["1102", "Anemone × 2", "8 October", "Delivered", "done"],
  ["1077", "Poppy, Cornflower", "21 September", "Refunded", "back"],
];

export default function Orders() {
  return (
    <div className="page">
      <Nav />
      <div className="title-row">
        <h1 className="title">Orders</h1>
      </div>
      <div className="orders">
        {ROWS.map(([id, what, when, status, tone]) => (
          <div className="order" key={id}>
            <b>{what}</b>
            <span>Order {id}</span>
            <span>{when}</span>
            <span className={`status status-${tone}`}>{status}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
