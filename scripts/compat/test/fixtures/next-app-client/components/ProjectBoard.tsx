"use client";

import { useState } from "react";
import type { Project } from "../data/projects";
import { ProjectDetail } from "./ProjectDetail";
import { ProjectList } from "./ProjectList";
import { TextField } from "./ui/TextField";

/** The interactive screen: a Client Component, with the state the Server Component page cannot hold. */
export function ProjectBoard({ projects }: { projects: Project[] }) {
  const [selectedId, setSelectedId] = useState<string | null>("harbor");
  const [query, setQuery] = useState("");
  const visible = projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = projects.find((project) => project.id === selectedId) ?? null;

  return (
    <>
      <TextField label="Filter" placeholder="Type a name" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query ? <p className="hint">Projects whose name has: {query}</p> : <p className="hint">Showing every project.</p>}
      <ProjectList projects={visible} selectedId={selectedId} onSelect={setSelectedId} />
      <ProjectDetail project={selected} onClose={() => setSelectedId(null)} />
    </>
  );
}
