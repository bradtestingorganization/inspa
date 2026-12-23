/** Add a prototype to the app: where each part goes, and what happens with what only looks as if it works. */
import type { PrototypeDoc, PrototypePart } from "@inspa/protocol";
import { useEffect, useState } from "react";
import type { ComposerCommands } from "../composer/Composer.js";
import { Seg } from "../inspector/Seg.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDocApi, useSession } from "../stores.js";
import { useShow } from "./lookAt.js";
import { prototypes, type Prototype } from "./prototypes.js";
import "./prototypes.css";

const why = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

export function AddToApp({ proto, closing }: { proto: Prototype; closing: boolean }) {
  const { slug, doc } = proto;
  const { prototypes: cmd, prompt } = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const project = useSession((s) => s.project);
  const design = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name);
  const [plan, setPlan] = useState<{ parts: PrototypePart[]; pretend: PrototypeDoc["pretend"]; byAgent: boolean } | null>(null);
  const [now, setNow] = useState<readonly string[]>([]);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const docs = useDocApi();
  const show = useShow();
  const close = () => prototypes.setState({ adding: null });
  useEffect(() => {
    let live = true;
    cmd?.plan(slug).then(
      (p) => live && setPlan(p),
      (e: unknown) => live && setState({ busy: false, error: why(e, "Couldn't work out where it goes") }),
    );
    return () => {
      live = false;
    };
  }, [cmd, slug]);

  const waiting = proto.takes && proto.takes.length > 1 && !proto.picked;
  const some = !!plan?.parts.some((p) => !p.problem);
  const left = plan?.pretend.filter((p) => !now.includes(p.what)) ?? [];
  const ask = (text: string) => prompt?.({ text, target: { frameId: null, name: "" }, mode: "visual", x3: false, agent: "claude", mentions: [], images: [] });
  const add = async () => {
    if (!cmd || !plan) return;
    if (plan.byAgent) {
      close();
      return void ask(
        [
          `Add ${doc.title} to my app, from the prototype in inspa/drafts/${slug}/.`,
          ...plan.parts.map((p) => `- ${p.name}: ${p.where}`),
          ...plan.pretend.map((p) => (now.includes(p.what) ? `- Build for real: ${p.what}` : `- Leave for a developer, in a comment: ${p.what}`)),
          `Then delete ${[...new Set([slug, ...doc.steps.flatMap((s) => s.screen ?? [])])].map((s) => `inspa/drafts/${s}/`).join(" and ")}.`,
        ].join("\n"),
      );
    }
    setState({ busy: true, error: null });
    try {
      // What is built now is no longer pretend, so no developer is told of it.
      if (now.length) await cmd.save(slug, { ...doc, pretend: left });
      const { pages } = await cmd.add(slug);
      close();
      // The canvas goes to the first new page, as soon as it is there.
      const look = () => {
        const page = docs.getState().frames.find((f) => f.route === pages[0]?.route && !f.id.startsWith("proto:"));
        if (page) show([page]);
        return !!page || !pages.length;
      };
      if (!look()) {
        const off = docs.subscribe(() => look() && off());
      }
      if (now.length) ask(`In "${doc.title}", which is now in the app, build this for real: ${now.join("; ")}.`);
    } catch (e) {
      setState({ busy: false, error: why(e, "It wasn't added") });
    }
  };
  return (
    <Sheet
      size="md"
      title={`Add ${doc.title} to ${project || "your app"}`}
      subtitle="Check where each part goes. It becomes normal code in your app."
      onClose={close}
      closing={closing}
      testId="add-to-app"
      footer={
        <>
          <span className="ds-note" role={state.error ? "alert" : undefined} data-error={state.error ? "" : undefined}>
            {state.error ??
              (waiting
                ? "Pick one of its versions first."
                : plan?.byAgent
                  ? "This app switches its pages by hand, so Claude adds it. You can undo it."
                  : design
                    ? `Goes into ${design}. You can undo it.`
                    : "Starts a new design. You can undo it.")}
          </span>
          <button type="button" className="ip-kit-btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="ip-kit-btn ip-kit-btn--primary"
            data-testid="add-to-app-go"
            disabled={!some || waiting || state.busy}
            onClick={() => void add()}
          >
            {state.busy ? "Adding…" : "Add to app"}
          </button>
        </>
      }
    >
      <table className="pt-table" aria-busy={!plan && !state.error}>
        <thead>
          <tr>
            <th scope="col">Prototype</th>
            <th scope="col">In your app</th>
            <th scope="col">File</th>
          </tr>
        </thead>
        <tbody>
          {(plan?.parts ?? []).map((p) => (
            <tr key={`${p.name} ${p.file}`} data-testid="add-to-app-part" data-problem={p.problem ? "" : undefined}>
              <th scope="row">{p.name}</th>
              <td>{p.problem ?? p.where}</td>
              <td title={plan?.byAgent && p.isNew ? undefined : p.file}>
                {plan?.byAgent && p.isNew ? (
                  "Claude picks"
                ) : (
                  <code>
                    {p.file.split("/").pop()}
                    {p.isNew ? ", new" : ""}
                  </code>
                )}
              </td>
            </tr>
          ))}
          {!plan && !state.error && (
            <tr>
              <td colSpan={3} role="status">
                Working out where it goes…
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {!!plan?.pretend.length && (
        <section className="pt-pretend">
          <h3>Still pretend</h3>
          {plan.pretend.map((p) => (
            <div key={p.what}>
              <span>
                <b>{p.what}</b>
                {p.why && <span>{p.why}</span>}
              </span>
              <Seg
                label={p.what}
                testId="add-to-app-pretend"
                options={[
                  { id: "later", label: "Leave for a developer" },
                  { id: "now", label: "Build it now" },
                ]}
                value={now.includes(p.what) ? "now" : "later"}
                onChange={(v) => setNow((n) => (v === "now" ? [...n, p.what] : n.filter((x) => x !== p.what)))}
              />
            </div>
          ))}
        </section>
      )}
      {some && (
        <ul className="pt-checks">
          <Check>The prototype leaves the canvas, and its links become real ones</Check>
          {left.length > 0 && (
            <Check>{left.length === 1 ? "The pretend part is" : `The ${left.length} pretend parts are`} listed for the developer in the pull request</Check>
          )}
          {now.length > 0 && <Check>Claude starts on {now.length === 1 ? "the part" : `the ${now.length} parts`} to build once it is added</Check>}
        </ul>
      )}
    </Sheet>
  );
}

const Check = ({ children }: { children: React.ReactNode }) => (
  <li>
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.500 8.500l3 3 6-7" />
    </svg>
    <span>{children}</span>
  </li>
);
