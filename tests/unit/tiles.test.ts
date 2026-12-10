import { describe, expect, it } from "vitest";

import { coord } from "../../src/engine/grid";
import { createTerrainMap, TERRAIN_TYPES, withTile } from "../../src/engine/terrain";
import { worldToScreen } from "../../src/render/iso";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  TILE_HEIGHT,
  TILE_WIDTH,
  blockLevelLines,
  blockSideFaces,
  MIN_VISIBLE_HEIGHT,
  centerCameraOnBounds,
  visibleViewport,
  clampZoom,
  createCamera,
  diamondCorners,
  diamondPoints,
  gridBounds,
  panCamera,
  pickTile,
  shadeColor,
  terrainStyle,
  terrainVariant,
  tileDecorations,
  worldFromScreen,
  zoomCameraAt,
} from "../../src/render/tiles";

describe("terrain palette", () => {
  it("provides a style for every engine terrain type", () => {
    for (const type of TERRAIN_TYPES) {
      const style = terrainStyle(type);
      expect(style.top).toBeTypeOf("number");
      expect(style.side).toBeTypeOf("number");
      expect(style.edge).toBeTypeOf("number");
    }
  });
});

describe("shadeColor", () => {
  it("darkens each channel and keeps the packed shape", () => {
    expect(shadeColor(0x808080, 0.5)).toBe(0x404040);
  });

  it("clamps channels to 0..255", () => {
    expect(shadeColor(0xffffff, 4)).toBe(0xffffff);
    expect(shadeColor(0x000000, 4)).toBe(0x000000);
  });
});

describe("tile geometry", () => {
  it("returns diamond corners in N/E/S/W order", () => {
    const [north, east, south, west] = diamondCorners({ x: 100, y: 200 });
    expect(north).toEqual({ x: 100, y: 200 - TILE_HEIGHT / 2 });
    expect(east).toEqual({ x: 100 + TILE_WIDTH / 2, y: 200 });
    expect(south).toEqual({ x: 100, y: 200 + TILE_HEIGHT / 2 });
    expect(west).toEqual({ x: 100 - TILE_WIDTH / 2, y: 200 });
  });

  it("flattens the diamond into a point list", () => {
    const points = diamondPoints({ x: 0, y: 0 });
    expect(points).toHaveLength(8);
    expect(points.slice(0, 2)).toEqual([0, -TILE_HEIGHT / 2]);
  });

  it("builds two elevation faces that reach the ground plane", () => {
    const [left, right] = blockSideFaces({ x: 0, y: 0 }, TILE_HEIGHT);
    expect(left).toHaveLength(8);
    expect(right).toHaveLength(8);
    // The base south corner of each face is lifted by the full block height.
    expect(left[5]).toBe(TILE_HEIGHT / 2 + TILE_HEIGHT);
    expect(right[7]).toBe(TILE_HEIGHT / 2 + TILE_HEIGHT);
  });
});

describe("camera", () => {
  it("clamps zoom into the allowed range", () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("pans by a screen-space delta without changing zoom", () => {
    const camera = createCamera(1.5);
    const moved = panCamera(camera, 12, -8);
    expect(moved).toEqual({ x: 12, y: -8, scale: 1.5 });
    expect(camera).toEqual({ x: 0, y: 0, scale: 1.5 });
  });

  it("keeps the pointer anchored while zooming", () => {
    const camera = { x: 10, y: 20, scale: 1 };
    const pointer = { x: 100, y: 50 };
    const worldX = (pointer.x - camera.x) / camera.scale;
    const worldY = (pointer.y - camera.y) / camera.scale;

    const zoomed = zoomCameraAt(camera, 2, pointer);
    expect(zoomed.scale).toBe(2);
    expect(zoomed.x + worldX * zoomed.scale).toBeCloseTo(pointer.x, 6);
    expect(zoomed.y + worldY * zoomed.scale).toBeCloseTo(pointer.y, 6);
  });

  it("shifts the frame down by the HUD inset", () => {
    // T219 — the board is framed into the clear field above the dock, not under
    // it: the same bounds centred in a 400px viewport one 200px inset down.
    const bounds = { minX: -100, minY: -50, maxX: 100, maxY: 50 };
    const open = centerCameraOnBounds(bounds, 800, 400, 1);
    const docked = centerCameraOnBounds(bounds, 800, 400, 1, 200);
    expect(docked.x).toBe(open.x);
    expect(docked.y - open.y).toBe(200);
  });

  it("centres bounds in the viewport", () => {
    const camera = centerCameraOnBounds(
      { minX: -100, minY: -50, maxX: 100, maxY: 50 },
      800,
      600,
      1,
    );
    // The bounds centre (0, 0) maps to the viewport centre.
    expect(camera.x).toBe(400);
    expect(camera.y).toBe(300);
  });

  it("computes grid bounds that contain the corner tiles", () => {
    const bounds = gridBounds(2, 2);
    expect(bounds.minX).toBeLessThan(bounds.maxX);
    expect(bounds.minY).toBeLessThan(bounds.maxY);
    // The east-most tile centre sits on the +x edge, one half-tile from maxX.
    expect(bounds.maxX).toBeCloseTo(TILE_WIDTH, 6);
  });
});

describe("worldFromScreen", () => {
  it("inverts the camera pan and zoom", () => {
    const camera = { x: 40, y: 20, scale: 2 };
    expect(worldFromScreen(camera, { x: 100, y: 60 })).toEqual({ x: 30, y: 20 });
  });
});

describe("pickTile", () => {
  it("finds the tile under its projected centre", () => {
    const map = createTerrainMap(3, 3, "field");
    const center = worldToScreen(1, 1, 0);
    expect(pickTile(map, center)).toEqual(coord(1, 1));
  });

  it("returns null for a point outside the battlefield", () => {
    const map = createTerrainMap(3, 3, "field");
    expect(pickTile(map, { x: 9999, y: 9999 })).toBeNull();
  });

  it("picks a raised tile on its lifted top face", () => {
    const map = withTile(createTerrainMap(3, 3, "field"), coord(1, 1), {
      terrain: "field",
      height: 2,
    });
    const raisedCenter = worldToScreen(1, 1, 2);
    expect(pickTile(map, raisedCenter)).toEqual(coord(1, 1));
    // The ground projection of the same tile is also inside its (raised) face?
    // No — a raised tile is lifted up-screen, so the ground point is below it.
    expect(pickTile(map, worldToScreen(1, 1, 0))).not.toEqual(coord(1, 1));
  });

  it("prefers the front-most tile when diamonds share a corner", () => {
    const map = createTerrainMap(3, 3, "field");
    // The point where (0,0) S, (1,0) W, (0,1) E and (1,1) N corners meet.
    const corner = worldToScreen(0.5, 0.5, 0);
    expect(pickTile(map, corner)).toEqual(coord(1, 1));
  });
});

describe("terrain decoration", () => {
  it("renders a distinct detail set for every terrain type", () => {
    const signatures = new Set(TERRAIN_TYPES.map((type) => JSON.stringify(tileDecorations(type))));
    expect(signatures.size).toBe(TERRAIN_TYPES.length);
  });

  it("gives every terrain finite geometry with positive sizes", () => {
    for (const type of TERRAIN_TYPES) {
      const ops = tileDecorations(type);
      expect(ops.length).toBeGreaterThan(0);
      for (const op of ops) {
        if (op.kind === "circle") {
          expect(Number.isFinite(op.x)).toBe(true);
          expect(Number.isFinite(op.y)).toBe(true);
          expect(op.radius).toBeGreaterThan(0);
        } else {
          expect(op.points.length).toBeGreaterThanOrEqual(op.kind === "poly" ? 6 : 4);
          for (const value of op.points) {
            expect(Number.isFinite(value)).toBe(true);
          }
        }
      }
    }
  });

  it("covers the terrain landmarks called out by T080", () => {
    const kinds = (type: (typeof TERRAIN_TYPES)[number]): Set<string> =>
      new Set(tileDecorations(type).map((op) => op.kind));
    // Fields and roads are flat; woods and villages add raised props; rivers
    // run as ripples; redoubts are earthworks.
    expect(kinds("wood").has("circle")).toBe(true);
    expect(kinds("village").has("poly")).toBe(true);
    expect(kinds("river").has("line")).toBe(true);
    expect(kinds("redoubt").has("poly")).toBe(true);
    expect(kinds("redoubt").has("circle")).toBe(true);
  });

  it("varies deterministically with the variant index", () => {
    expect(tileDecorations("wood", { variant: 0 })).toEqual(
      tileDecorations("wood", { variant: 0 }),
    );
    expect(tileDecorations("wood", { variant: 0 })).not.toEqual(
      tileDecorations("wood", { variant: 1 }),
    );
  });

  it("hashes tile coordinates into a stable 0–3 variation range", () => {
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const variant = terrainVariant(x, y);
        expect(variant).toBeGreaterThanOrEqual(0);
        expect(variant).toBeLessThan(4);
        expect(variant).toBe(terrainVariant(x, y));
      }
    }
  });
});

describe("blockLevelLines", () => {
  it("draws an internal band per elevation step above the ground", () => {
    const bands = blockLevelLines({ x: 0, y: 0 }, 4);
    expect(bands).toHaveLength(3);
    for (const band of bands) {
      expect(band).toHaveLength(6);
    }
  });

  it("is empty for flat and single-level tiles", () => {
    expect(blockLevelLines({ x: 0, y: 0 }, 0)).toEqual([]);
    expect(blockLevelLines({ x: 0, y: 0 }, 1)).toEqual([]);
  });
});

describe("visibleViewport — the HUD dock is not field (T219)", () => {
  it("shrinks the framed height by the inset and offsets it", () => {
    expect(visibleViewport(1200, 800, { top: 0, bottom: 240 })).toEqual({
      width: 1200,
      height: 560,
      offsetY: 0,
    });
  });

  it("accounts for a top inset as well", () => {
    const view = visibleViewport(1200, 800, { top: 60, bottom: 140 });
    expect(view.height).toBe(600);
    expect(view.offsetY).toBe(60);
  });

  it("never collapses below the floor", () => {
    const view = visibleViewport(800, 300, { top: 100, bottom: 300 });
    expect(view.height).toBe(MIN_VISIBLE_HEIGHT);
  });
});
