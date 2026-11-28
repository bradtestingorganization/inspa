/**
 * Kit Tabs (#899): a tablist with arrow-key navigation (Home/End too), each tab owning a panel.
 */
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

export interface TabItem<V extends string> {
  value: V;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  tabs: ReadonlyArray<TabItem<V>>;
  "aria-label": string;
  className?: string;
}

export function Tabs<V extends string>({ value, onValueChange, tabs, className, ...rest }: TabsProps<V>) {
  return (
    <BaseTabs.Root className={`ip-kit-tabs${className ? ` ${className}` : ""}`} value={value} onValueChange={(v) => onValueChange(v as V)}>
      <BaseTabs.List className="ip-kit-tablist" aria-label={rest["aria-label"]}>
        {tabs.map((t) => (
          <BaseTabs.Tab key={t.value} value={t.value} className="ip-kit-tab" {...(t.disabled ? { disabled: true } : {})}>
            {t.label}
          </BaseTabs.Tab>
        ))}
      </BaseTabs.List>
      {tabs.map((t) => (
        <BaseTabs.Panel key={t.value} value={t.value} className="ip-kit-tabpanel">
          {t.content}
        </BaseTabs.Panel>
      ))}
    </BaseTabs.Root>
  );
}
