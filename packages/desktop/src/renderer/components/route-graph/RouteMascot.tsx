import { memo, type Ref } from "react";
import type { MascotCompanionStyle, PluginMascotContract } from "../../../shared/contracts.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";
import {
  buildStarflowerSpiritFrame,
  getCoatVars,
  pluginFramePosition,
  resolvePluginMascot,
} from "../mascot/ComposerMascotRig.js";

function spirit(style: "obsidian" | "cobalt", pose: "idle" | "streaming", blink = false, tick = 0) {
  return buildStarflowerSpiritFrame({
    coat: getCoatVars(style), pose, eyeMode: blink ? "blink" : "center",
    crestPhase: 0, tick, sqW: 0, sqH: 0, auroraActive: false, emote: "none",
  });
}

export function resolveRouteMascot(
  style: MascotCompanionStyle, plugins: readonly PluginMascotContract[] | undefined, reduced: boolean,
) {
  if (style === "off") return { kind: "off" } as const;
  const plugin = resolvePluginMascot(style, plugins);
  if (plugin) {
    const poses = plugin.poses ?? {};
    const idle = poses.idle ?? Object.values(poses)[0];
    const frame = idle?.frames?.[0];
    const { frameWidth: w, frameHeight: h, spriteSheet } = plugin;
    if (!(reduced && plugin.staticFrame) && spriteSheet && w && h && w > 0 && h > 0) {
      const cropAt = (value: string | undefined, index: number) => {
        const { col, row } = pluginFramePosition(value, index);
        return { x: col * w, y: row * h, w, h };
      };
      const flight = poses.streaming ?? idle;
      const fps = Math.max(1, Math.min(30, flight?.fps ?? plugin.defaultFps ?? 6));
      const crops = !reduced && flight?.loop !== false ? flight?.frames?.map(cropAt) : undefined;
      return { kind: "plugin", src: spriteSheet, crop: cropAt(frame, 0), crops, fps } as const;
    }
    const src = reduced ? plugin.staticFrame || frame : frame || plugin.staticFrame;
    if (src) return { kind: "plugin", src, crop: null } as const;
  }
  // Missing or unloaded plugins use the same built-in fallback as the composer.
  const coat = style === "cobalt" ? "cobalt" : "obsidian";
  return { kind: coat, idle: spirit(coat, "idle"), blink: spirit(coat, "idle", true) } as const;
}

type RouteArt = ReturnType<typeof resolveRouteMascot>;

export const RouteMascot = memo(function RouteMascot({ art, blinking, imageRef }: {
  readonly art: RouteArt;
  readonly blinking: boolean;
  readonly imageRef: Ref<HTMLImageElement>;
}) {
  if (art.kind === "off") return <ModelBrandIcon className="h-5 w-5 opacity-60" />;
  if (art.kind === "plugin") {
    const { crop } = art;
    const scale = crop ? 28 / Math.max(crop.w, crop.h) : 1;
    return (
      <span className="relative overflow-hidden" style={crop ? { width: crop.w * scale, height: crop.h * scale } : undefined}>
        <img ref={imageRef} src={art.src} draggable={false} alt=""
          className={crop ? "absolute left-0 top-0 max-w-none origin-top-left" : "h-7 w-7 object-contain"}
          style={{ imageRendering: "pixelated", transform: crop ? `scale(${scale}) translate(${-crop.x}px, ${-crop.y}px)` : undefined }}
        />
      </span>
    );
  }
  return (
    <svg width="32" height="28" viewBox="2 3 19 16" shapeRendering="crispEdges" aria-hidden="true">
      {(blinking ? art.blink : art.idle).map((rect, i) => <rect key={i} {...rect} />)}
    </svg>
  );
});

// Rasterize the two streaming poses only on coat/theme changes. Plugin flights
// reuse the hub's decoded image and crop, without a second loader or timer.
export function createRouteFlier(art: RouteArt, css: CSSStyleDeclaration, image: { readonly current: HTMLImageElement | null }) {
  if (art.kind === "off") return null;
  if (art.kind === "plugin") {
    return (ctx: CanvasRenderingContext2D, _beat: number, nowMs = 0) => {
      const img = image.current;
      if (!img?.complete || !img.naturalWidth || !img.naturalHeight) return;
      const crop = art.crop && art.crops?.length
        ? art.crops[Math.floor(nowMs * art.fps / 1000) % art.crops.length] : art.crop;
      const x = crop?.x ?? 0;
      const y = crop?.y ?? 0;
      const w = crop?.w ?? img.naturalWidth;
      const h = crop?.h ?? img.naturalHeight;
      const scale = 22 / Math.max(w, h);
      ctx.drawImage(img, x, y, w, h, -w * scale / 2, -h * scale / 2, w * scale, h * scale);
    };
  }
  const frames = [0, 1].map((tick) => {
    const frame = document.createElement("canvas");
    frame.width = 38;
    frame.height = 32;
    const ctx = frame.getContext("2d");
    if (ctx) {
      ctx.setTransform(2, 0, 0, 2, -4, -6);
      for (const rect of spirit(art.kind, "streaming", false, tick)) {
        ctx.fillStyle = css.getPropertyValue(rect.fill.slice(4, -1)).trim();
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
    }
    return frame;
  });
  return (ctx: CanvasRenderingContext2D, beat: number) => {
    ctx.drawImage(frames[beat > 0 ? 1 : 0]!, -11, -9, 22, 18);
  };
}
