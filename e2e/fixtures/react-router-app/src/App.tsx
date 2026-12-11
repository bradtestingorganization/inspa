// The router (SR-7, #1137): JSX routes for SR-2, SR-3 and SR-5 e2e. One layout route draws the shared Sidebar
// around every screen through <Outlet>; Reports is lazy (React.lazy, one hop to its default export).
import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router";
import { Layout } from "./layout/Layout.js";
import { HomePage } from "./screens/HomePage.js";
import { ProjectPage } from "./screens/ProjectPage.js";
import { ProjectsPage } from "./screens/ProjectsPage.js";

const ReportsPage = lazy(() => import("./screens/ReportsPage.js"));

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:id" element={<ProjectPage />} />
          <Route
            path="reports"
            element={
              <Suspense fallback={<p>Loading reports…</p>}>
                <ReportsPage />
              </Suspense>
            }
          />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
