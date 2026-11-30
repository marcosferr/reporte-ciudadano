import { describe, expect, it } from "vitest";
import { distanceM, type LngLat } from "../src/geo";
import { observeRoute, splitTrips, type ObservedPoint } from "../src/observed-routes";
import { at } from "./transit-fixtures";

const T0 = Date.parse("2026-11-02T10:00:00Z");
const MIN = 60_000;
const DAYS = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"];

/** Un viaje de 10 km hacia el este por y=0, un punto por minuto (~400 m), con un desvío opcional entre x=3000 y x=5000. */
function trip(busId: number, day: number, detour: boolean, dy = 0): ObservedPoint[] {
  const xs = Array.from({ length: 26 }, (_, i) => i * 400);
  return xs.flatMap((x, i) => {
    const t = T0 + day * 86_400_000 + busId * 3 * 3_600_000 + i * MIN;
    const y = detour && x > 3000 && x < 5000 ? 600 : dy;
    return [{ t, busId, day: DAYS[day], at: at(x, y) }];
  });
}

const declared: LngLat[] = [at(0, 0), at(10_000, 0)];
/** Distancia del punto al trazado (con los tramos densificados cada ~1/100 de su largo). */
const minDist = (coords: LngLat[], p: LngLat) => Math.min(...coords.slice(1).flatMap((b, i) => {
  const a = coords[i];
  return Array.from({ length: 101 }, (_, k): LngLat => [a[0] + ((b[0] - a[0]) * k) / 100, a[1] + ((b[1] - a[1]) * k) / 100]);
}).map((c) => distanceM(c, p)));

describe("recorridos observados", () => {
  it("corta los viajes cuando el bus deja de reportar", () => {
    const a = trip(1, 0, false), b = trip(1, 1, false);
    expect(splitTrips([...b, ...a]).map((t) => t.length)).toEqual([26, 26]);
  });

  it("reemplaza un desvío habitual y respeta el resto del trazado", () => {
    const points = [1, 2, 3, 4].flatMap((bus) => DAYS.map((_, d) => trip(bus, d, true))).flat();
    const r = observeRoute(points, declared)!;
    expect(r.kind).toBe("patched");
    expect(r.detours).toBe(1);
    expect(r.buses).toBe(4);
    expect(r.days).toBe(5);
    // Pasa por el desvío (y=600) y ya no por la calle declarada en ese tramo.
    expect(minDist(r.coords, at(4000, 600))).toBeLessThan(10);
    expect(minDist(r.coords, at(4000, 0))).toBeGreaterThan(400);
    // Fuera del desvío sigue el declarado de punta a punta.
    expect(distanceM(r.coords[0], at(0, 0))).toBeLessThan(5);
    expect(distanceM(r.coords.at(-1)!, at(10_000, 0))).toBeLessThan(5);
  });

  it("un desvío de un solo bus no cambia el recorrido", () => {
    const points = [...[1, 2, 3, 4].flatMap((bus) => DAYS.map((_, d) => trip(bus, d, false))).flat(), ...trip(9, 0, true)];
    const r = observeRoute(points, declared)!;
    expect(r.detours).toBe(0);
    expect(minDist(r.coords, at(4000, 0))).toBeLessThan(5);
  });

  it("si los buses van por otro lado o no hay declarado, arma el recorrido con el viaje típico", () => {
    const points = [1, 2, 3].flatMap((bus) => DAYS.map((_, d) => trip(bus, d, false, 2000))).flat();
    for (const r of [observeRoute(points, declared)!, observeRoute(points, null)!]) {
      expect(r.kind).toBe("rebuilt");
      expect(minDist(r.coords, at(5000, 2000))).toBeLessThan(250);
      expect(minDist(r.coords, at(5000, 0))).toBeGreaterThan(1500);
    }
    expect(observeRoute(points, declared)!.matchShare).toBe(0);
  });

  it("un bus que va y vuelve sin esperar en la terminal da un solo sentido", () => {
    const outAndBack = (bus: number, d: number) => {
      const go = trip(bus, d, false, 2000);
      const back = go.map((p, i) => ({ ...p, t: go.at(-1)!.t + (i + 1) * MIN, at: go[go.length - 1 - i].at }));
      return [...go, ...back];
    };
    const r = observeRoute([1, 2, 3].flatMap((b) => DAYS.map((_, d) => outAndBack(b, d))).flat(), null)!;
    // ~10 km de ida, no 20 de ida y vuelta.
    const km = r.coords.slice(1).reduce((s, c, i) => s + distanceM(r.coords[i], c), 0) / 1000;
    expect(km).toBeGreaterThan(9);
    expect(km).toBeLessThan(11);
  });

  it("sin datos no dice nada", () => {
    expect(observeRoute([], declared)).toBeNull();
  });
});
