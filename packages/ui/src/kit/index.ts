/**
 * The Inspa UI kit (#899): accessible primitives from Base UI (@base-ui/react, MIT), styled in
 * ../kit.css with tokens only. Prefer these over hand-rolled popovers and native selects.
 */
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from "./Button.js";
export { Field, type FieldProps } from "./Field.js";
export { Menu, ContextMenu, type MenuEntry, type MenuProps, type ContextMenuProps } from "./Menu.js";
export { Popover, type PopoverProps } from "./Popover.js";
export { Tooltip, TooltipProvider, type TooltipProps } from "./Tooltip.js";
export { IconButton, type IconButtonProps } from "./IconButton.js";
export { Select, type SelectOption, type SelectProps } from "./Select.js";
export { Dialog, type DialogProps } from "./Dialog.js";
export { Tabs, type TabItem, type TabsProps } from "./Tabs.js";
export { ToggleGroup, type ToggleOption, type ToggleGroupProps } from "./ToggleGroup.js";
export { Switch, type SwitchProps } from "./Switch.js";
export { Checkbox, type CheckboxProps } from "./Checkbox.js";
export { ScrollArea, type ScrollAreaProps } from "./ScrollArea.js";
export { Badge, type BadgeProps, type BadgeVariant } from "./Badge.js";
export { Kbd, type KbdProps } from "./Kbd.js";
export { Avatar, Avatars, initialsOf, type AvatarsProps, type Person, type PersonColor } from "./Avatars.js";
export { Progress, type ProgressProps } from "./Progress.js";
export { Chip, type ChipProps, type ChipVariant } from "./Chip.js";
export { Row, type RowIcon, type RowLevel, type RowProps } from "./Row.js";
export { Toast, ToastRegion, TOAST_DURATION, type ToastAction, type ToastProps, type ToastRegionProps, type ToastTone } from "./Toast.js";
export { followOmnibarLine, OMNIBAR_LINE_VAR, type OmnibarLine } from "./omnibarLine.js";
export {
  APPEARANCE_LABELS,
  APPEARANCES,
  applyStoredAppearance,
  CANVAS_TONES,
  getAppearance,
  getResolvedAppearance,
  onAppearanceChange,
  setAppearance,
  getCanvasTone,
  getResolvedTheme,
  getTheme,
  onThemeChange,
  setCanvasTone,
  setTheme,
  THEMES,
  type Appearance,
  type CanvasTone,
  type ResolvedAppearance,
  type ResolvedTheme,
  type Theme,
} from "./appearance.js";
