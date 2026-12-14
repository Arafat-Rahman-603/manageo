"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Crop,
  Loader2,
  Maximize2,
  Minimize2,
  Move,
  RotateCcw,
  X,
  ZoomIn,
} from "lucide-react";
import {
  computeWallpaperDrawGeometry,
  renderCroppedWallpaperBlob,
  WALLPAPER_ASPECT_PRESETS,
  type WallpaperAspectPreset,
  type WallpaperFitMode,
} from "@/lib/comm/wallpaper-crop";

interface WallpaperCropModalProps {
  open: boolean;
  imageSrc: string;
  fileName: string;
  initialFitMode?: WallpaperFitMode;
  onCancel: () => void;
  onConfirm: (croppedFile: File, fitMode: WallpaperFitMode) => Promise<void> | void;
}

export function WallpaperCropModal({
  open,
  imageSrc,
  fileName,
  initialFitMode = "cover",
  onCancel,
  onConfirm,
}: WallpaperCropModalProps) {
  const [preset, setPreset] = useState<WallpaperAspectPreset>("16:10");
  const [fitMode, setFitMode] = useState<WallpaperFitMode>(initialFitMode);
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [naturalSize, setNaturalSize] = useState({ w: 1280, h: 800 });
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
    return () => {
      if (dlg.open) dlg.close();
    };
  }, [open]);
  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({ active: false, startX: 0, startY: 0, origPanX: 0, origPanY: 0 });

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      setFitMode(initialFitMode);
      setZoom(1);
      setPanX(0);
      setPanY(0);
      setErrorMsg(null);
    }, 0);
    return () => window.clearTimeout(t);
  }, [open, imageSrc, initialFitMode]);

  const frameAspect = useMemo(() => {
    const found = WALLPAPER_ASPECT_PRESETS.find((p) => p.id === preset);
    if (found?.ratio) return found.ratio;
    return naturalSize.h > 0 ? naturalSize.w / naturalSize.h : 16 / 10;
  }, [preset, naturalSize]);

  const previewGeometry = useMemo(() => {
    const outW = 360;
    const outH = Math.max(160, Math.round(outW / frameAspect));
    return {
      outW,
      outH,
      ...computeWallpaperDrawGeometry({
        srcWidth: naturalSize.w,
        srcHeight: naturalSize.h,
        outWidth: outW,
        outHeight: outH,
        fitMode,
        zoom,
        panX,
        panY,
      }),
    };
  }, [naturalSize, frameAspect, fitMode, zoom, panX, panY]);

  if (!open) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: panX,
      origPanY: panY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const deltaX = ((e.clientX - dragRef.current.startX) / rect.width) * 2.2;
    const deltaY = ((e.clientY - dragRef.current.startY) / rect.height) * 2.2;
    setPanX(Math.min(1, Math.max(-1, dragRef.current.origPanX + deltaX)));
    setPanY(Math.min(1, Math.max(-1, dragRef.current.origPanY + deltaY)));
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleApply = async () => {
    if (!imgRef.current || applying) return;
    setApplying(true);
    setErrorMsg(null);
    try {
      const cropped = await renderCroppedWallpaperBlob({
        image: imgRef.current,
        preset,
        fitMode,
        zoom,
        panX,
        panY,
        fileName,
      });
      await onConfirm(cropped, fitMode);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not crop wallpaper image."
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-label="Crop & Resize Chat Wallpaper"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      className="m-auto w-[min(94vw,32rem)] max-h-[92dvh] overflow-hidden rounded-3xl border border-outline-variant bg-surface-container-low p-0 text-on-surface shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm"
    >
      <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-outline-variant/40 bg-surface-container px-4 py-3">
          <div className="flex items-center gap-2">
            <Crop className="h-4 w-4 text-stitch-primary" />
            <h3 className="text-sm font-bold">Crop &amp; Fit Wallpaper</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel crop"
            className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container-highest"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4">
          {errorMsg && (
            <div className="rounded-xl border border-error/40 bg-error-container/60 px-3 py-2 text-xs font-medium text-on-error-container">
              {errorMsg}
            </div>
          )}

          {/* Interactive Drag-to-Position Canvas Frame */}
          <div className="flex flex-col items-center gap-2">
            <div
              ref={stageRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{
                aspectRatio: `${previewGeometry.outW} / ${previewGeometry.outH}`,
                width: previewGeometry.outW >= previewGeometry.outH ? "100%" : "auto",
                height: previewGeometry.outW >= previewGeometry.outH ? "auto" : "min(42dvh, 340px)",
              }}
              className="relative max-w-full max-h-[42dvh] cursor-grab touch-none overflow-hidden rounded-2xl border border-outline-variant/60 bg-black select-none active:cursor-grabbing"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                ref={imgRef}
                src={imageSrc}
                alt="Crop wallpaper preview"
                crossOrigin="anonymous"
                draggable={false}
                onLoad={(ev) => {
                  const im = ev.currentTarget;
                  if (im.naturalWidth && im.naturalHeight) {
                    setNaturalSize({ w: im.naturalWidth, h: im.naturalHeight });
                  }
                }}
                style={{
                  position: "absolute",
                  left: `${(previewGeometry.dx / previewGeometry.outW) * 100}%`,
                  top: `${(previewGeometry.dy / previewGeometry.outH) * 100}%`,
                  width: `${(previewGeometry.dw / previewGeometry.outW) * 100}%`,
                  height: `${(previewGeometry.dh / previewGeometry.outH) * 100}%`,
                  maxWidth: "none",
                  maxHeight: "none",
                }}
              />

              {/* Framing Grid + Sample Chat Overlay */}
              <div className="pointer-events-none absolute inset-0 border border-white/15">
                <div className="absolute bottom-2.5 left-3 right-3 flex flex-col gap-1.5 opacity-85">
                  <div className="self-start rounded-xl bg-surface-container-high/85 px-2.5 py-1 text-[10px] text-on-surface backdrop-blur-xs">
                    Drag to adjust framing
                  </div>
                  <div className="self-end rounded-xl bg-stitch-primary/90 px-2.5 py-1 text-[10px] font-semibold text-on-primary">
                    Perfect fit!
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-on-surface-variant">
              <Move className="h-3.5 w-3.5" />
              <span>Drag image inside frame or zoom below to crop &amp; fit</span>
            </div>
          </div>

          {/* Aspect Ratio Presets */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-on-surface-variant">
              Frame Ratio
            </p>
            <div className="flex flex-wrap gap-1.5">
              {WALLPAPER_ASPECT_PRESETS.map((p) => {
                const active = preset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setPreset(p.id);
                      setPanX(0);
                      setPanY(0);
                    }}
                    className={`rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                      active
                        ? "border-stitch-primary bg-stitch-primary text-on-primary"
                        : "border-outline-variant/60 bg-surface-container text-on-surface hover:bg-surface-container-highest"
                    }`}
                  >
                    {p.label} {p.id !== "original" ? `(${p.id})` : ""}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fit Mode (Fill vs Contain Whole Photo) */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setFitMode("cover");
                setPanX(0);
                setPanY(0);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                fitMode === "cover"
                  ? "border-stitch-primary bg-primary-container text-on-primary-container"
                  : "border-outline-variant/60 bg-surface-container text-on-surface"
              }`}
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span>Fill Frame (Cover)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFitMode("contain");
                setZoom(1);
                setPanX(0);
                setPanY(0);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                fitMode === "contain"
                  ? "border-stitch-primary bg-primary-container text-on-primary-container"
                  : "border-outline-variant/60 bg-surface-container text-on-surface"
              }`}
            >
              <Minimize2 className="h-3.5 w-3.5" />
              <span>Fit Whole Photo</span>
            </button>
          </div>

          {/* Zoom + Reset */}
          <div className="rounded-2xl border border-outline-variant/40 bg-surface-container p-3">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
                <ZoomIn className="h-3.5 w-3.5 text-stitch-primary" />
                Zoom ({zoom.toFixed(2)}x)
              </span>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPanX(0);
                  setPanY(0);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-stitch-primary hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            </div>
            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-full accent-stitch-primary"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-outline-variant/40 bg-surface-container px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={applying}
            className="rounded-xl border border-outline-variant/60 px-3.5 py-2 text-xs font-semibold text-on-surface hover:bg-surface-container-highest"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={applying}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-stitch-primary px-4 py-2 text-xs font-bold text-on-primary disabled:opacity-50"
          >
            {applying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
            <span>Crop &amp; Upload</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
