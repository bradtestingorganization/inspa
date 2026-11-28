import { Link } from "react-router";
import { projects } from "../data/projects";
import { Badge } from "../ui/Badge";
import { Card, CardHeader, CardTitle } from "../ui/Card";
import { Icon } from "../ui/Icon";

export function DashboardPage() {
  return (
    <div className="dashboard flex flex-col gap-4">
      <header className="dashboard-head flex items-baseline justify-between">
        <h1 className="dashboard-title text-2xl font-semibold">Projects</h1>
        <p className="dashboard-lede text-slate-600">{projects.length} projects, newest first.</p>
      </header>
      <ul className="rows flex flex-col gap-2">
        {projects.map((project) => (
          <li key={project.id} className="row flex items-center justify-between gap-3 rounded border border-slate-200 bg-white p-3">
            <Icon name="folder" label={`${project.name} folder`} />
            <span className="row-name">{project.name}</span>
            <Badge status={project.status} />
            <Link className="row-open text-sm underline" to={`/app/projects/${project.id}`} aria-label={`Open ${project.name}`}>
              Open
            </Link>
          </li>
        ))}
      </ul>
      <Card>
        <CardHeader>
          <CardTitle>Summary</CardTitle>
        </CardHeader>
        <p className="card-body text-sm text-slate-600">{projects.length} projects in this workspace.</p>
      </Card>
    </div>
  );
}
