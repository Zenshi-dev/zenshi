import { getModelBrandSvg, resolveModelBrand } from "../../lib/model-brand.js";

export interface ModelBrandIconProps {
  readonly model?: string | undefined;
  readonly label?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly className?: string;
}

/** Provider glyph for a model endpoint; falls back to the 4-point sparkle when unknown. */
export function ModelBrandIcon({ model, label, baseUrl, className = "h-4 w-4" }: ModelBrandIconProps) {
  const brand = resolveModelBrand({ model, label, baseUrl });
  if (!brand) {
    return (
      <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true">
        <path
          d="M8 1.5C8.4 4.9 11.1 7.6 14.5 8 11.1 8.4 8.4 11.1 8 14.5 7.6 11.1 4.9 8.4 1.5 8 4.9 7.6 7.6 4.9 8 1.5Z"
          fill="var(--zenshi-primary)"
        />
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
