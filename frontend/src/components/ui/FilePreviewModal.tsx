"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  FileCode,
  Film,
  Music,
  Maximize2,
  Minimize2,
  Calendar,
  Tag,
  Loader2,
  AlertCircle,
  Copy,
  Check,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RotateCw,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/dateUtils";
import { isAudioAsset, stripUrlParams } from "@/lib/media-utils";
import { isNativeManageoApp } from "@/lib/notifications/dispatch-client-notification";

export interface PreviewableFile {
  title: string;
  url: string;
  fallbackUrl?: string;
  originalFilename?: string;
  mimeType?: string;
  resourceType?: string;
  sizeFormatted?: string;
  category?: string;
  createdAt?: string;
  notes?: string;
  tags?: string[];
}

export type DetectedPreviewType = "image" | "pdf" | "video" | "audio" | "text" | "other";

const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function detectPreviewFileType(file: PreviewableFile | null | undefined): DetectedPreviewType {
  if (!file) return "other";

  const extractQueryResourceType = (rawUrl?: string): string => {
    if (!rawUrl) return "";
    const qIndex = rawUrl.indexOf("?");
    if (qIndex === -1) return "";
    try {
      const params = new URLSearchParams(rawUrl.slice(qIndex + 1).split("#")[0]);
      return (params.get("resourceType") || "").toLowerCase();
    } catch {
      return "";
    }
  };

  const candidates = [
    stripUrlParams(file.originalFilename),
    stripUrlParams(file.fallbackUrl),
    stripUrlParams(file.url),
    stripUrlParams(file.title),
  ];

  const exts = candidates
    .map((c) => {
      const idx = c.lastIndexOf(".");
      return idx !== -1 ? c.slice(idx + 1).toLowerCase() : "";
    })
    .filter(Boolean);

  const mime = (file.mimeType || "").toLowerCase();
  const resType = (file.resourceType || extractQueryResourceType(file.url) || "").toLowerCase();

  if (mime === "application/pdf" || exts.includes("pdf")) {
    return "pdf";
  }

  if (
    resType === "image" ||
    mime.startsWith("image/") ||
    exts.some((ext) => ["jpg", "jpeg", "png", "webp", "gif", "svg", "bmp", "avif", "ico"].includes(ext))
  ) {
    return "image";
  }

  if (
    mime.startsWith("audio/") ||
    isAudioAsset({
      resourceType: file.resourceType,
      mimeType: file.mimeType,
      originalFilename: file.originalFilename || file.title,
      url: file.fallbackUrl || file.url,
    }) ||
    exts.some((ext) => ["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"].includes(ext))
  ) {
    return "audio";
  }

  if (
    resType === "video" ||
    mime.startsWith("video/") ||
    exts.some((ext) => ["mp4", "webm", "mov", "mkv", "m4v"].includes(ext))
  ) {
    return "video";
  }

  if (
    mime.startsWith("text/") ||
    exts.some((ext) =>
      ["txt", "md", "json", "csv", "log", "xml", "html", "js", "ts", "yml", "yaml"].includes(ext)
    )
  ) {
    return "text";
  }

  return "other";
}

interface FilePreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  file: PreviewableFile | null;
  files?: PreviewableFile[];
  initialIndex?: number;
  disableDownload?: boolean;
}

export function FilePreviewModal({
  isOpen,
  onClose,
  file,
  files,
  initialIndex = 0,
  disableDownload = false,
}: FilePreviewModalProps) {
  const [galleryIndex, setGalleryIndex] = useState(initialIndex);
  const [zoomScale, setZoomScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textLoading, setTextLoading] = useState(false);
  const [activeImgSrc, setActiveImgSrc] = useState<string>("");
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [activeVideoSrc, setActiveVideoSrc] = useState<string>("");
  const [videoLoaded, setVideoLoaded] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);

  const gallery = files && files.length > 0 ? files : file ? [file] : [];
  const safeIndex = gallery.length > 0 ? Math.min(Math.max(0, galleryIndex), gallery.length - 1) : 0;
  const activeFile = gallery[safeIndex] || file;

  // Render-phase reset when modal opens or file changes (avoids setState-in-effect warnings)
  const fileIdentity = `${isOpen}:${initialIndex}:${file?.url || ""}:${files?.length || 0}`;
  const [prevIdentity, setPrevIdentity] = useState(fileIdentity);
  if (fileIdentity !== prevIdentity) {
    setPrevIdentity(fileIdentity);
    setGalleryIndex(initialIndex);
    setZoomScale(1);
    setRotation(0);
    setImageLoaded(false);
    setImageError(false);
    setVideoLoaded(false);
    setVideoError(false);
    const initialUrl = (files && files[initialIndex]?.url) || file?.url || "";
    setActiveImgSrc(initialUrl);
    setActiveVideoSrc(initialUrl);
  }

  const activeUrlKey = activeFile?.url || "";
  const [prevActiveUrl, setPrevActiveUrl] = useState(activeUrlKey);
  if (activeUrlKey !== prevActiveUrl) {
    setPrevActiveUrl(activeUrlKey);
    setZoomScale(1);
    setRotation(0);
    setImageLoaded(false);
    setImageError(false);
    setVideoLoaded(false);
    setVideoError(false);
    setActiveImgSrc(activeUrlKey);
    setActiveVideoSrc(activeUrlKey);
  }

  const stepGallery = useCallback(
    (delta: number) => {
      if (gallery.length <= 1) return;
      setGalleryIndex((prev) => (prev + delta + gallery.length) % gallery.length);
    },
    [gallery.length]
  );

  const zoomIn = useCallback(() => {
    setZoomScale((curr) => {
      const next = ZOOM_LEVELS.find((z) => z > curr + 0.01);
      return next ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
    });
  }, []);

  const zoomOut = useCallback(() => {
    setZoomScale((curr) => {
      const prev = [...ZOOM_LEVELS].reverse().find((z) => z < curr - 0.01);
      return prev ?? ZOOM_LEVELS[0];
    });
  }, []);

  const fileType = React.useMemo(() => detectPreviewFileType(activeFile), [activeFile]);
  const isMediaLightbox = fileType === "image" || fileType === "video";

  // Cached images often complete synchronously before React's onLoad listener fires
  useEffect(() => {
    if (!isOpen || fileType !== "image") return;
    const timer = window.setTimeout(() => {
      const img = imgRef.current;
      if (img && img.complete) {
        if (img.naturalWidth > 0) {
          setImageLoaded(true);
        } else {
          setImageError(true);
          setImageLoaded(true);
        }
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [isOpen, activeImgSrc, fileType]);

  const handleClose = useCallback(() => {
    setIsFullscreen(false);
    onClose();
  }, [onClose]);

  const handleDownload = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (!activeFile?.url || isDownloading) return;
    if (isNativeManageoApp() && window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          type: "manageo_download_file",
          url: activeFile.fallbackUrl || activeFile.url,
          filename: activeFile.originalFilename || activeFile.title || "document",
        })
      );
      return;
    }
    setIsDownloading(true);
    try {
      const res = await fetch(activeFile.url);
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = activeFile.originalFilename || activeFile.title || "document";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch {
      window.open(activeFile.fallbackUrl || activeFile.url, "_blank");
    } finally {
      setIsDownloading(false);
    }
  };

  const handleCopyLink = () => {
    if (!activeFile?.url) return;
    const fullUrl = activeFile.url.startsWith("http")
      ? activeFile.url
      : window.location.origin + activeFile.url;
    navigator.clipboard.writeText(fullUrl).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
  };

  // Keyboard navigation & body scroll lock
  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleClose();
      } else if (e.key === "ArrowLeft" && gallery.length > 1) {
        stepGallery(-1);
      } else if (e.key === "ArrowRight" && gallery.length > 1) {
        stepGallery(1);
      } else if ((e.key === "+" || e.key === "=") && fileType === "image") {
        zoomIn();
      } else if (e.key === "-" && fileType === "image") {
        zoomOut();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen, handleClose, gallery.length, stepGallery, fileType, zoomIn, zoomOut]);

  // Fetch text content if text file
  useEffect(() => {
    let ignore = false;
    const timer = setTimeout(() => {
      if (ignore) return;
      if (isOpen && activeFile && fileType === "text") {
        setTextLoading(true);
        setTextContent(null);
        fetch(activeFile.url)
          .then((res) => {
            if (!res.ok) throw new Error("Failed to load text");
            return res.text();
          })
          .then((text) => {
            if (!ignore) setTextContent(text);
          })
          .catch(() => {
            if (!ignore) setTextContent("Unable to load text preview.");
          })
          .finally(() => {
            if (!ignore) setTextLoading(false);
          });
      } else {
        setTextContent(null);
        setTextLoading(false);
      }
    }, 0);

    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [isOpen, activeFile, fileType]);

  if (!isOpen || !activeFile) return null;

  // Modern immersive edge-to-edge lightbox for Images & Videos
  if (isMediaLightbox) {
    const lightboxNode = (
      <div
        onClick={handleClose}
        role="dialog"
        aria-modal="true"
        aria-label={`Preview ${activeFile.title}`}
        className="fixed inset-0 z-[120] flex flex-col bg-black/92 text-white backdrop-blur-xl animate-in fade-in duration-150"
      >
        {/* Minimal Floating Header Bar */}
        <header
          onClick={(e) => e.stopPropagation()}
          className="relative z-20 flex shrink-0 items-center justify-between gap-3 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-4 py-3 sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-sky-300 ring-1 ring-white/15">
              {fileType === "video" ? <Film className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-xs font-semibold text-white sm:text-sm">
                  {activeFile.title}
                </h3>
                {gallery.length > 1 && (
                  <span className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 font-mono text-[10px] font-medium text-white/90">
                    {safeIndex + 1} / {gallery.length}
                  </span>
                )}
              </div>
              {(activeFile.originalFilename && activeFile.originalFilename !== activeFile.title) ||
              activeFile.sizeFormatted ? (
                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-white/65">
                  {activeFile.originalFilename && activeFile.originalFilename !== activeFile.title && (
                    <span className="max-w-[220px] truncate font-mono">
                      {activeFile.originalFilename}
                    </span>
                  )}
                  {activeFile.sizeFormatted && (
                    <span className="font-mono">{activeFile.sizeFormatted}</span>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setIsFullscreen((f) => !f)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/90 ring-1 ring-white/15 transition hover:bg-white/20"
              title={isFullscreen ? "Compact view" : "Expand viewport"}
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>

            {!disableDownload && (
              <>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/90 ring-1 ring-white/15 transition hover:bg-white/20"
                  title={copiedLink ? "Link copied" : "Copy link"}
                >
                  {copiedLink ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                </button>

                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={isDownloading}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-sky-400 px-3.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-300 disabled:opacity-60"
                  title="Download"
                >
                  {isDownloading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{isDownloading ? "Saving..." : "Download"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleClose}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/15 transition hover:bg-white/25"
              title="Close (Esc)"
              aria-label="Close Preview"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Edge-to-Edge Media Canvas */}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-3 py-2 sm:px-10"
          onWheel={(e) => {
            if (fileType === "image" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (e.deltaY < 0) zoomIn();
              else zoomOut();
            }
          }}
        >
          {gallery.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepGallery(-1);
                }}
                aria-label="Previous attachment"
                className="fixed left-3 top-1/2 z-30 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20 backdrop-blur-md transition hover:bg-black/85 sm:left-5"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepGallery(1);
                }}
                aria-label="Next attachment"
                className="fixed right-3 top-1/2 z-30 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20 backdrop-blur-md transition hover:bg-black/85 sm:right-5"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}

          {fileType === "image" && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex items-center justify-center"
            >
              {!imageLoaded && !imageError && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="flex items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-xs text-white/85 ring-1 ring-white/15 backdrop-blur-md">
                    <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                    <span>Loading image…</span>
                  </div>
                </div>
              )}

              {imageError ? (
                <div className="max-w-sm space-y-3 rounded-2xl border border-white/15 bg-slate-900/90 p-6 text-center shadow-2xl">
                  <AlertCircle className="mx-auto h-9 w-9 text-rose-400" />
                  <p className="text-xs text-white/75">Failed to load image preview.</p>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setImageError(false);
                        setImageLoaded(false);
                        setActiveImgSrc(activeFile.url);
                      }}
                      className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25"
                    >
                      Retry
                    </button>
                    <a
                      href={activeFile.fallbackUrl || activeFile.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open Direct URL</span>
                    </a>
                  </div>
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  ref={imgRef}
                  src={activeImgSrc || activeFile.url}
                  alt={activeFile.title}
                  onLoad={() => setImageLoaded(true)}
                  onError={() => {
                    if (activeFile.fallbackUrl && activeImgSrc !== activeFile.fallbackUrl) {
                      setActiveImgSrc(activeFile.fallbackUrl);
                      setImageLoaded(false);
                    } else {
                      setImageLoaded(true);
                      setImageError(true);
                    }
                  }}
                  onDoubleClick={() => setZoomScale((z) => (z > 1 ? 1 : 2))}
                  style={{
                    transform: `scale(${zoomScale}) rotate(${rotation}deg)`,
                    transformOrigin: "center center",
                  }}
                  className={cn(
                    "select-none rounded-lg object-contain shadow-2xl transition-transform duration-200",
                    isFullscreen
                      ? "max-h-[calc(100dvh-6.5rem)] max-w-[96vw]"
                      : "max-h-[calc(100dvh-10.5rem)] max-w-[90vw]",
                    zoomScale <= 1 ? "cursor-zoom-in" : "cursor-zoom-out"
                  )}
                />
              )}
            </div>
          )}

          {fileType === "video" && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex max-w-[94vw] flex-col items-center justify-center"
            >
              {!videoLoaded && !videoError && (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
                  <div className="flex items-center gap-2 rounded-full bg-black/75 px-4 py-2 text-xs text-white/85 ring-1 ring-white/15 backdrop-blur-md">
                    <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                    <span>Buffering video…</span>
                  </div>
                </div>
              )}

              {videoError ? (
                <div className="max-w-sm space-y-3 rounded-2xl border border-white/15 bg-slate-900/90 p-6 text-center shadow-2xl">
                  <AlertCircle className="mx-auto h-9 w-9 text-rose-400" />
                  <p className="text-xs text-white/75">
                    Unable to stream this video in browser preview.
                  </p>
                  <div className="flex items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setVideoError(false);
                        setVideoLoaded(false);
                        setActiveVideoSrc(activeFile.url);
                      }}
                      className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25"
                    >
                      Retry
                    </button>
                    <a
                      href={activeFile.fallbackUrl || activeFile.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-sky-300 hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open Direct URL</span>
                    </a>
                  </div>
                </div>
              ) : (
                <video
                  src={activeVideoSrc || activeFile.url}
                  controls
                  autoPlay
                  playsInline
                  onLoadedData={() => setVideoLoaded(true)}
                  onCanPlay={() => setVideoLoaded(true)}
                  onError={() => {
                    if (activeFile.fallbackUrl && activeVideoSrc !== activeFile.fallbackUrl) {
                      setActiveVideoSrc(activeFile.fallbackUrl);
                      setVideoLoaded(false);
                    } else {
                      setVideoLoaded(true);
                      setVideoError(true);
                    }
                  }}
                  className={cn(
                    "w-auto rounded-2xl bg-black shadow-2xl ring-1 ring-white/15",
                    isFullscreen
                      ? "max-h-[calc(100dvh-6rem)] max-w-[96vw]"
                      : "max-h-[calc(100dvh-9rem)] max-w-[90vw]"
                  )}
                >
                  Your browser does not support video playback.
                </video>
              )}
            </div>
          )}
        </div>

        {/* Bottom Dock: Image Controls + Multi-Item Thumbnail Strip */}
        {(fileType === "image" || gallery.length > 1) && (
          <footer
            onClick={(e) => e.stopPropagation()}
            className="relative z-20 flex shrink-0 flex-col items-center gap-2 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-4 py-3"
          >
            {fileType === "image" && !imageError && (
              <div className="flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-white ring-1 ring-white/15 backdrop-blur-md">
                <button
                  type="button"
                  onClick={zoomOut}
                  aria-label="Zoom out"
                  title="Zoom Out (-)"
                  className="rounded-full p-1.5 transition hover:bg-white/15"
                >
                  <ZoomOut className="h-3.5 w-3.5 text-sky-300" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoomScale(1);
                    setRotation(0);
                  }}
                  title="Reset zoom and rotation"
                  className="rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold transition hover:bg-white/15"
                >
                  {Math.round(zoomScale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={zoomIn}
                  aria-label="Zoom in"
                  title="Zoom In (+)"
                  className="rounded-full p-1.5 transition hover:bg-white/15"
                >
                  <ZoomIn className="h-3.5 w-3.5 text-sky-300" />
                </button>
                <span className="mx-0.5 h-3.5 w-px bg-white/20" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r - 90 + 360) % 360)}
                  aria-label="Rotate left"
                  title="Rotate Left 90°"
                  className="rounded-full p-1.5 transition hover:bg-white/15"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-white/85" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  aria-label="Rotate right"
                  title="Rotate Right 90°"
                  className="rounded-full p-1.5 transition hover:bg-white/15"
                >
                  <RotateCw className="h-3.5 w-3.5 text-white/85" />
                </button>
              </div>
            )}

            {gallery.length > 1 && (
              <div className="flex max-w-full items-center gap-1.5 overflow-x-auto px-2 py-0.5">
                {gallery.map((item, idx) => {
                  const isCurrent = idx === safeIndex;
                  const itemType = detectPreviewFileType(item);
                  return (
                    <button
                      key={`${item.url}-${idx}`}
                      type="button"
                      onClick={() => setGalleryIndex(idx)}
                      className={cn(
                        "relative h-11 w-11 shrink-0 overflow-hidden rounded-lg border-2 transition",
                        isCurrent
                          ? "border-sky-400 scale-105 shadow-lg"
                          : "border-white/20 opacity-60 hover:opacity-100"
                      )}
                      title={item.title}
                    >
                      {itemType === "image" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.url}
                          alt={item.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-white/10 text-white">
                          <Film className="h-4 w-4" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </footer>
        )}
      </div>
    );

    if (typeof document === "undefined") return lightboxNode;
    return createPortal(lightboxNode, document.body);
  }

  const modalNode = (
    <div
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${activeFile.title}`}
      className={cn(
        "fixed inset-0 z-[120] flex items-center justify-center animate-in fade-in duration-200",
        isFullscreen ? "p-0 bg-black" : "p-2 sm:p-5 bg-black/80 backdrop-blur-md"
      )}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative flex flex-col bg-stitch-surface overflow-hidden animate-in zoom-in-95 duration-200",
          isFullscreen
            ? "w-screen h-screen max-w-none rounded-none border-none shadow-none"
            : "w-full max-w-5xl h-[88dvh] rounded-2xl border border-outline-variant/60 shadow-2xl"
        )}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-3 sm:px-5 py-3 border-b border-outline-variant/50 bg-surface-container-low/80 shrink-0 gap-2">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 pr-2">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-stitch-primary/10 border border-stitch-primary/20 flex items-center justify-center text-stitch-primary shrink-0 aspect-square">
              {fileType === "pdf" ? (
                <FileText className="w-4 h-4 shrink-0" />
              ) : fileType === "audio" ? (
                <Music className="w-4 h-4 shrink-0" />
              ) : fileType === "text" ? (
                <FileCode className="w-4 h-4 shrink-0" />
              ) : (
                <FileText className="w-4 h-4 shrink-0" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h3 className="text-xs sm:text-sm font-bold text-on-surface truncate">
                  {activeFile.title}
                </h3>
                {gallery.length > 1 && (
                  <span className="px-1.5 py-0.5 rounded bg-surface-container-high text-on-surface-variant font-mono text-[10px] shrink-0">
                    {safeIndex + 1} / {gallery.length}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 mt-0.5 text-[10px] sm:text-[11px] text-on-surface-variant">
                {activeFile.originalFilename && activeFile.originalFilename !== activeFile.title && (
                  <span className="font-mono truncate max-w-[120px] sm:max-w-[200px]">
                    {activeFile.originalFilename}
                  </span>
                )}
                {activeFile.sizeFormatted && (
                  <span className="px-1.5 py-0.5 rounded bg-surface-container-high font-mono text-[9px] sm:text-[10px]">
                    {activeFile.sizeFormatted}
                  </span>
                )}
                {activeFile.category && (
                  <span className="px-1.5 py-0.5 rounded bg-stitch-primary/15 text-stitch-primary text-[9px] sm:text-[10px] font-semibold">
                    {activeFile.category}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsFullscreen(!isFullscreen)}
              className="p-1.5 sm:p-2 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors border border-outline-variant/50 shrink-0"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen Preview"}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            {!disableDownload && (
              <>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="p-1.5 sm:p-2 rounded-xl bg-surface-container hover:bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors border border-outline-variant/50 shrink-0"
                  title={copiedLink ? "Link Copied!" : "Copy Link"}
                >
                  {copiedLink ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                </button>

                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={isDownloading}
                  className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-stitch-primary text-on-primary text-xs font-semibold hover:bg-stitch-primary/90 transition-colors shadow-sm disabled:opacity-60 shrink-0"
                  title="Download File"
                >
                  {isDownloading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="hidden sm:inline">{isDownloading ? "Saving..." : "Download"}</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 sm:p-2 rounded-xl text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors ml-0.5 shrink-0"
              title="Close Preview (Esc)"
              aria-label="Close Preview"
            >
              <X className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </div>
        </div>

        {/* Main Preview Area */}
        <div className="flex-1 bg-surface-container-lowest/95 relative overflow-hidden flex flex-col">
          {/* Gallery Prev / Next */}
          {gallery.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => stepGallery(-1)}
                aria-label="Previous attachment"
                className="absolute left-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-stitch-surface/90 hover:bg-surface-container-high text-on-surface border border-outline-variant/60 shadow-lg transition-all"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => stepGallery(1)}
                aria-label="Next attachment"
                className="absolute right-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-stitch-surface/90 hover:bg-surface-container-high text-on-surface border border-outline-variant/60 shadow-lg transition-all"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          {/* PDF PREVIEW */}
          {fileType === "pdf" && (
            <div className="w-full h-full flex flex-col p-3">
              <div className="w-full h-full rounded-xl overflow-hidden bg-white shadow-xl border border-outline-variant/40">
                <iframe
                  src={`${activeFile.url}#toolbar=1&navpanes=1`}
                  title={activeFile.title}
                  className="w-full h-full border-0"
                />
              </div>
            </div>
          )}

          {/* AUDIO PREVIEW */}
          {fileType === "audio" && (
            <div className="w-full h-full flex items-center justify-center p-4">
              <div className="flex flex-col items-center justify-center p-8 bg-surface-container rounded-2xl border border-outline-variant/50 shadow-xl space-y-4 max-w-md w-full">
                <div className="w-16 h-16 rounded-2xl bg-stitch-primary/15 text-stitch-primary flex items-center justify-center">
                  <Music className="w-8 h-8" />
                </div>
                <div className="text-center">
                  <h4 className="text-sm font-bold text-on-surface">{activeFile.title}</h4>
                  <p className="text-xs text-on-surface-variant font-mono mt-0.5">{activeFile.originalFilename}</p>
                </div>
                <audio src={activeFile.url} controls className="w-full mt-2" />
              </div>
            </div>
          )}

          {/* TEXT / CODE PREVIEW */}
          {fileType === "text" && (
            <div className="w-full h-full p-3">
              <div className="w-full h-full flex flex-col bg-surface-container rounded-xl border border-outline-variant/50 overflow-hidden shadow-xl">
                {textLoading ? (
                  <div className="flex-1 flex items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-stitch-primary" />
                  </div>
                ) : (
                  <pre className="flex-1 p-4 text-xs font-mono text-on-surface overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed select-text">
                    {textContent || "No text content available."}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* OTHER / GENERIC BINARY FILE PREVIEW */}
          {fileType === "other" && (
            <div className="w-full h-full flex items-center justify-center p-4">
              <div className="flex flex-col items-center justify-center p-8 bg-surface-container rounded-2xl border border-outline-variant/50 shadow-2xl max-w-md w-full text-center space-y-4">
                <div className="w-16 h-16 rounded-2xl bg-surface-container-high flex items-center justify-center text-on-surface-variant border border-outline-variant/50">
                  <FileText className="w-8 h-8 text-stitch-primary" />
                </div>
                <div>
                  <h4 className="text-base font-bold text-on-surface">{activeFile.title}</h4>
                  <p className="text-xs text-on-surface-variant font-mono mt-1 truncate max-w-xs">
                    {activeFile.originalFilename || activeFile.title}
                  </p>
                  {activeFile.sizeFormatted && (
                    <p className="text-xs text-stitch-primary font-semibold mt-1">
                      {activeFile.sizeFormatted}
                    </p>
                  )}
                </div>
                <p className="text-xs text-on-surface-variant max-w-sm">
                  In-browser preview is not supported for this file format. You can download or open it with your operating system&apos;s default application.
                </p>
                <div className="flex items-center gap-3 pt-2">
                  <a
                    href={activeFile.fallbackUrl || activeFile.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold text-on-surface transition-colors flex items-center gap-1.5 border border-outline-variant/50"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in Browser</span>
                  </a>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="px-4 py-2 rounded-xl bg-stitch-primary hover:bg-stitch-primary/90 text-xs font-semibold text-on-primary transition-colors flex items-center gap-1.5 shadow-sm"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download File</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer Details */}
        {(activeFile.notes || (activeFile.tags && activeFile.tags.length > 0) || activeFile.createdAt) && (
          <div className="px-5 py-3 border-t border-outline-variant/50 bg-surface-container-low/80 shrink-0 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex-1 min-w-0 space-y-1">
              {activeFile.notes && (
                <p className="text-on-surface-variant line-clamp-1 italic">
                  &ldquo;{activeFile.notes}&rdquo;
                </p>
              )}
              {activeFile.tags && activeFile.tags.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Tag className="w-3 h-3 text-on-surface-variant shrink-0" />
                  {activeFile.tags.map((t, idx) => (
                    <span
                      key={idx}
                      className="px-1.5 py-0.5 rounded bg-surface-container-high text-on-surface-variant text-[10px]"
                    >
                      #{t}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {activeFile.createdAt && (
              <div className="flex items-center gap-1 text-[11px] text-on-surface-variant shrink-0">
                <Calendar className="w-3 h-3" />
                <span suppressHydrationWarning>Uploaded: {formatDate(activeFile.createdAt)}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document === "undefined") {
    return modalNode;
  }

  return createPortal(modalNode, document.body);
}
