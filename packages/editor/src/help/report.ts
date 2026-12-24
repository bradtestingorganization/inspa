/** A problem report: the exact words that are sent, and where they go. Nothing leaves the computer before the person asks. */

const REPO = "bradtestingorganization/inspa";
/** GitHub refuses a longer address, and the report travels in one. */
const MAX_URL = 7500;

export interface Report {
  /** What the person wrote. */
  message: string;
  /** Lines about Inspa and the computer; null: left out. */
  about: string | null;
  /** What the app printed; null: left out. */
  printed: string | null;
}

/** Someone's home folder has their name in it. */
export const withoutHome = (text: string): string => text.replace(/(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/\s:'")]+/g, "~");

export const reportTitle = (message: string): string => {
  const first = message.trim().split(/\r?\n/)[0]!.trim();
  return first.length > 80 ? `${first.slice(0, 79).trimEnd()}…` : first;
};

const body = ({ message, about, printed }: Report): string =>
  [message.trim(), about && `About this computer:\n${about}`, printed && `What the app printed:\n\n${printed.replace(/^/gm, "    ")}`]
    .filter(Boolean)
    .join("\n\n");

const address = (message: string, text: string) =>
  `https://github.com/${REPO}/issues/new?title=${encodeURIComponent(reportTitle(message))}&body=${encodeURIComponent(text)}`;

/** The report as it is sent: what the app printed is cut from its start, and then the message from its end, until it fits. */
export function reportText(r: Report): string {
  let printed = r.printed;
  while (printed && address(r.message, body({ ...r, printed })).length > MAX_URL) printed = printed.split("\n").slice(1).join("\n") || null;
  let message = r.message;
  while (address(r.message, body({ ...r, message, printed })).length > MAX_URL) message = `${[...message].slice(0, -100).join("").trimEnd()}…`;
  return body({ ...r, message, printed });
}

export const reportUrl = (r: Report): string => address(r.message, reportText(r));

/** Whether anyone can open the page reports go to: not when it is private or gone. An answer that says neither counts as yes. */
export async function takesReports(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<boolean> {
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${REPO}`, {
      signal: AbortSignal.timeout(2500),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    return res.status !== 404 && res.status !== 410 && (!res.ok || ((await res.json()) as { has_issues?: boolean }).has_issues !== false);
  } catch {
    return true;
  }
}
