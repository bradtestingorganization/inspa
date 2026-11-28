import { Button } from "@compat/ui";

export function App() {
  return (
    <main className="page">
      <h1>Team workspace</h1>
      <p className="lede">The buttons on this page come from a sibling package.</p>
      <section className="actions">
        <Button tone="strong">Save changes</Button>
        <Button>Discard</Button>
      </section>
      <footer>
        <a href="#help">Help</a>
      </footer>
    </main>
  );
}
