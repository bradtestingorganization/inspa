/** The window where one of many is picked: a list with a search on the left, and the picked one on the right. */
import { useEffect, useId, useRef, type ReactNode } from "react";
import "./stage.css";

export function PickDialog({
  title,
  line,
  busy,
  onClose,
  testId,
  list,
  children,
}: {
  title: string;
  line: string;
  /** Something is being written: it can't be closed. */
  busy: boolean;
  onClose: () => void;
  testId: string;
  list: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current;
    const from = document.activeElement;
    el?.showModal();
    return () => {
      el?.close();
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="ed-add"
      aria-labelledby={id}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.target === ref.current && !busy && onClose()}
    >
      <div className="ed-add-in">
        <div className="ed-add-list">
          <h2 id={id}>{title}</h2>
          <p>{line}</p>
          {list}
        </div>
        <div className="ed-add-one">{children}</div>
      </div>
    </dialog>
  );
}
