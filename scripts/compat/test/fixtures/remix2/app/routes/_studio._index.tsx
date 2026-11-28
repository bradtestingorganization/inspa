import { useState } from "react";
import { Form, useActionData, useLoaderData } from "@remix-run/react";
import { ProjectDetail } from "../components/ProjectDetail";
import { ProjectList } from "../components/ProjectList";
import { TextField } from "../components/ui/TextField";
import { projects } from "../data/projects";

export function loader() {
  return { projects };
}

export async function action({ request }: { request: Request }) {
  const form = await request.formData();
  return { reviewed: String(form.get("id") ?? "") };
}

export default function Home() {
  const { projects: all } = useLoaderData<typeof loader>();
  const reviewed = useActionData<typeof action>()?.reviewed;
  const [selectedId, setSelectedId] = useState<string | null>("harbor");
  const [query, setQuery] = useState("");
  const visible = all.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = all.find((project) => project.id === selectedId) ?? null;

  return (
    <>
      <TextField label="Filter" placeholder="Type a name" value={query} onChange={(event) => setQuery(event.target.value)} />
      {query ? <p className="hint">Projects whose name has: {query}</p> : <p className="hint">Showing every project.</p>}
      <ProjectList projects={visible} selectedId={selectedId} onSelect={setSelectedId} />
      <ProjectDetail project={selected} onClose={() => setSelectedId(null)} />
      <Form method="post" className="review">
        <input type="hidden" name="id" value={selectedId ?? ""} />
        <button type="submit" className="button button-quiet">
          {reviewed ? `Reviewed ${reviewed}` : "Mark reviewed"}
        </button>
      </Form>
    </>
  );
}
