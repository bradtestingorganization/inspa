import { useParams } from "react-router";
import { projects } from "./projects.js";

/** /projects/:id, the dynamic route. */
export function ProjectPage() {
  const { id } = useParams();
  const project = projects.find((p) => p.id === id);
  return (
    <section>
      <h1>{project ? project.name : "No such project"}</h1>
      {project && <p>Owner: {project.owner}</p>}
    </section>
  );
}
