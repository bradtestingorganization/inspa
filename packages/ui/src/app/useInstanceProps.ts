import { useEffect, useMemo, useState } from "react";
import { ApiError, type InspaApi, parseDiffs, type PropValue, type SessionInfo } from "../api.js";
import type { CatalogDetail } from "../components.js";
import type { EditScope, Selection } from "../protocol.js";
import type { EditLanding } from "./types.js";

/**
 * Instance props (#212) and Link to screen (#437): set a prop on the selected call site or link
 * the selected element, no agent; and, for the component scope, the component's usages.
 */
export function useInstanceProps({
  api,
  selection,
  shared,
  multiOn,
  scope,
  pending,
  session,
  routeField,
  loadComponent,
  landing: { setEdit, setAnchor, setUndoable, setUndoNote, setChain, setHistoryNote, refreshSession },
}: {
  api: InspaApi;
  selection: Selection | null;
  /** The selection when it is an instance of a shared component (it has a call site). */
  shared: Selection | null;
  multiOn: boolean;
  scope: EditScope;
  /** An edit is running. */
  pending: boolean;
  session: SessionInfo | null;
  routeField: () => { route?: string };
  loadComponent: (id: string) => Promise<CatalogDetail>;
  landing: EditLanding;
}) {
  // Instance props (#212): set a prop on the selected call site, no agent; or, for the component
  // scope, list its usages and offer the isolated view.
  const [propsVersion, setPropsVersion] = useState(0);
  const readProps = useMemo(() => (api.readProps ? (src: string) => api.readProps!(src) : null), [api]);
  const setProp = async (name: string, value: PropValue, expect: string | null): Promise<boolean> => {
    const site = shared?.usage;
    if (!api.editProp || pending || !site) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: `Setting ${name}…` });
    try {
      const res = await api.editProp({ src: site, name, value, expect, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      if (reason === "unchanged") setEdit({ kind: "idle" });
      else setEdit({ kind: "error", message: `Couldn't set ${name}: ${message}`, ...(reason ? { reason } : {}) });
      return false;
    } finally {
      setPropsVersion((v) => v + 1);
    }
  };
  // Link to screen (#437): on a prototype screen, link the selected element to another one.
  const linkTo = async (href: string): Promise<boolean> => {
    const src = selection?.src;
    if (!api.linkElement || pending || !src) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: `Linking to ${href}…` });
    try {
      const res = await api.linkElement({ src, href, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      setEdit({ kind: "error", message: `Couldn't link: ${message}`, ...(reason ? { reason } : {}) });
      return false;
    }
  };
  const [usageDetail, setUsageDetail] = useState<{ name: string; detail: CatalogDetail } | null>(null);
  const usagesFor = !multiOn && shared?.usage && scope === "component" && api.getComponent ? shared.component : null;
  useEffect(() => {
    if (!usagesFor) return;
    let live = true;
    loadComponent(usagesFor).then(
      (detail) => live && setUsageDetail({ name: usagesFor, detail }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [usagesFor, loadComponent, session?.cur]);
  return { propsVersion, readProps, setProp, linkTo, usageDetail, usagesFor };
}
