import { useState } from "react";
import { Button } from "../ui/Button";
import { TextField } from "../ui/TextField";

export function LoginPage() {
  const [email, setEmail] = useState("");
  return (
    <form className="login flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
      <h1 className="login-title text-xl font-semibold">Sign in</h1>
      <TextField label="Email" placeholder="you@example.test" value={email} onChange={(event) => setEmail(event.target.value)} />
      <Button tone="primary" aria-label="Continue">
        Continue
      </Button>
      {email ? <p className="login-hint text-sm text-slate-500">We will write to {email}.</p> : <p className="login-hint text-sm text-slate-500">No password needed.</p>}
    </form>
  );
}
