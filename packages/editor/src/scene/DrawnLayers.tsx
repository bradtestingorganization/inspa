/**
 * The drawn layers in the Layers panel: the canvas scene as a tree above the screen's own layers. A click picks one, ⇧ adds
 * (or takes it out), through the same setter the marquee uses (`pickMany`), so frames and layers are picked together.
 */
import { useEffect, useState } from "react";
import { useView, useViewApi } from "../stores.js";
import { canvasScene } from "./canvasScene.js";
import { refOf } from "./CanvasDraw.js";
import { readScene } from "./yscene.js";

export function DrawnLayers() {
  const view = useViewApi();
  const { doc } = canvasScene();
  const [scene, setScene] = useState(() => readScene(doc));
  const picked = useView((s) => s.drawSelection);
  useEffect(() => {
    const sync = () => setScene(readScene(doc));
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc]);

  const rows: { id: string; depth: number }[] = [];
  const walk = (parent: string, depth: number) => {
    // Topmost first, like the Layers panel.
    for (const id of [...(scene.children[parent] ?? [])].reverse()) {
      if (!scene.layers[id]) continue;
      rows.push({ id, depth });
      walk(id, depth + 1);
    }
  };
  walk("", 0);
  if (!rows.length) return null;

  const pick = (id: string, add: boolean) => {
    const s = view.getState();
    const on = s.drawSelection.some((r) => r.id === id);
    const next = add ? (on ? s.drawSelection.filter((r) => r.id !== id) : [...s.drawSelection, refOf(scene.layers[id]!)]) : [refOf(scene.layers[id]!)];
    s.pickMany(add ? s.selection : [], next);
  };

  return (
    <div className="v-list v-tree ed-drawn-layers" role="tree" aria-label="Drawn layers" aria-multiselectable="true" data-testid="layers-drawn">
      {rows.map(({ id, depth }) => {
        const l = scene.layers[id]!;
        const on = picked.some((r) => r.id === id);
        return (
          <div
            key={id}
            className={`v-li${on ? " v-li--sel" : ""}`}
            role="treeitem"
            aria-selected={on}
            aria-level={depth + 1}
            tabIndex={0}
            data-testid="layers-drawn-row"
            data-layer-id={id}
            data-kind={l.kind}
            style={{ ["--v-depth" as string]: depth }}
            onClick={(e) => pick(id, e.shiftKey)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pick(id, e.shiftKey);
              }
            }}
          >
            <span className="v-tw" aria-hidden="true" />
            <span className="v-kind" aria-hidden="true" />
            <span className="ed-pan-name">{l.name || l.kind}</span>
          </div>
        );
      })}
    </div>
  );
}
