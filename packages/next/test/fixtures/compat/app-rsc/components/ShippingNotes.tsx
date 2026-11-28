import { getShippingNotes } from "../lib/orders";

// A Server Component. The page hands it to the Client Component Disclosure as `children`, so it
// is rendered on the server and shown inside a client boundary.
export async function ShippingNotes() {
  const notes = await getShippingNotes();
  return (
    <div className="notes">
      <p className="notes-lead">
        <strong>Before you pack:</strong> check the sailing days.
      </p>
      <ul>
        {notes.map((note) => (
          <li key={note} className="note">
            {note}
          </li>
        ))}
      </ul>
    </div>
  );
}
