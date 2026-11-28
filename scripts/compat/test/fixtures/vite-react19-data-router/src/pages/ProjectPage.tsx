import { Link, useLoaderData } from "react-router";
import type { Project } from "../data/projects";

function Fact({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt className="font-medium">{term}</dt>
      <dd>{value}</dd>
    </>
  );
}

export function ProjectPage() {
  const project = useLoaderData() as Project | null;
  if (!project) return <p className="empty text-slate-600">There is no such project.</p>;
  return (
    <article className="project flex flex-col gap-4" aria-label="Project detail">
      <h1 className="detail-title text-2xl font-semibold">{project.name}</h1>
      <dl className="facts grid grid-cols-2 gap-1">
        <>
          <dt className="font-medium">Owner</dt>
          <dd>{project.owner}</dd>
        </>
        <Fact term="Tasks" value={String(project.tasks.length)} />
      </dl>
      {project.tasks.length > 0 ? (
        <ol className="tasks list-decimal pl-6">
          {project.tasks.map((task) => (
            <li key={task}>{task}</li>
          ))}
        </ol>
      ) : (
        <p className="empty text-slate-600">No tasks yet.</p>
      )}
      <Link className="back text-sm underline" to="/app">
        Back to the projects
      </Link>
    </article>
  );
}
