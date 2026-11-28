/** "Settings" (#524) is built by `useSettingsSheet` (Settings.tsx); App passes the ready command. */
import type { Command } from "../commands.js";

export const settingsCommands = (ctx: { settingsCommand: Command }): Command[] => [ctx.settingsCommand];
