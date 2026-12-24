/**
 * What the Export button opens: every way to take the work out, the export while it is made, and where it went. Only
 * the pull request needs an account.
 */
import { useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import { OverlayContext } from "../overlay/selection.js";
import { useCommands, useDoc, useSession, useView, useViewApi, type ExportInfo } from "../stores.js";
import { inApp } from "../designs/model.js";
import { toast } from "../surfaces/toasts.js";
import { pictureTarget } from "./picture.js";
import { exportStore, runExport, startOver } from "./store.js";
import "./export.css";

const button = () => document.querySelector<HTMLElement>('[data-testid="editor-handoff"]');

export function ExportMenu() {
  const { exports: cmd, designs: designCmd, loadHandoff, handoffStatus, publishProject } = useCommands();
  const view = useViewApi();
  const state = useStore(exportStore);
  const ready = useSession((s) => s.handoff.ready);
  const available = useSession((s) => s.handoff.available);
  const design = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name);
  const direct = useSession((s) => !!s.designs?.original.direct);
  const into = useSession((s) => inApp(s.designs));
  const frames = useDoc((s) => s.frames);
  const overlay = useContext(OverlayContext);
  const [info, setInfo] = useState<ExportInfo | null>(null);
  const [engineers, setEngineers] = useState(false);
  const [canPublish, setCanPublish] = useState(false);
  const [asking, setAsking] = useState(false);
  const selected = useView((s) => s.focusedFrame ?? s.selected);
  const picture = pictureTarget({
    frames,
    element: overlay?.getState().selection[0],
    selected,
    camera: view.getState().camera,
    size: { width: window.innerWidth, height: window.innerHeight },
  });

  useEffect(() => {
    cmd?.info().then(setInfo, () => undefined);
    loadHandoff?.().then(
      (h) => setEngineers(!!h.engineers),
      () => undefined,
    );
    if (publishProject)
      handoffStatus?.().then(
        (s) => setCanPublish(!!s.publishAs),
        () => undefined,
      );
    return startOver;
  }, [cmd, loadHandoff, handoffStatus, publishProject]);

  // The row that was pressed is gone once the next screen shows: focus stays in the menu, so Esc and Tab go on.
  useEffect(() => {
    if (state.is !== "choose") document.querySelector<HTMLElement>(".ex-menu")?.focus();
  }, [state.is]);

  if (!cmd) return <p className="ds-quiet">Exports aren't ready yet.</p>;
  const run = (doing: string, work: Parameters<typeof runExport>[1]) => {
    setAsking(false);
    void runExport(doing, work, () => view.getState().popover === "export", cmd.show);
  };

  if (state.is === "busy")
    return (
      <div className="ex-state" role="status" data-testid="export-busy">
        <i className="ex-spin" aria-hidden="true" />
        <b>{state.doing}…</b>
        <p className="ds-quiet">You can close this. It keeps going.</p>
      </div>
    );

  if (state.is === "done") {
    const { name, path } = state.saved;
    return (
      <div className="ex-state" data-testid="export-done">
        <i className="ex-ok" aria-hidden="true">
          <Icon d="M3.5 8.5l3 3 6-7" />
        </i>
        <div role="status">
          <b>{name} is saved</b>
          <p className="ds-quiet">{path ? path : "It's with your browser's downloads."}</p>
        </div>
        <div className="ex-acts">
          <button type="button" className="ip-kit-btn" onClick={startOver} data-testid="export-again">
            Export something else
          </button>
          {path ? (
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--primary"
              onClick={() => void cmd.show(path).catch(() => toast("That folder didn't open"))}
              data-testid="export-show"
            >
              Show in folder
            </button>
          ) : (
            <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => view.getState().open(null)}>
              Done
            </button>
          )}
        </div>
      </div>
    );
  }

  if (asking) {
    const submit = (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const into = String(new FormData(e.currentTarget).get("folder")).trim();
      if (into) run("Copying the code", () => cmd.folder(into));
    };
    return (
      <form className="ex-form" onSubmit={submit}>
        <label>
          <b>Where should the code go?</b>
          {/* biome-ignore lint/a11y/noAutofocus: the row was just pressed */}
          <input className="ds-in" name="folder" defaultValue={info?.downloads} spellCheck={false} autoFocus data-testid="export-into" />
        </label>
        <p className="ds-quiet">Inspa makes a new folder there{info ? ` called ${info.name}` : ""}.</p>
        <div className="ex-acts">
          <button type="button" className="ip-kit-btn" onClick={() => setAsking(false)}>
            Back
          </button>
          <button type="submit" className="ip-kit-btn ip-kit-btn--primary" data-testid="export-into-save">
            Save
          </button>
        </div>
      </form>
    );
  }

  const toFolder = async () => {
    if (!cmd.pickFolder) return setAsking(true);
    const picked = await cmd.pickFolder().catch(() => undefined);
    // No answer from the computer's own dialog: ask here.
    if (picked === undefined) return setAsking(true);
    if (picked) run("Copying the code", () => cmd.folder(picked));
  };
  const openPr = () => {
    // Focus comes back to the button when the form closes.
    button()?.focus();
    view.getState().openSheet("handoff");
  };
  const openPutIn = () => {
    button()?.focus();
    view.getState().openSheet("put-in");
  };
  const changes = ready === 1 ? "your change" : `your ${ready} changes`;
  const withChanges = ready ? ` with ${changes}` : "";
  const none = design ? "There are no changes in this design yet." : "There are no changes yet. This is your original app.";
  // In a design it is the first step of the pull request.
  const publish = canPublish && !engineers && !design;
  const take = (scale: 1 | 2) => picture && run(`Taking a picture of ${picture.of}`, () => cmd.picture({ ...picture, scale }));
  return (
    <>
      <div className="ds-head">
        <b>Export</b>
      </div>
      {state.error ? (
        <p className="ex-error" role="alert">
          {state.error}
        </p>
      ) : null}
      {design && designCmd ? (
        <Row icon="M8 2v7.5M5 6.500l3 3 3-3M2.5 10.500v3h11v-3" name={`Put it in ${into}`} off={ready ? null : none} onPick={openPutIn} testId="export-put-in">
          {`Write ${changes} into your own files. You can undo it.`}
        </Row>
      ) : null}
      {publish ? (
        <Row
          icon="M4.5 11.5a2.75 2.75 0 01-.3-5.5 4 4 0 017.7.7 2.45 2.45 0 01-.4 4.800M8 13.500V8M6 10l2-2 2 2"
          name="Put this project on GitHub"
          off={null}
          onPick={openPr}
          testId="export-publish"
        >
          It is only on this computer. On GitHub, your team can see it and get pull requests.
        </Row>
      ) : null}
      {publish && direct ? null : (
        <Row
          icon="M4.5 5.5v5M4.5 5.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM4.5 13.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM11.5 10.5V7a2 2 0 00-2-2H8M11.5 13.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM9.5 3L7.5 5l2 2"
          name={engineers ? "Send to your engineers" : "Create a pull request"}
          off={!ready ? none : !loadHandoff || !available ? "This project isn't ready for a pull request yet." : null}
          onPick={openPr}
          testId="export-pr"
        >
          {engineers ? `Send ${changes} to them on GitHub.` : `Send ${changes} to your team on GitHub to review.`}
        </Row>
      )}
      <div className="ex-row" data-off={picture ? undefined : ""} data-testid="export-picture">
        <Icon d="M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 2.5M10.5 6.5h.01" />
        <span>
          <b>{picture ? `Picture of ${picture.of}` : "Picture of a page"}</b>
          <span className="ex-why">
            {picture
              ? "An image for slides or a message. 2x is sharper."
              : frames.length
                ? "Your app is still starting."
                : "There are no pages to take a picture of yet."}
          </span>
        </span>
        {picture ? (
          <span className="ex-sizes" role="group" aria-label={`Picture of ${picture.of}`}>
            <button type="button" className="ip-kit-btn ip-kit-btn--sm" aria-label="Save at 1x" onClick={() => take(1)} data-testid="export-picture-1x">
              1x
            </button>
            <button type="button" className="ip-kit-btn ip-kit-btn--sm" aria-label="Save at 2x" onClick={() => take(2)} data-testid="export-picture-2x">
              2x
            </button>
          </span>
        ) : null}
      </div>
      <Row
        icon="M4 1.5h5l3.5 3.5v9.5H4zM8 6v4M6 8h4M6 12h4"
        name="The changes as a patch file"
        // A project Inspa started keeps its changes when a design is made from it, though none is waiting to be sent.
        off={ready || info?.changed ? null : none}
        onPick={() => run("Writing the patch", cmd.patch)}
        testId="export-patch"
      >
        A small file a developer can add to their own copy.
      </Row>
      <Row
        icon="M2.5 4.5h11v9h-11zM2.5 4.5l1.5-2h8l1.5 2M8 4.5V9M6 7.5L8 9.5l2-2"
        name="The code as a zip"
        off={null}
        onPick={() => run("Packing the code", cmd.zip)}
        testId="export-zip"
      >
        {`The whole project${withChanges}, in one file.`}
      </Row>
      <Row icon="M2 4h4l1.5 1.5H14v7H2z" name="The code in a folder" off={null} onPick={() => void toFolder()} testId="export-folder">
        The same, in a place you pick.
      </Row>
      <p className="ds-quiet ex-note">Passwords, keys and installed packages are never in the code you export.</p>
    </>
  );
}

function Row({
  icon,
  name,
  off,
  onPick,
  testId,
  children,
}: {
  icon: string;
  name: string;
  off: string | null;
  onPick: () => void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ex-row"
      aria-disabled={off ? true : undefined}
      data-off={off ? "" : undefined}
      onClick={off ? undefined : onPick}
      data-testid={testId}
    >
      <Icon d={icon} />
      <span>
        <b>{name}</b>
        <span className="ex-why">{off ?? children}</span>
      </span>
    </button>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
