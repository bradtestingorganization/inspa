import { useState } from "react";
import { Button } from "../ui/Button";
import { TextField } from "../ui/TextField";

export function SettingsPage() {
  const [name, setName] = useState("Studio");
  return (
    <form className="settings mt-4 flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
      <TextField label="Workspace name" value={name} onChange={(event) => setName(event.target.value)} />
      <p className="settings-preview text-sm text-slate-500">Shown as {name}.</p>
      <Button tone="primary" aria-label="Save settings">
        Save
      </Button>
    </form>
  );
}
