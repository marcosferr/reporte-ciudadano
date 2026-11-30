import { describe, expect, it } from "vitest";
import { buildCatalog } from "../src/bus-catalog";
import { legCoords, planTrips, type BusLeg } from "../src/planner";
import { at, file, route } from "./transit-fixtures";

// El 41 va al este por y=0 y el 14 vuelve al oeste por la misma calle; el 12 va al norte por x=8000.
const catalog = buildCatalog(file([
  route(22, "0a01", [[0, 0], [10_000, 0]], { line: "41 - 1", to: "ASUNCIÓN" }),
  route(22, "0a02", [[10_000, 0], [0, 0]], { line: "14 - 1", to: "LAMBARÉ" }),
  route(8, "0b01", [[8000, -5000], [8000, 5000]], { line: "12", to: "LUQUE" }),
]));
const lines = (legs: { kind: string }[]) => legs.filter((l): l is BusLeg => l.kind === "bus").map((l) => l.route.line);

describe("planificador de viajes", () => {
  it("encuentra el directo en el sentido correcto", () => {
    const [best] = planTrips(catalog, at(1000, 100), at(7000, 100));
    expect(lines(best.legs)).toEqual(["41 - 1"]);
    const bus = best.legs[1] as BusLeg;
    expect(bus.meters).toBeGreaterThan(5500);
    expect(bus.meters).toBeLessThan(6500);
    expect(best.transfers).toBe(0);
  });

  it("combina dos líneas con un trasbordo donde se cruzan", () => {
    const js = planTrips(catalog, at(1000, 100), at(8100, 4000));
    const t = js.find((j) => j.transfers === 1)!;
    expect(lines(t.legs)).toEqual(["41 - 1", "12"]);
    // Se baja del 41 cerca del cruce con el 12 (x≈8000).
    const first = t.legs[1] as BusLeg;
    expect(Math.abs(first.alightS - 8000)).toBeLessThan(400);
    expect(legCoords(catalog, first).length).toBeGreaterThan(10);
  });

  it("si está cerca, caminar es la primera opción", () => {
    const [best] = planTrips(catalog, at(0, 0), at(300, 0));
    expect(best.legs.map((l) => l.kind)).toEqual(["walk"]);
  });

  it("usa la espera en vivo del primer bus si la tiene", () => {
    const slow = planTrips(catalog, at(1000, 100), at(7000, 100), { wait: () => 30 * 60 });
    const fast = planTrips(catalog, at(1000, 100), at(7000, 100), { wait: () => 60 });
    const bus = (j: typeof slow) => j.find((x) => x.legs.some((l) => l.kind === "bus"))!;
    expect(bus(slow).seconds - bus(fast).seconds).toBeCloseTo(29 * 60, 0);
  });
});
