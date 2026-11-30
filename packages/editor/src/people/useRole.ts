import { useSession } from "../stores.js";
import { roleOf, type Role } from "./roles.js";
import { useThreads } from "./threads.js";

/** Your role here: Cloud's word for you, or the host when no one is signed in (a local session). */
export function useRole(): Role {
  return useSession((s) => roleOf(s.you?.role));
}

/** Your name in comments: the room's, else git's, else "You". */
export function useYou(): string {
  const room = useSession((s) => s.you?.name);
  const local = useThreads((s) => s.you);
  return room ?? local;
}
