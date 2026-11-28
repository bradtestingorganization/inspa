import { useState } from "react";
import { projects } from "./data/projects";
import { ProjectDetail } from "./ProjectDetail";
import { ProjectList } from "./ProjectList";
import { TextField } from "./ui/TextField";

export function App() {
  const [selectedId, setSelectedId] = useState<string | null>("harbor");
  const [query, setQuery] = useState("");
  const visible = projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = projects.find((project) => project.id === selectedId) ?? null;

  return (
    <main className="page">
      <header className="masthead">
        <h1>Studio projects</h1>
        <p className="lede">Three projects on one screen.</p>
      </header>
      <TextField label="Filter" placeholder="Type a name" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query ? <p className="hint">Projects whose name has: {query}</p> : <p className="hint">Showing every project.</p>}
      <ProjectList projects={visible} selectedId={selectedId} onSelect={setSelectedId} />
      <ProjectDetail project={selected} onClose={() => setSelectedId(null)} />
      <footer className="foot">
        <a href="#root">Back to top</a>
      </footer>
    </main>
  );
}
