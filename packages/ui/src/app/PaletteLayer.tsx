import type { Command } from "../commands.js";
import { CommandPalette, type CommandPaletteProps } from "../CommandPalette.js";
import { useView, useViewApi } from "../stores/viewStore.js";

/**
 * The ⌘K omnibar (#270), while the view store has it open. Only this subscribes to the open menu, so opening the
 * palette renders the palette, not the editor (#15). Its commands, with the Find rows of every layer and token,
 * are built only while it is open.
 */
export function PaletteLayer({
  commands,
  onClosed,
  ...palette
}: Omit<CommandPaletteProps, "commands" | "onClose"> & {
  /** Builds everything the palette can run or find (`appCommands`); called only while it is open. */
  commands: () => Command[];
  /** The palette closed (Esc, a run, a click outside); the view store's menu is already closed. */
  onClosed: () => void;
}) {
  const open = useView((s) => s.menu === "palette");
  const { setMenu } = useViewApi().getState();
  if (!open) return null;
  return (
    <CommandPalette
      {...palette}
      commands={commands()}
      onClose={() => {
        setMenu(null);
        onClosed();
      }}
    />
  );
}
