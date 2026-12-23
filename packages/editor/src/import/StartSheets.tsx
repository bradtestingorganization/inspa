/**
 * The empty canvas's other ways in (SH-6, PF "Open anything"): Point at a route puts one page of the running app on the
 * canvas, Add a preview URL says how to open a deployed preview or staging build with the repo clone on disk (#851).
 */
import { useState } from "react";
import "@inspa/kit/sheets.css";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands } from "../stores.js";

export function RouteSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const { addPages } = useCommands();
  const [path, setPath] = useState("/");
  const ok = path.startsWith("/") && !/\s/.test(path);
  return (
    <Sheet
      size="md"
      title="Open another page"
      subtitle="Type its address in your app, and it goes on the canvas"
      onClose={onClose}
      closing={closing}
      testId="route-sheet"
    >
      <form
        className="ed-home-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok || !addPages) return;
          addPages([path.trim()]);
          onClose();
        }}
      >
        <input aria-label="Address" placeholder="/invoices/1" value={path} onChange={(e) => setPath(e.target.value)} data-testid="route-input" />
        <button type="submit" className="v-sb p" disabled={!ok || !addPages} data-testid="route-add">
          Add to the canvas
        </button>
      </form>
      <p className="v-imp-never">For a page about one thing, like one invoice, use a real one: /invoices/1.</p>
    </Sheet>
  );
}

export function PreviewUrlSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const [url, setUrl] = useState("");
  const [repo, setRepo] = useState("");
  const ok = /^https?:\/\/[^\s/]+/i.test(url.trim()) && repo.trim() !== "";
  const command = ok ? `npx inspa --url ${url.trim()}` : "npx inspa --url <preview url>";
  return (
    <Sheet
      size="md"
      title="Add a preview URL"
      subtitle="A deployed preview or staging build, with this repo on disk"
      onClose={onClose}
      closing={closing}
      testId="preview-sheet"
    >
      <form
        className="ed-home-form"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <input
          type="url"
          aria-label="Preview URL"
          placeholder="https://preview.example.dev"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          data-testid="preview-input"
        />
        <input
          aria-label="The repo's clone"
          placeholder="Its repository address, or the clone's folder"
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
          data-testid="preview-repo"
        />
        <button type="submit" className="v-sb p" disabled={!ok} data-testid="preview-add">
          Add
        </button>
      </form>
      <p className="v-imp-never" data-testid="preview-note">
        {`Open it from a terminal in this repo: ${command}`}
      </p>
      <p className="v-imp-never">
        inspa fronts the URL, puts the overlay on it and maps what it shows to the sources in the repo clone. Edits go to the clone; the page shows them once
        the preview is redeployed.
      </p>
    </Sheet>
  );
}
