/**
 * Kit Dialog (#899): a modal sheet over a scrim. Base UI traps focus, closes on Escape and on a
 * click outside, marks the rest of the page inert and returns focus to what opened it.
 */
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { FormEvent, ReactNode, RefObject } from "react";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dialog's heading and accessible name. */
  title: ReactNode;
  /** Optional supporting text under the title (the dialog's accessible description). */
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Element to focus when it opens (default: the first tabbable one). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Makes the whole sheet a <form> (Enter in a field submits); the handler gets its submit event. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  "data-testid"?: string;
}

export function Dialog({ open, onOpenChange, title, description, children, className, initialFocus, onSubmit, ...rest }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="ip-kit-backdrop" />
        <BaseDialog.Popup
          className={`ip-kit-dialog${className ? ` ${className}` : ""}`}
          data-testid={rest["data-testid"]}
          {...(initialFocus ? { initialFocus } : {})}
          {...(onSubmit ? { render: <form onSubmit={onSubmit} /> } : {})}
        >
          <BaseDialog.Title className="ip-kit-dialog-title">{title}</BaseDialog.Title>
          {description && <BaseDialog.Description className="ip-kit-dialog-desc">{description}</BaseDialog.Description>}
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
