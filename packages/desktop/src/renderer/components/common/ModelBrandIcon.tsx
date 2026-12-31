import { getModelBrandSvg, resolveModelBrand } from "../../lib/model-brand.js";

export interface ModelBrandIconProps {
  readonly model?: string | undefined;
  readonly label?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly className?: string;
}

/** Provider glyph for a model endpoint; falls back to the theme-adaptive Zenshi starburst emblem for routers/orchestrator/custom endpoints. */
export function ModelBrandIcon({ model, label, baseUrl, className = "h-4 w-4" }: ModelBrandIconProps) {
  const brand = resolveModelBrand({ model, label, baseUrl });
  if (!brand) {
    return (
      <svg
        viewBox="0 0 88 89"
        className={`shrink-0 text-zenshi-fg ${className}`}
        fill="currentColor"
        aria-hidden="true"
      >
        <polygon points="44,0 49.4,28.8 72.3,10.3 58.6,36.2 87.3,36.4 61.5,48.6 82.1,68.2 53.5,60.3 55.2,89.0 44,62.8 32.8,89.0 34.5,60.3 5.9,68.2 26.5,48.6 0.7,36.4 29.4,36.2 15.7,10.3 38.6,28.8" />
      </svg>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-brand={brand}
      className={`inline-flex shrink-0 items-center justify-center text-zenshi-fg ${className}`}
      dangerouslySetInnerHTML={{ __html: getModelBrandSvg(brand) }}
    />
  );
}
