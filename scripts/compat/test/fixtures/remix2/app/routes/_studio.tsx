import { Outlet } from "@remix-run/react";

export default function Studio() {
  return (
    <main className="page">
      <header className="masthead">
        <h1>Studio projects</h1>
        <p className="lede">Three projects on one screen.</p>
      </header>
      <Outlet />
      <footer className="foot">
        <a href="#top">Back to top</a>
      </footer>
    </main>
  );
}
