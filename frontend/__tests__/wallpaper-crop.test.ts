import {
  computeWallpaperDrawGeometry,
  resolveOutputDimensions,
} from "@/lib/comm/wallpaper-crop";

describe("Chat Wallpaper Crop & Fit Geometry", () => {
  it("computes cover vs contain dimensions cleanly and clamps zoom and pan", () => {
    const cover = computeWallpaperDrawGeometry({
      srcWidth: 1600,
      srcHeight: 900,
      outWidth: 800,
      outHeight: 800,
      fitMode: "cover",
      zoom: 5, // clamped to 3
      panX: 4, // clamped to 1
      panY: -4, // clamped to -1
    });

    expect(cover.clampedZoom).toBe(3);
    expect(cover.clampedPanX).toBe(1);
    expect(cover.clampedPanY).toBe(-1);
    expect(cover.dw).toBeGreaterThan(800);
    expect(cover.dh).toBe(2400);

    const contain = computeWallpaperDrawGeometry({
      srcWidth: 1920,
      srcHeight: 1080,
      outWidth: 900,
      outHeight: 1600,
      fitMode: "contain",
      zoom: 0.5, // clamped to 1
      panX: 0,
      panY: 0,
    });

    expect(contain.clampedZoom).toBe(1);
    expect(contain.dw).toBe(900);
    expect(contain.dh).toBeCloseTo(506.25, 1);
    expect(contain.dx).toBe(0);
    expect(contain.dy).toBeGreaterThan(0);
  });

  it("resolves target dimensions accurately across aspect presets", () => {
    expect(resolveOutputDimensions(1920, 1080, "16:10", 1600)).toEqual({
      width: 1600,
      height: 1000,
    });
    expect(resolveOutputDimensions(1000, 1000, "9:16", 1600)).toEqual({
      width: 900,
      height: 1600,
    });
    expect(resolveOutputDimensions(1200, 900, "original", 1200)).toEqual({
      width: 1200,
      height: 900,
    });
  });
});
