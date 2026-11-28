import { ProjectBoard } from "../components/ProjectBoard";
import { projects } from "../data/projects";

// A Server Component (no "use client"): the masthead and the footer are rendered on the server,
// and only the board between them is a Client Component.
export default function HomePage() {
  return (
    <main className="page" id="top">
      <header className="masthead">
        <h1>Studio projects</h1>
        <p className="lede">Three projects on one screen.</p>
      </header>
      <ProjectBoard projects={projects} />
      <footer className="foot">
        <a href="#top">Back to top</a>
      </footer>
    </main>
  );
}
