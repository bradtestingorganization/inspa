"use client";

import type { Project } from "../data/projects";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";

interface ProjectListProps {
  projects: Project[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function ProjectList({ projects, selectedId, onSelect }: ProjectListProps) {
  return (
    <section className="panel" aria-label="Projects">
      <h2>Projects</h2>
      <ul className="rows">
        {projects.map((project) => (
          <li key={project.id} className={project.id === selectedId ? "row row-selected" : "row"}>
            <span className="row-name">{project.name}</span>
            <Badge status={project.status} />
            <Button aria-label={`Open ${project.name}`} onClick={() => onSelect(project.id)}>
              Open
            </Button>
          </li>
        ))}
      </ul>
      {projects.length === 0 && <p className="empty">No project has that name.</p>}
    </section>
  );
}
