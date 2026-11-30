/**
 * "Cerca de acá": las líneas que pasan cerca de un punto y cuándo llega el próximo bus de cada una. Usa el mismo
 * motor que ¿Cuándo salgo? (departure.ts), con el punto como parada. Es puro: corre en el teléfono.
 */
import { stopOptions, type Catalog, type Pass, type RouteKey, type StopOption } from "./bus-catalog";
import { CFG, etas, indexPasses, trackBuses, type BusEta, type LiveBus, type TripIndex } from "./departure";
import type { LngLat } from "./geo";

// Unas tres cuadras: lo que alguien camina para tomar un colectivo sin pensarlo mucho.
export const NEARBY_RADIUS_M = 300;

export type Tracks = ReturnType<typeof trackBuses>;

export interface NearbyArea {
  at: LngLat;
  options: StopOption[];
  trip: TripIndex;
  /** Pasada (`key|s`) → opción a la que pertenece. */
  optionOf: Map<string, StopOption>;
}

export interface NearbyLine {
  option: StopOption;
  /** Las próximas llegadas de esta opción, la más temprana primero (como mucho tres). */
  next: BusEta[];
}

const passId = (p: Pick<Pass, "key" | "s">) => `${p.key}|${Math.round(p.s)}`;

/**
 * Las líneas que pasan a `radiusM` del punto, agrupadas como en ¿Cuándo salgo? (línea, destino y sentido). Con
 * `keys`, solo esos recorridos (los de una parada del VMT).
 */
export function nearbyArea(catalog: Catalog, at: LngLat, radiusM = NEARBY_RADIUS_M, keys?: ReadonlySet<RouteKey>): NearbyArea {
  const options = stopOptions(catalog, at, radiusM)
    .map((o) => (keys ? { ...o, routes: o.routes.filter((p) => keys.has(p.key)) } : o))
    .filter((o) => o.routes.length > 0);
  const optionOf = new Map<string, StopOption>();
  const passes: Pass[] = [];
  for (const o of options) {
    for (const p of o.routes) {
      // Una pasada cae en una sola opción: la primera, que es la más cercana dentro de su línea.
      if (optionOf.has(passId(p))) continue;
      optionOf.set(passId(p), o);
      passes.push(p);
    }
  }
  return { at, options, trip: indexPasses(passes), optionOf };
}

/**
 * Sigue a los buses del área entre una consulta y otra y arma, por opción, sus próximas llegadas. Devuelve también
 * el seguimiento nuevo, que hay que pasar en la próxima llamada (sin él, ningún bus tiene velocidad propia).
 */
export function nearbyArrivals(catalog: Catalog, area: NearbyArea, prev: Tracks, buses: LiveBus[], now: number, cfg = CFG): { tracks: Tracks; lines: NearbyLine[] } {
  const tracks = trackBuses(prev, buses, catalog, area.trip, now, cfg);
  const byOption = new Map<string, BusEta[]>();
  for (const e of etas(area.trip, catalog, tracks, now, cfg)) {
    const pass = area.trip.byKey.get(e.key)?.[e.pass];
    const option = pass && area.optionOf.get(passId(pass));
    if (!option) continue;
    const list = byOption.get(option.id) ?? [];
    if (list.length < 3) list.push(e);
    byOption.set(option.id, list);
  }
  const lines = area.options.map((option) => ({ option, next: byOption.get(option.id) ?? [] }));
  // Primero las que tienen un bus en camino, del más próximo al más lejano; después el resto, por número de línea.
  const first = (l: NearbyLine) => l.next[0]?.earlyAt ?? Infinity;
  lines.sort((a, b) => first(a) - first(b));
  return { tracks, lines };
}
