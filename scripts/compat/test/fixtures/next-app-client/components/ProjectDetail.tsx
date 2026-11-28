"use client";

import type { Project } from "../data/projects";
import { Button } from "./ui/Button";

function Fact({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{value}</dd>
    </>
  );
}

export function ProjectDetail({ project, onClose }: { project: Project | null; onClose: () => void }) {
  if (!project) return <p className="empty">Pick a project to see its tasks.</p>;
  return (
    <section className="panel" aria-label="Project detail">
      <h2 className="detail-title">{project.name}</h2>
      <dl className="facts">
        <>
          <dt>Owner</dt>
          <dd>{project.owner}</dd>
        </>
        <Fact term="Tasks" value={String(project.tasks.length)} />
      </dl>
      {project.tasks.length > 0 ? (
        <ol className="tasks">
          {project.tasks.map((task) => (
            <li key={task}>{task}</li>
          ))}
        </ol>
      ) : (
        <p className="empty">No tasks yet.</p>
      )}
      <Button tone="primary" onClick={onClose}>
        Close
      </Button>
    </section>
  );
}
