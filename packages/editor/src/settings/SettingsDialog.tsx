/** Settings: this project, the agents, and Inspa itself. Each change is saved as it is made. */
import "@inspa/kit/sheets.css";
import { useEffect, useState, type ReactNode } from "react";
import { CloseIcon, Dialog, Segments } from "./Dialog.js";
import type { AgentsSetup, LicenseEntry, ProjectSetup, SetupApi } from "./setupApi.js";
import { readTheme, switchTheme, writeTheme, THEMES, type Theme } from "./theme.js";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Row({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="st-row">
      <div>
        <b>{title}</b>
        <br />
        <span className="st-muted">{line}</span>
      </div>
      {children}
    </div>
  );
}

/** "Claude Code is ready, GitHub is connected". */
export function agentsLine(a: AgentsSetup | null): string {
  if (!a) return "Checking…";
  const chat = { ready: "is ready", "sign-in": "needs you to sign in", missing: "isn't on this computer" }[a.chat.state];
  return `${a.chat.name} ${chat}, GitHub ${a.github === "connected" ? "is connected" : "isn't connected"}`;
}

export function SettingsDialog({
  api,
  onClose,
  onAgents,
  onExtras,
}: {
  api: SetupApi;
  onClose: () => void;
  onAgents: () => void /** In a project: its libraries and skills. */;
  onExtras?: () => void;
}) {
  const [project, setProject] = useState<ProjectSetup | null>(null);
  const [agents, setAgents] = useState<AgentsSetup | null>(null);
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const [licenses, setLicenses] = useState<LicenseEntry[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    api.project().then(
      (r) => setProject(r.project),
      (e) => setFailed(message(e)),
    );
    api.agents().then(setAgents, (e) => setFailed(message(e)));
  }, [api]);

  const save = (patch: Parameters<SetupApi["save"]>[0], said: string) => {
    setFailed(null);
    setSaved(null);
    api.save(patch).then(
      (r) => {
        setProject(r.project);
        setSaved(said);
      },
      (e) => setFailed(message(e)),
    );
  };

  if (licenses)
    return (
      <Dialog key="licenses" label="Open-source licenses" top={92} width={720} onClose={() => setLicenses(null)} testId="licenses">
        <div className="st-line">
          <h2 className="grow">Open-source licenses</h2>
          <button type="button" className="st-btn" onClick={() => setLicenses(null)}>
            Back
          </button>
        </div>
        <p className="st-muted">{licenses.length} packages. Each one&apos;s full license is in its own folder.</p>
        <ul className="st-licenses" tabIndex={0} aria-label="Packages">
          {licenses.map((l) => (
            <li key={l.name} className="st-line">
              <span className="grow">
                {l.name} <span className="st-muted">{l.version}</span>
              </span>
              <span className="st-muted">{l.license}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    );

  return (
    <Dialog key="settings" label="Settings" top={92} width={720} onClose={onClose} testId="settings">
      <div className="st-line">
        <h2 className="grow">Settings</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      {failed ? (
        <p className="st-bad" role="alert">
          {failed}
        </p>
      ) : null}
      <div className="st-groups">
        {project && (project.start || project.base) ? (
          <section>
            <h3 className="st-h3">{project.name}</h3>
            {project.start ? (
              <Row title="Start command" line="What Inspa runs to start your app">
                <select
                  className="st-in"
                  aria-label="Start command"
                  value={project.start.script}
                  onChange={(e) => save({ script: e.target.value }, "Saved. It is used the next time the app starts.")}
                >
                  {project.start.choices.map((c) => (
                    <option key={c.script} value={c.script}>
                      {c.command}
                    </option>
                  ))}
                </select>
              </Row>
            ) : null}
            {project.base ? (
              <Row title="Pull requests go into" line="The branch your changes are compared with">
                <select
                  className="st-in"
                  aria-label="Base branch"
                  value={project.base.branch}
                  onChange={(e) => save({ branch: e.target.value }, "Saved. New designs use it.")}
                >
                  {project.base.choices.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </Row>
            ) : null}
            <p className="st-muted st-small" role="status">
              {saved}
            </p>
          </section>
        ) : null}
        <section>
          <h3 className="st-h3">Agent</h3>
          {project ? (
            <Row title="Before installing packages" line="File edits can always be undone">
              <Segments
                label="Before installing packages"
                value={project.askPackages ? "ask" : "run"}
                choices={[
                  { id: "ask", label: "Ask me" },
                  { id: "run", label: "Just run" },
                ]}
                onChange={(v) => save({ askPackages: v === "ask" }, "Saved.")}
              />
            </Row>
          ) : null}
          <Row title="LLM connectors and GitHub" line={agentsLine(agents)}>
            <button type="button" className="st-btn" onClick={onAgents}>
              Set up
            </button>
          </Row>
          {onExtras ? (
            <Row title="Libraries, skills and MCP servers" line="What your agent builds with, follows and can reach">
              <button type="button" className="st-btn" onClick={onExtras}>
                Open
              </button>
            </Row>
          ) : null}
        </section>
        <section>
          <h3 className="st-h3">Inspa</h3>
          <Row title="Theme" line="Changes Inspa, never your app">
            <Segments
              label="Theme"
              value={theme}
              choices={[THEMES[1]!, THEMES[2]!, THEMES[0]!]}
              onChange={(t) => {
                setTheme(t);
                switchTheme(() => writeTheme(t));
              }}
            />
          </Row>
          <Row title="Open-source licenses" line="The software Inspa is built with">
            <button
              type="button"
              className="st-btn"
              onClick={() =>
                api.licenses().then(
                  (r) => setLicenses(r.packages),
                  (e) => setFailed(message(e)),
                )
              }
            >
              View
            </button>
          </Row>
        </section>
      </div>
    </Dialog>
  );
}
