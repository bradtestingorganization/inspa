import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { ProjectDetail } from "../../components/ProjectDetail";
import { projects } from "../../data/projects";

/** The detail page: the same shared components as the list page, on a dynamic route. */
export default function ProjectPage() {
  const router = useRouter();
  const project = projects.find((candidate) => candidate.id === router.query.id) ?? null;

  return (
    <main className="page">
      <Head>
        <title>{project ? project.name : "Project"}</title>
      </Head>
      <header className="masthead">
        <h1>{project ? project.name : "No such project"}</h1>
        <Link href="/">All projects</Link>
      </header>
      <ProjectDetail project={project} onClose={() => void router.push("/")} />
    </main>
  );
}
