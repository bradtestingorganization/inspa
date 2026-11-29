/**
 * Kit Select (#899): replaces native <select>s so the list looks like the rest of the UI in both
 * themes. Base UI gives the listbox semantics, arrow keys, Home/End, typeahead and Escape. Its chevron and the
 * chosen item's check are kit glyphs: stroke 1.5 on a 16-unit box, drawn at 16 px (POL-Feel "One icon set", #563).
 */
import { Select as BaseSelect } from "@base-ui/react/select";

export interface SelectOption<V extends string> {
  value: V;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: ReadonlyArray<SelectOption<V>>;
  "aria-label": string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function Select<V extends string>({ value, onValueChange, options, disabled, className, ...rest }: SelectProps<V>) {
  return (
    <BaseSelect.Root<V>
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      value={value}
      onValueChange={(v) => {
        if (v !== null) onValueChange(v);
      }}
      {...(disabled ? { disabled } : {})}
    >
      <BaseSelect.Trigger className={`ip-kit-select${className ? ` ${className}` : ""}`} aria-label={rest["aria-label"]} data-testid={rest["data-testid"]}>
        <BaseSelect.Value className="ip-kit-select-value" />
        <BaseSelect.Icon className="ip-kit-select-icon">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 6.5l3 3 3-3" />
          </svg>
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner className="ip-kit-positioner" alignItemWithTrigger={false} sideOffset={4}>
          <BaseSelect.Popup className="ip-kit-popup ip-kit-menu ip-kit-select-popup">
            <BaseSelect.List>
              {options.map((o) => (
                <BaseSelect.Item key={o.value} value={o.value} className="ip-kit-menu-item" {...(o.disabled ? { disabled: true } : {})}>
                  <BaseSelect.ItemText className="ip-kit-menu-label">{o.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator className="ip-kit-select-check" aria-hidden="true">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M4 8.5l2.5 2.5L12 5.5" />
                    </svg>
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
