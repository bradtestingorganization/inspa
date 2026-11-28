import { createBrowserRouter } from "react-router";
import { projects } from "./data/projects";
import { AppShell } from "./layouts/AppShell";
import { AuthLayout } from "./layouts/AuthLayout";
import { MarketingLayout } from "./layouts/MarketingLayout";
import { DashboardPage } from "./pages/DashboardPage";
import { ErrorPage } from "./pages/ErrorPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { ProjectPage } from "./pages/ProjectPage";
import { SettingsPage } from "./pages/SettingsPage";

// Every route element below is written here, at module scope: outside any component's render.
// That is how React Router's own documentation writes a route table, and it is what #1688 is about.
export const router = createBrowserRouter([
  {
    element: <MarketingLayout />,
    errorElement: <ErrorPage />,
    children: [{ index: true, element: <HomePage /> }],
  },
  {
    element: <AuthLayout />,
    children: [{ path: "login", element: <LoginPage /> }],
  },
  {
    path: "app",
    element: <AppShell />,
    children: [
      { index: true, element: <DashboardPage /> },
      {
        path: "projects/:projectId",
        loader: ({ params }) => projects.find((project) => project.id === params.projectId) ?? null,
        element: <ProjectPage />,
      },
      {
        // A route element that is plain JSX around a page, not a component of its own.
        path: "settings",
        element: (
          <section className="settings-frame mx-auto max-w-xl" aria-label="Settings">
            <h1 className="settings-title text-2xl font-semibold">Settings</h1>
            <SettingsPage />
          </section>
        ),
      },
    ],
  },
  {
    path: "*",
    element: <p className="not-found p-8 text-slate-600">There is no page at this address.</p>,
  },
]);
