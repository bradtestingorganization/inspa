/**
 * The launcher's first screen (#1465): open a project folder that is already on this computer.
 * In the desktop app the button opens the system's folder dialog; in a browser, which cannot hand a page a
 * folder's path, the path is typed or pasted.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { EmptyState } from "../../../EmptyState.js";
import { FAILURE_ID, useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";
import "./open-folder.css";

function OpenFolder() {
  const { open, failure, pickFolder } = useLauncher();
  const [path, setPath] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const failed = failure !== null && failure.path === path.trim();

  // A folder that would not open: back to the field, so it can be corrected right away. One that opens on the
  // address its app runs on (#1423) leaves focus on the address field the shell shows under the message.
  useEffect(() => {
    if (failure && !failure.askUrl) field.current?.focus();
  }, [failure]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) open(path.trim());
    else field.current?.focus();
  };
  const pick = async () => {
    const folder = await pickFolder!();
    if (folder) open(folder);
  };

  return (
    <EmptyState
      className="ipl-open"
      data-testid="launcher-open"
      icon="empty"
      title="Open a project"
      line="Choose the folder of your web app on this computer."
      action={
        pickFolder ? (
          <button type="button" className="ip-submit" autoFocus onClick={() => void pick()}>
            Open a folder
          </button>
        ) : (
          <form className="ipl-open-form" onSubmit={submit} noValidate>
            <label className="ip-t-label" htmlFor="ipl-open-path">
              Folder path
            </label>
            <div className="ipl-open-row">
              <input
                ref={field}
                id="ipl-open-path"
                className="ip-input ipl-open-path"
                type="text"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="/Users/you/projects/my-app"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                autoFocus
                aria-invalid={failed || undefined}
                aria-describedby={failed ? FAILURE_ID : undefined}
              />
              <button type="submit" className="ip-submit">
                Open a folder
              </button>
            </div>
          </form>
        )
      }
    />
  );
}

export const screen: LauncherScreen = { id: "open-folder", order: 10, Component: OpenFolder };
