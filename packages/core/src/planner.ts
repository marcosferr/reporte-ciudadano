/**
 * Planificador de viajes A → B en colectivo: directo o con un trasbordo, con las caminatas. Es puro y corre en el
 * teléfono con el catálogo de recorridos: el servidor nunca sabe de dónde a dónde va nadie.
 *
 * Los tiempos son estimados: caminata a ritmo tranquilo, el viaje a la velocidad comercial (con paradas y semáforos)
 * y una espera fija por bus, que la pantalla reemplaza por la llegada en vivo del primero.
 */
import type { Catalog, CatalogRoute, RouteKey } from "./bus-catalog";
import { distanceM, forwardArc, nearProjections, pointAt, toLngLat, toXY, type LngLat } from "./geo";

export const PLAN_CFG = {
  /** Lo más que se camina hasta la primera parada o desde la última. */
  WALK_RADIUS_M: 700,
  /** Lo más que se camina en un trasbordo (cruzar la calle o ir a la paralela). */
  TRANSFER_RADIUS_M: 250,
  WALK_KMH: 4.5,
  /** Las calles no van en línea recta: la caminata real es más larga que la distancia. */
  WALK_DETOUR: 1.3,
  /** Velocidad comercial medida en el backtesting (de 6 a 20 h). */
  BUS_KMH: 15.8,
  /** Espera estimada por bus, sin datos en vivo. */
  WAIT_S: 8 * 60,
  /** Un trasbordo cuesta más que su espera: hay que bajarse, cruzar y estar atento. */
  TRANSFER_PENALTY_S: 4 * 60,
  /** Cada cuánto se busca dónde trasbordar a lo largo del primer recorrido. */
  TRANSFER_STEP_M: 120,
  /** Candidatos por punta: los recorridos más cercanos al origen y al destino. */
  MAX_CANDIDATES: 40,
  MAX_RESULTS: 5,
};

export interface WalkLeg { kind: "walk"; from: LngLat; to: LngLat; meters: number; seconds: number }
export interface BusLeg {
  kind: "bus"; key: RouteKey; route: CatalogRoute;
  board: LngLat; alight: LngLat; boardS: number; alightS: number;
  meters: number; seconds: number; waitSeconds: number;
}
export type Leg = WalkLeg | BusLeg;
export interface Journey { legs: Leg[]; seconds: number; transfers: number; walkMeters: number }

interface Pass { route: CatalogRoute; s: number; at: LngLat; offsetM: number }

const walk = (from: LngLat, to: LngLat, cfg: typeof PLAN_CFG): WalkLeg => {
  const meters = distanceM(from, to) * cfg.WALK_DETOUR;
  return { kind: "walk", from, to, meters, seconds: meters / (cfg.WALK_KMH / 3.6) };
};

/** Por dónde pasa cada recorrido cerca del punto (la pasada más cercana de cada vez que pasa). */
function passes(catalog: Catalog, at: LngLat, radiusM: number, limit: number): Pass[] {
  const [x, y] = toXY(catalog.frame, at);
  const out: Pass[] = [];
  for (const route of catalog.routes.values()) {
    for (const p of nearProjections(route.path, x, y, radiusM)) {
      out.push({ route, s: p.s, offsetM: p.offsetM, at: toLngLat(catalog.frame, pointAt(route.path, p.s)) });
    }
  }
  return out.sort((a, b) => a.offsetM - b.offsetM).slice(0, limit * 3);
}

/** Metros sobre el recorrido de subir a bajar; `null` si para llegar habría que ir para atrás. */
function ride(route: CatalogRoute, from: number, to: number): number | null {
  const d = forwardArc(route.path, from, to);
  return d > 0 ? d : null;
}

function busLeg(route: CatalogRoute, board: Pass | { s: number; at: LngLat }, alight: { s: number; at: LngLat }, meters: number, cfg: typeof PLAN_CFG, wait: (k: RouteKey) => number): BusLeg {
  return {
    kind: "bus", key: route.key, route, board: board.at, alight: alight.at, boardS: board.s, alightS: alight.s,
    meters, seconds: meters / (cfg.BUS_KMH / 3.6), waitSeconds: wait(route.key),
  };
}

function total(legs: Leg[], cfg: typeof PLAN_CFG): number {
  const buses = legs.filter((l): l is BusLeg => l.kind === "bus");
  return legs.reduce((s, l) => s + l.seconds, 0) + buses.reduce((s, l) => s + l.waitSeconds, 0) + (buses.length - 1) * cfg.TRANSFER_PENALTY_S;
}

/** El mismo número de línea de la misma empresa: no sirve trasbordar entre sus ramales. */
const sameLine = (a: CatalogRoute, b: CatalogRoute) =>
  a.companyCode === b.companyCode && (a.line?.split(/\s*-\s*/)[0] ?? a.route) === (b.line?.split(/\s*-\s*/)[0] ?? b.route);

/** Una opción por línea (o par de líneas): de los ramales de la misma línea, el más rápido. */
const journeyId = (j: Journey) => j.legs.filter((l): l is BusLeg => l.kind === "bus").map((l) => `${l.route.companyCode}|${l.route.line?.split(/\s*-\s*/)[0] ?? l.route.route}`).join(">");

/**
 * Las mejores formas de ir de `from` a `to`, de la más rápida a la más lenta. `wait(key)`: segundos estimados hasta
 * el próximo bus de ese recorrido (sin datos en vivo, `WAIT_S`).
 */
export function planTrips(catalog: Catalog, from: LngLat, to: LngLat, { wait, cfg = PLAN_CFG }: { wait?: (key: RouteKey) => number; cfg?: typeof PLAN_CFG } = {}): Journey[] {
  const waitFor = wait ?? (() => cfg.WAIT_S);
  const direct = walk(from, to, cfg);
  const boards = passes(catalog, from, cfg.WALK_RADIUS_M, cfg.MAX_CANDIDATES);
  const alights = passes(catalog, to, cfg.WALK_RADIUS_M, cfg.MAX_CANDIDATES);
  const best = new Map<string, Journey>();
  const keep = (legs: Leg[]) => {
    const buses = legs.filter((l) => l.kind === "bus").length;
    const j: Journey = { legs, seconds: total(legs, cfg), transfers: buses - 1, walkMeters: legs.reduce((s, l) => s + (l.kind === "walk" ? l.meters : 0), 0) };
    const id = journeyId(j);
    const old = best.get(id);
    if (!old || j.seconds < old.seconds) best.set(id, j);
  };

  // Directos: un recorrido que pasa cerca de los dos puntos, en ese orden.
  const alightsByKey = new Map<RouteKey, Pass[]>();
  for (const a of alights) alightsByKey.set(a.route.key, [...(alightsByKey.get(a.route.key) ?? []), a]);
  for (const b of boards) {
    for (const a of alightsByKey.get(b.route.key) ?? []) {
      const m = ride(b.route, b.s, a.s);
      if (m === null) continue;
      keep([walk(from, b.at, cfg), busLeg(b.route, b, a, m, cfg, waitFor), walk(a.at, to, cfg)]);
    }
  }

  // Con un trasbordo: el primer recorrido hasta donde pasa cerca el segundo, que sigue hasta el destino.
  const firsts = dedupeByRoute(boards).slice(0, cfg.MAX_CANDIDATES);
  const seconds = dedupeByRoute(alights).slice(0, cfg.MAX_CANDIDATES);
  for (const b of firsts) {
    if (alightsByKey.has(b.route.key)) continue;
    const path = b.route.path;
    const end = path.closed ? b.s + path.length : path.length;
    for (const a of seconds) {
      if (a.route.key === b.route.key || sameLine(a.route, b.route)) continue;
      let found: { s1: number; s2: number; d: number } | null = null;
      for (let s = b.s + cfg.TRANSFER_STEP_M; s < end; s += cfg.TRANSFER_STEP_M) {
        const [x, y] = pointAt(path, s);
        for (const p of nearProjections(a.route.path, x, y, cfg.TRANSFER_RADIUS_M)) {
          if (ride(a.route, p.s, a.s) === null) continue;
          // El primer lugar donde se cruzan: bajarse antes es viajar menos en el primero sin alargar el segundo.
          found = { s1: s, s2: p.s, d: p.offsetM };
          break;
        }
        if (found) break;
      }
      if (!found) continue;
      const m1 = ride(b.route, b.s, found.s1), m2 = ride(a.route, found.s2, a.s);
      if (m1 === null || m2 === null) continue;
      const off = toLngLat(catalog.frame, pointAt(path, found.s1));
      const on = toLngLat(catalog.frame, pointAt(a.route.path, found.s2));
      keep([
        walk(from, b.at, cfg), busLeg(b.route, b, { s: found.s1, at: off }, m1, cfg, waitFor),
        walk(off, on, cfg), busLeg(a.route, { s: found.s2, at: on }, a, m2, cfg, waitFor), walk(a.at, to, cfg),
      ]);
    }
  }

  const out = [...best.values()].sort((a, b) => a.seconds - b.seconds);
  // Si caminar es más rápido que cualquier colectivo, se dice (no se propone caminar más de 2 km).
  if (direct.meters <= 2000 && (!out.length || direct.seconds < out[0].seconds)) out.unshift({ legs: [direct], seconds: direct.seconds, transfers: 0, walkMeters: direct.meters });
  return out.slice(0, cfg.MAX_RESULTS);
}

/** De cada recorrido, su pasada más cercana. */
function dedupeByRoute(ps: Pass[]): Pass[] {
  const seen = new Set<RouteKey>();
  return ps.filter((p) => (seen.has(p.route.key) ? false : (seen.add(p.route.key), true)));
}

/** Los puntos del recorrido entre subir y bajar, para dibujar el tramo en el mapa. */
export function legCoords(catalog: Catalog, leg: BusLeg, stepM = 40): LngLat[] {
  const out: LngLat[] = [];
  const len = forwardArc(leg.route.path, leg.boardS, leg.alightS);
  for (let d = 0; d < len; d += stepM) out.push(toLngLat(catalog.frame, pointAt(leg.route.path, leg.boardS + d)));
  out.push(leg.alight);
  return out;
}

