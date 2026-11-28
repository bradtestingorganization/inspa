import { Link, Outlet } from "react-router";

export function AuthLayout() {
  return (
    <div className="auth grid min-h-screen place-items-center bg-slate-50">
      <div className="auth-card w-80 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <Outlet />
        <p className="auth-foot mt-4 text-sm text-slate-500">
          <Link className="auth-home" to="/">
            Back to the home page
          </Link>
        </p>
      </div>
    </div>
  );
}
