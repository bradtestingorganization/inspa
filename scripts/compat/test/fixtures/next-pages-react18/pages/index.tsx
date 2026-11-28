import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import { ProjectDetail } from "../components/ProjectDetail";
import { ProjectList } from "../components/ProjectList";
import { TextField } from "../components/ui/TextField";
import { projects } from "../data/projects";

export default function HomePage() {
  const [selectedId, setSelectedId] = useState<string | null>("harbor");
  const [query, setQuery] = useState("");
  const visible = projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = projects.find((project) => project.id === selectedId) ?? null;

  return (
    <main className="page" id="top">
      <Head>
        <title>Studio projects</title>
      </Head>
      <header className="masthead">
        <h1>Studio projects</h1>
        <p className="lede">Three projects on one screen.</p>
      </header>
      <TextField label="Filter" placeholder="Type a name" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query ? <p className="hint">Projects whose name has: {query}</p> : <p className="hint">Showing every project.</p>}
      <ProjectList projects={visible} selectedId={selectedId} onSelect={setSelectedId} />
      <ProjectDetail project={selected} onClose={() => setSelectedId(null)} />
      <footer className="foot">
        <a href="#top">Back to top</a>
        <Link className="page-link" href={`/projects/${selectedId ?? "harbor"}`}>
          Open as a page
        </Link>
      </footer>
    </main>
  );
}
