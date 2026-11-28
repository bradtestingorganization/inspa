import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InspaApi } from "../api.js";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { LeftTab } from "../shell/LeftPanel.js";
import { registerTokenFallbacks, themedTokens, type Token } from "../tokens.js";
import { CLEAR_TOKEN_USAGE, type TokenUsage, tokenUsageMessage, usageFromMessage } from "../tokenUsage.js";
import type { MessageHandlers } from "./dispatch.js";
import { editToken, wireTokenEdits } from "../tokenEdits.js";

/**
 * Design tokens: loading them (themed when a theme is forced), "Where used" on the canvas (#356),
 * and editing, renaming and adding them from the Tokens tab (#423, #454, #494).
 */
export function useTokens({
  api,
  send,
  canvasUrl,
  refreshSession,
  forcedProps,
  showLeft,
  themes,
}: {
  api: InspaApi;
  send: (msg: UiToOverlayMessage) => void;
  /** What the canvas shows: another page looks the "Where used" token up again. */
  canvasUrl: string | null | undefined;
  refreshSession: () => Promise<void>;
  /** The forced theme's property values (#289), or null. */
  forcedProps: Record<string, string> | null;
  showLeft: (t: LeftTab) => void;
  /** Themes (#289): token edits per mode preview with that mode's theme forced on the canvas. */
  themes?: { themes: string[]; themeRef: { current: string | null }; forceTheme: (t: string | null) => void };
}) {
  /** Library (#338): the token the Tokens list scrolls to (`n` bumps on every jump). */
  const [tokenFocus, setTokenFocus] = useState<{ name: string; n: number } | null>(null);
  // Tokens "Where used" (#356): the token whose uses the canvas outlines, and the overlay's count.
  const whereUsedRef = useRef<Token | null>(null);
  const [tokenUsage, setTokenUsage] = useState<TokenUsage | null>(null);
  const whereUsed = useCallback(
    (t: Token | null) => {
      whereUsedRef.current = t;
      setTokenUsage(null);
      send(t ? tokenUsageMessage(t) : CLEAR_TOKEN_USAGE);
    },
    [send],
  );
  // Select all: the matches become one multi-selection, through the overlay's usual inspa:select.
  const selectTokenUses = useCallback((t: Token) => send(tokenUsageMessage(t, true)), [send]);
  const loadTokenRefs = useMemo(() => (api.getTokenRefs ? (name: string) => api.getTokenRefs!(name) : undefined), [api]);
  // Another page on the canvas: look the token up again there.
  useEffect(() => {
    const t = whereUsedRef.current;
    if (!t) return;
    setTokenUsage(null);
    const id = setTimeout(() => send(tokenUsageMessage(t)), 300);
    return () => clearTimeout(id);
  }, [canvasUrl, send]);
  // Make token (#409) bumps `tokensRev`, so the Components tab and the Inspector reload the tokens.
  const [tokensRev, setTokensRev] = useState(0);
  const loadTokens = useMemo(
    () =>
      api.getTokens
        ? () =>
            api.getTokens!().then((r) => {
              registerTokenFallbacks(r.tokens); // Tailwind's scale (#732): var(--spacing-6, 24px)
              return r;
            })
        : () => Promise.reject(new Error("this server has no /api/tokens")),
    [api, tokensRev],
  );
  // Edit a token's value (#423): live preview on the page's :root, Keep writes the tokens file.
  const previewToken = useCallback(
    (name: string, value: string | null) => send({ type: "inspa:token-preview", version: PROTOCOL_VERSION, name, value }),
    [send],
  );
  // Per mode (competitor audit #5): every surface writes through tokenEdits.ts, wired here once.
  const afterTokenEdit = useCallback(() => {
    setTokensRev((n) => n + 1);
    void refreshSession();
  }, [refreshSession]);
  const themesRef = useRef(themes);
  themesRef.current = themes;
  const hasThemes = !!themes;
  useEffect(
    () =>
      wireTokenEdits({
        api,
        after: afterTokenEdit,
        preview: previewToken,
        ...(hasThemes
          ? { forceTheme: (t: string | null) => themesRef.current?.forceTheme(t), theme: () => themesRef.current?.themeRef.current ?? null }
          : {}),
      }),
    [api, afterTokenEdit, previewToken, hasThemes],
  );
  const themeList = themes?.themes;
  useEffect(() => {
    wireTokenEdits({ themes: themeList ?? [] });
  }, [themeList]);
  const keepToken = useMemo(
    () =>
      api.setTokenValue
        ? async (t: Token, value: string, mode?: string) => {
            await editToken(mode ? { name: t.name, value, mode } : { name: t.name, value }, api);
          }
        : undefined,
    [api],
  );
  // Rename a token (#454): dry run, then definition + every reference as one step.
  const planTokenRename = useMemo(() => (api.planTokenRename ? (from: string, to: string) => api.planTokenRename!(from, to) : undefined), [api]);
  const renameToken = useMemo(
    () =>
      api.renameToken
        ? async (from: string, to: string) => {
            await api.renameToken!(from, to);
            setTokensRev((n) => n + 1);
            void refreshSession();
          }
        : undefined,
    [api, refreshSession],
  );
  // New token (#494): the Tokens tab's + New token → Keep; the reload puts it in the Inspector and @ mentions.
  const addToken = useMemo(
    () =>
      api.addToken
        ? async (token: { name: string; value: string; kind?: string }) => {
            await api.addToken!(token);
            setTokensRev((n) => n + 1);
            void refreshSession();
          }
        : undefined,
    [api, refreshSession],
  );
  const inspectorTokens = useMemo(
    () => (forcedProps ? () => loadTokens().then((r) => ({ ...r, tokens: themedTokens(r.tokens, forcedProps) })) : loadTokens),
    [loadTokens, forcedProps],
  );
  const onMessage = {
    "inspa:token-usage-result": (msg) => {
      // Tokens "Where used" (#356): only the token still being looked up.
      if (msg.name === whereUsedRef.current?.name) setTokenUsage(usageFromMessage(msg));
    },
  } satisfies MessageHandlers;
  const commands = {
    // Find (#1357): a token picked in the omnibar opens in the Tokens list.
    showToken: (name) => {
      showLeft("components");
      setTokenFocus((cur) => ({ name, n: (cur?.n ?? 0) + 1 }));
    },
  } satisfies Partial<AppCommandContext>;
  return {
    tokenFocus, setTokenFocus, tokenUsage, whereUsed, selectTokenUses, loadTokenRefs, setTokensRev, loadTokens,
    previewToken, keepToken, planTokenRename, renameToken, addToken, inspectorTokens, onMessage, commands,
  };
}
