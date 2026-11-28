import { type Dispatch, type DragEvent as ReactDragEvent, type SetStateAction, useEffect, useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import {
  ASSET_TYPES,
  assetProblem,
  folderLabel,
  readAssetFile,
  uploadRequest,
  useHerePrompt,
  type AssetsFolderInfo,
  type DroppedAsset,
} from "../assets.js";
import type { PromptImage } from "../images.js";
import type { MultiEditSelection } from "../protocol.js";
import type { ThreadSelection } from "../threadModel.js";
import type { MessageHandlers } from "./dispatch.js";

/**
 * Asset drop (#296, #314): a file dropped on the canvas (or picked) waits in a sheet for
 * "Add to <folder>" or "Use here".
 */
export function useAssets({
  api,
  pending,
  target,
  prompt,
  setPrompt,
  runEdit,
  refreshSession,
  setUndoable,
  setUndoNote,
}: {
  api: InspaApi;
  /** An edit is running. */
  pending: boolean;
  /** What "Use here" edits: the selection's edit target, or null. */
  target: MultiEditSelection | null;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  runEdit: (editSel: MultiEditSelection | ThreadSelection, text: string, replaces?: string, images?: PromptImage[], asset?: DroppedAsset) => Promise<boolean>;
  refreshSession: () => Promise<void>;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
}) {
  /** Asset drop (#296): the file dropped on the canvas (or picked), waiting for Add / Use here. */
  const [dropped, setDropped] = useState<DroppedAsset | null>(null);
  const [assetFolder, setAssetFolder] = useState<AssetsFolderInfo | null>(null);
  const [assetNote, setAssetNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [assetBusy, setAssetBusy] = useState(false);
  /** A file drag is over the window: the canvas shows a drop zone above the app's frame. */
  const [fileDrag, setFileDrag] = useState(false);
  /** A file the overlay caught in the app before the drop zone was up (#314); set below. */
  const takeAssetRef = useRef<(files: File[]) => Promise<void>>(async () => {});
  const assetPickRef = useRef<HTMLInputElement>(null);
  /** Asset drop (#296): take the first dropped/picked file, check it, and offer Add / Use here. */
  const takeAsset = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    const problem = assetProblem(file);
    if (problem) {
      setDropped(null);
      setAssetNote({ text: problem, error: true });
      return;
    }
    setAssetNote(null);
    try {
      setDropped(await readAssetFile(file));
    } catch (err) {
      setAssetNote({ text: err instanceof Error ? err.message : String(err), error: true });
      return;
    }
    if (api.getAssetsFolder) {
      api.getAssetsFolder().then(setAssetFolder, (err: unknown) =>
        setAssetNote({ text: err instanceof Error ? err.message : String(err), error: true }),
      );
    }
  };
  // Only where the canvas drop zone would take it (an API that can add assets).
  takeAssetRef.current = (files) => (api.addAsset ? takeAsset(files) : Promise.resolve());
  const addDroppedAsset = async () => {
    if (!dropped || !api.addAsset || assetBusy || pending) return;
    setAssetBusy(true);
    try {
      const { path } = await api.addAsset(uploadRequest(dropped));
      setDropped(null);
      setAssetNote({ text: `Added ${path}` });
      void refreshSession();
    } catch (err) {
      setAssetNote({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally {
      setAssetBusy(false);
    }
  };
  const useDroppedAsset = async () => {
    if (!dropped || !target || pending || assetBusy) return;
    const asset = dropped;
    setUndoable(false);
    setUndoNote(null);
    setAssetNote(null);
    setDropped(null);
    const text = useHerePrompt(asset.name, prompt);
    if (await runEdit(target, text, undefined, [], asset)) setPrompt("");
    else setDropped(asset);
  };
  useEffect(() => {
    const hasFiles = (ev: DragEvent) => Array.from(ev.dataTransfer?.types ?? []).includes("Files");
    const enter = (ev: DragEvent) => {
      if (hasFiles(ev)) setFileDrag(true);
    };
    const leave = (ev: DragEvent) => {
      if (!ev.relatedTarget) setFileDrag(false);
    };
    const end = () => setFileDrag(false);
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", end);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", end);
      window.removeEventListener("dragend", end);
    };
  }, []);
  const onCanvasDrop = (ev: ReactDragEvent<HTMLElement>) => {
    ev.preventDefault();
    setFileDrag(false);
    void takeAsset(Array.from(ev.dataTransfer?.files ?? []));
  };
  /** Asset drop (#296): the dropped file with "Add to <folder>" and "Use here". */
  const assetSheet = (
    <>
      <input
        ref={assetPickRef}
        type="file"
        hidden
        accept={ASSET_TYPES.join(",")}
        data-testid="asset-picker"
        onChange={(ev) => {
          void takeAsset(Array.from(ev.target.files ?? []));
          ev.target.value = "";
        }}
      />
      {(dropped || assetNote) && (
        <div className="ip-asset-sheet" data-testid="asset-drop" role="group" aria-label="Dropped asset">
          {dropped && (
            <>
              <img className="ip-asset-preview" src={dropped.src} alt="" />
              <div className="ip-asset-info">
                <strong data-testid="asset-name">{dropped.name}</strong>
                <span className="ip-muted" data-testid="asset-folder">
                  {assetFolder ? `Goes in ${folderLabel(assetFolder)}` : "Finding your assets folder…"}
                </span>
              </div>
              <button
                type="button"
                data-testid="asset-add"
                onClick={() => void addDroppedAsset()}
                disabled={assetBusy || pending}
                title="Add the file to your app without changing any code"
              >
                {`Add to ${assetFolder?.folder ?? "assets"}`}
              </button>
              <button
                type="button"
                data-testid="asset-use"
                onClick={() => void useDroppedAsset()}
                disabled={!target || assetBusy || pending}
                title={target ? "Add the file and have your agent use it on the selection (your prompt, if you typed one, goes with it)" : "Select an element first"}
              >
                Use here
              </button>
              <button
                type="button"
                className="ip-link-btn"
                onClick={() => {
                  setDropped(null);
                  setAssetNote(null);
                }}
                disabled={assetBusy}
              >
                Cancel
              </button>
            </>
          )}
          {assetNote && (
            <span className={assetNote.error ? "ip-attach-note" : "ip-muted"} role={assetNote.error ? "alert" : "status"} data-testid="asset-note">
              {assetNote.text}
            </span>
          )}
          {!dropped && assetNote && (
            <button type="button" className="ip-link-btn" aria-label="Dismiss" onClick={() => setAssetNote(null)}>
              ×
            </button>
          )}
        </div>
      )}
    </>
  );
  /** From any canvas frame, whichever is active: a file drag that entered straight over a frame only reached the app (#314). */
  const onAnyFrameMessage = {
    "inspa:file-drag": () => {
      setFileDrag(true);
    },
    "inspa:file-drop": (msg) => {
      setFileDrag(false);
      if (msg.file instanceof File) void takeAssetRef.current([msg.file]);
    },
  } satisfies MessageHandlers;
  return { fileDrag, onCanvasDrop, assetPickRef, assetSheet, onAnyFrameMessage };
}
