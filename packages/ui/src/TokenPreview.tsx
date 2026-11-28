import type { Token } from "./tokens.js";
import { pxLabel, SPACING_CAP_PX, tokenPreview } from "./tokenPreviewModel.js";

/**
 * A token drawn as what it is (#750): a bar for spacing, a rounded square for radius, "Ag" for type,
 * a little card for a shadow. Colour tokens keep the panel's swatch; durations and easings stay text.
 * `var(--x)` values resolve through `tokens`.
 */
export function TokenPreview({ token, tokens }: { token: Token; tokens: readonly Token[] }) {
  const m = tokenPreview(token, tokens);
  switch (m.kind) {
    case "none":
    case "text":
      return null;
    case "color":
      return <span className="ip-swatch" data-testid="token-preview" data-preview="color" aria-hidden="true" style={{ background: m.value }} />;
    case "spacing": {
      const label = m.capped ? `${pxLabel(m.px)} (bar capped at ${SPACING_CAP_PX}px)` : pxLabel(m.px);
      return (
        <span className="ip-token-preview ip-token-preview--spacing" data-testid="token-preview" data-preview="spacing" title={label}>
          <span className="ip-token-bar" data-capped={m.capped ? "" : undefined} aria-hidden="true" style={{ width: `${m.width}px` }} />
          {(m.capped || m.value !== pxLabel(m.px)) && <span className="ip-token-preview-px">{pxLabel(m.px)}</span>}
        </span>
      );
    }
    case "radius":
      return (
        <span
          className="ip-token-preview ip-token-radius"
          data-testid="token-preview"
          data-preview="radius"
          aria-hidden="true"
          style={{ borderRadius: m.value }}
        />
      );
    case "font-size":
      return (
        <span
          className="ip-token-preview ip-token-specimen"
          data-testid="token-preview"
          data-preview="font-size"
          aria-hidden="true"
          title={m.capped ? `Drawn smaller than ${m.value}` : undefined}
          style={{ fontSize: m.size }}
        >
          Ag
        </span>
      );
    case "font-weight":
      return (
        <span className="ip-token-preview ip-token-specimen" data-testid="token-preview" data-preview="font-weight" aria-hidden="true" style={{ fontWeight: m.value }}>
          Ag
        </span>
      );
    case "font-family":
      return (
        <span className="ip-token-preview ip-token-specimen" data-testid="token-preview" data-preview="font-family" aria-hidden="true" style={{ fontFamily: m.value }}>
          Ag
        </span>
      );
    case "shadow":
      return (
        <span className="ip-token-preview ip-token-shadow" data-testid="token-preview" data-preview="shadow" aria-hidden="true" style={{ boxShadow: m.value }} />
      );
  }
}
