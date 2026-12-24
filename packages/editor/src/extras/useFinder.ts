/** A list that follows what is typed: at once the first time, then when the typing stops. */
import { useEffect, useRef, useState } from "react";

export function useFinder<T>(query: string, find: (q: string, signal: AbortSignal) => Promise<T[]>): { list: T[] | null; failed: string | null } {
  const [now, setNow] = useState<{ list: T[] | null; failed: string | null }>({ list: null, failed: null });
  const first = useRef(true);
  useEffect(() => {
    const abort = new AbortController();
    const wait = setTimeout(
      () => {
        first.current = false;
        setNow({ list: null, failed: null });
        find(query, abort.signal).then(
          (list) => abort.signal.aborted || setNow({ list, failed: null }),
          (e: unknown) => abort.signal.aborted || setNow({ list: [], failed: e instanceof Error ? e.message : String(e) }),
        );
      },
      first.current ? 0 : 350,
    );
    return () => {
      clearTimeout(wait);
      abort.abort();
    };
  }, [query, find]);
  return now;
}
