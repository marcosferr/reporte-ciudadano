import { describe, expect, it } from "vitest";
import { buildCatalog } from "../src/bus-catalog";
import type { LiveBus } from "../src/departure";
import { nearbyArea, nearbyArrivals, type Tracks } from "../src/nearby";
import { at, file, route } from "./transit-fixtures";

const T0 = Date.parse("2026-10-12T10:00:00Z");

// El 41 va hacia el este por y=0; el 12 hacia el norte por x=0; el 99 pasa lejos, por y=2000.
const catalog = buildCatalog(file([
  route(22, "00a1", [[-5000, 0], [5000, 0]]),
  route(8, "0200", [[0, -5000], [0, 5000]], { line: "12", to: "LUQUE" }),
  route(5, "0300", [[-5000, 2000], [5000, 2000]], { line: "99" }),
]));

const bus = (id: number, x: number, y: number, t: number, extra: Partial<LiveBus>): LiveBus => ({
  id, companyCode: 22, route: "00a1", line: "41 - 1", coordinates: at(x, y), at: t, speed: 20, ...extra,
});

describe("cerca de acá", () => {
  it("lista las líneas que pasan a 300 m y deja afuera las lejanas", () => {
    const area = nearbyArea(catalog, at(0, 100));
    expect(area.options.map((o) => o.line).sort()).toEqual(["12", "41"]);
  });

  it("en una parada, solo los recorridos que pasan por ella", () => {
    const area = nearbyArea(catalog, at(0, 100), 300, new Set(["8:0200"]));
    expect(area.options.map((o) => o.line)).toEqual(["12"]);
  });

  it("ordena primero las líneas con un bus en camino y da su llegada", () => {
    const area = nearbyArea(catalog, at(0, 50));
    let tracks: Tracks = new Map();
    // Un bus del 41 se acerca desde el oeste; el 12 no tiene buses.
    for (const [i, x] of [-2000, -1800, -1600].entries()) {
      tracks = nearbyArrivals(catalog, area, tracks, [bus(1, x, 3, T0 + i * 30_000, {})], T0 + i * 30_000).tracks;
    }
    const { lines } = nearbyArrivals(catalog, area, tracks, [bus(1, -1400, 3, T0 + 90_000, {})], T0 + 90_000);
    expect(lines[0].option.line).toBe("41");
    expect(lines[0].next).toHaveLength(1);
    expect(lines[0].next[0].earlyAt).toBeGreaterThan(T0 + 90_000);
    expect(lines.find((l) => l.option.line === "12")?.next).toEqual([]);
  });

  it("un bus que ya pasó no figura como próximo", () => {
    const area = nearbyArea(catalog, at(0, 50));
    let tracks: Tracks = new Map();
    for (const [i, x] of [600, 800, 1000].entries()) {
      tracks = nearbyArrivals(catalog, area, tracks, [bus(2, x, 3, T0 + i * 30_000, {})], T0 + i * 30_000).tracks;
    }
    const { lines } = nearbyArrivals(catalog, area, tracks, [bus(2, 1200, 3, T0 + 90_000, {})], T0 + 90_000);
    expect(lines.find((l) => l.option.line === "41")?.next).toEqual([]);
  });
});
