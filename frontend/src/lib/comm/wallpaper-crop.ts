export type WallpaperAspectPreset = "16:10" | "16:9" | "9:16" | "1:1" | "original";
export type WallpaperFitMode = "cover" | "contain";

export interface WallpaperAspectMeta {
  id: WallpaperAspectPreset;
  label: string;
  ratio: number | null;
}

export const WALLPAPER_ASPECT_PRESETS: WallpaperAspectMeta[] = [
  { id: "16:10", label: "Chat Wide", ratio: 16 / 10 },
  { id: "16:9", label: "Desktop", ratio: 16 / 9 },
  { id: "9:16", label: "Mobile", ratio: 9 / 16 },
  { id: "1:1", label: "Square", ratio: 1 },
  { id: "original", label: "Original", ratio: null },
];

export function resolveOutputDimensions(
  naturalWidth: number,
  naturalHeight: number,
  preset: WallpaperAspectPreset,
  maxDimension = 1600
): { width: number; height: number } {
  const safeW = Math.max(1, naturalWidth);
  const safeH = Math.max(1, naturalHeight);
  const meta = WALLPAPER_ASPECT_PRESETS.find((p) => p.id === preset);
  const ratio = meta?.ratio ?? safeW / safeH;

  if (ratio >= 1) {
    const width = maxDimension;
    const height = Math.max(240, Math.round(maxDimension / ratio));
    return { width, height };
  }
  const height = maxDimension;
  const width = Math.max(240, Math.round(maxDimension * ratio));
  return { width, height };
}

export interface WallpaperDrawGeometry {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  clampedZoom: number;
  clampedPanX: number;
  clampedPanY: number;
}

/**
 * Computes exact destination rect on the output canvas for Cover or Contain
 * with zoom (1..3) and normalized pan (-1..1).
 */
export function computeWallpaperDrawGeometry(opts: {
  srcWidth: number;
  srcHeight: number;
  outWidth: number;
  outHeight: number;
  fitMode: WallpaperFitMode;
  zoom: number;
  panX: number;
  panY: number;
}): WallpaperDrawGeometry {
  const safeSrcW = Math.max(1, opts.srcWidth);
  const safeSrcH = Math.max(1, opts.srcHeight);
  const safeOutW = Math.max(1, opts.outWidth);
  const safeOutH = Math.max(1, opts.outHeight);

  const clampedZoom = Math.min(3, Math.max(1, Number.isFinite(opts.zoom) ? opts.zoom : 1));
  const clampedPanX = Math.min(1, Math.max(-1, Number.isFinite(opts.panX) ? opts.panX : 0));
  const clampedPanY = Math.min(1, Math.max(-1, Number.isFinite(opts.panY) ? opts.panY : 0));

  const scaleX = safeOutW / safeSrcW;
  const scaleY = safeOutH / safeSrcH;
  const baseScale =
    opts.fitMode === "contain"
      ? Math.min(scaleX, scaleY)
      : Math.max(scaleX, scaleY);

  const dw = safeSrcW * baseScale * clampedZoom;
  const dh = safeSrcH * baseScale * clampedZoom;

  const extraX = Math.max(0, (dw - safeOutW) / 2);
  const extraY = Math.max(0, (dh - safeOutH) / 2);

  const dx = (safeOutW - dw) / 2 + clampedPanX * extraX;
  const dy = (safeOutH - dh) / 2 + clampedPanY * extraY;

  return {
    dx,
    dy,
    dw,
    dh,
    clampedZoom,
    clampedPanX,
    clampedPanY,
  };
}

export async function renderCroppedWallpaperBlob(opts: {
  image: HTMLImageElement;
  preset: WallpaperAspectPreset;
  fitMode: WallpaperFitMode;
  zoom: number;
  panX: number;
  panY: number;
  fileName?: string;
}): Promise<File> {
  const { width, height } = resolveOutputDimensions(
    opts.image.naturalWidth || opts.image.width || 1280,
    opts.image.naturalHeight || opts.image.height || 800,
    opts.preset
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is not available");
  }

  // Soft blurred ambient backdrop when fitMode === "contain" so letterboxing stays rich
  if (opts.fitMode === "contain") {
    const bgGeo = computeWallpaperDrawGeometry({
      srcWidth: opts.image.naturalWidth || 1280,
      srcHeight: opts.image.naturalHeight || 800,
      outWidth: width,
      outHeight: height,
      fitMode: "cover",
      zoom: 1.08,
      panX: 0,
      panY: 0,
    });
    ctx.save();
    ctx.filter = "blur(28px) brightness(0.45)";
    ctx.drawImage(opts.image, bgGeo.dx, bgGeo.dy, bgGeo.dw, bgGeo.dh);
    ctx.restore();
  } else {
    ctx.fillStyle = "#0a0e1a";
    ctx.fillRect(0, 0, width, height);
  }

  const geo = computeWallpaperDrawGeometry({
    srcWidth: opts.image.naturalWidth || 1280,
    srcHeight: opts.image.naturalHeight || 800,
    outWidth: width,
    outHeight: height,
    fitMode: opts.fitMode,
    zoom: opts.zoom,
    panX: opts.panX,
    panY: opts.panY,
  });

  ctx.drawImage(opts.image, geo.dx, geo.dy, geo.dw, geo.dh);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error("Could not encode cropped wallpaper"));
      },
      "image/webp",
      0.9
    );
  });

  const cleanBase = (opts.fileName || "wallpaper")
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 40) || "wallpaper";

  return new File([blob], `${cleanBase}-cropped.webp`, {
    type: "image/webp",
    lastModified: Date.now(),
  });
}
