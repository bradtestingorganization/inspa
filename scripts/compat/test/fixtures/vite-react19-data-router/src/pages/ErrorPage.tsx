import { useRouteError } from "react-router";

export function ErrorPage() {
  const error = useRouteError();
  return (
    <div className="error-page p-8" role="alert">
      <h1 className="error-title text-xl font-semibold">Something went wrong</h1>
      <p className="error-text text-slate-600">{error instanceof Error ? error.message : "Unknown error"}</p>
    </div>
  );
}
