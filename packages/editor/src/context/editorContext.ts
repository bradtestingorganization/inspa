/** Context from the chat: files a message can't carry, a chat or a sent picture kept for later, and naming a piece. */
import { attachToComposer } from "../composer/attach.js";
import { compose } from "../composer/compose.js";
import type { Mention } from "../composer/mentions.js";
import { useCommands, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { readContext, said, saveFiles, savedWords, useContextOf, type ContextCommands, type ContextItem, type ContextList } from "./context.js";

/** The open project's, read again when another design opens. */
export const useContextList = (): ContextList =>
  useContextOf(
    useCommands().context,
    useSession((s) => s.designs?.open),
  );

/** A saved piece in the @ list and as a chip on a message: its run is told to read it. */
export const contextMention = (i: ContextItem): Mention => ({ kind: "context", id: i.title, label: i.title });
export const mentionContext = (i: ContextItem) => void compose({ mentions: [contextMention(i)] });

/** What a message about saved files says, so its run reads them. */
export const askToUse = (saved: readonly ContextItem[]): string => `Use ${saved.map((i) => `"${i.title}"`).join(", ")} from the saved context.`;

/** Files given to the chat that a message can't carry (a PDF, a transcript): saved, and named in the message. */
export async function saveForMessage(cmd: ContextCommands, files: readonly File[]): Promise<void> {
  const { saved, failed } = await saveFiles(cmd, files);
  if (saved.length) {
    toast(savedWords(saved));
    attachToComposer(askToUse(saved));
  }
  if (failed) toast(failed);
}

/** What was said in a chat, for every design: a later one can build on it. */
export async function keepChat(cmd: ContextCommands, chat: string): Promise<void> {
  await cmd.add({ kind: "chat", chat, in: "project" }).then(
    (item) => toast(savedWords([item])),
    (e: unknown) => toast(said(e)),
  );
  await readContext(cmd);
}

/** A picture that was sent with one message, for the ones after it too. */
export async function keepPicture(cmd: ContextCommands, url: string, name: string | undefined): Promise<void> {
  try {
    const blob = await (await fetch(url)).blob();
    const { saved, failed } = await saveFiles(cmd, [new File([blob], name ?? `Reference picture.${blob.type.split("/")[1]}`, { type: blob.type })]);
    toast(saved.length ? savedWords(saved) : failed!);
  } catch (e) {
    toast(said(e));
  }
}
