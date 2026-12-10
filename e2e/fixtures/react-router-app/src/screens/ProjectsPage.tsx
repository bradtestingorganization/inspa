import { Link } from "react-router";
import { projects } from "./projects.js";

/** /projects: the list, each linking to its dynamic route. */
export function ProjectsPage() {
  return (
    <section>
      <h1>Projects</h1>
      <ul>
        {projects.map((p) => (
          <li key={p.id}>
            <Link to={`/projects/${p.id}`}>{p.name}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
