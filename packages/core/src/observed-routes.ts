/**
 * Recorridos observados: lo que hacen los buses según el GPS del VMT, para corregir los recorridos publicados (que en
 * su mayoría son la carga inicial de enero de 2025). Es puro: lo usan el script local y la Lambda RoutesObserver.
 *
 * Con un punto por minuto por bus (~400 m entre puntos):
 * - Con recorrido declarado, se respeta el trazado donde los buses van por él y se reemplazan solo los desvíos
 *   habituales: tramos en los que el bus se aleja más de `OFF_M` y vuelve más adelante, repetidos por varios buses
 *   en varios días. El desvío se dibuja con los puntos del bus, así que sus esquinas quedan aproximadas.
 * - Sin recorrido declarado, o si casi nada coincide con él (los buses de ese recorrido hacen otro camino), se arma
 *   entero con el viaje más representativo.
 */
import { makeFrame, preparePolyline, toLngLat, toXY, type Frame, type LngLat, type Polyline } from "./geo";

export const OBS_CFG = {
  /** Más lejos que esto del recorrido declarado, el bus está fuera de él. */
  OFF_M: 150,
  /** Un desvío se agrupa con otros que salen y vuelven a menos de esto del mismo lugar. */
  BIN_M: 300,
  MIN_BUSES: 3,
  /** Días mínimos con el desvío: el mayor entre 3 y esta parte de los días con datos. */
  MIN_DAYS: 3,
  MIN_DAYS_SHARE: 0.2,
  /** Menos coincidencia que esto con lo declarado: los buses hacen otro camino y se arma desde cero. */
  REBUILD_MATCH: 0.4,
  /**
   * Un viaje se corta si el bus no reporta en movimiento en este tiempo: casi siempre es la espera en la terminal,
   * entre la ida y la vuelta (los semáforos y el tránsito rara vez lo frenan tanto).
   */
  TRIP_GAP_MS: 5 * 60_000,
  /** Puntos mínimos de un viaje para armar un recorrido desde cero (~20 min). */
  MIN_TRIP_POINTS: 20,
  /** Celdas de esto (m) para el viaje más representativo. */
  CELL_M: 100,
};

export interface ObservedPoint { t: number; busId: number; day: string; at: LngLat }

export interface ObservedRoute {
  coords: LngLat[];
  kind: "patched" | "rebuilt";
  /** Parte de las posiciones que caen sobre el recorrido declarado (1 sin declarado: no se compara). */
  matchShare: number;
  detours: number;
  buses: number;
  days: number;
}

// ---------- Índice de tramos para proyectar millones de puntos ----------

interface SegIndex { line: Polyline; cell: number; cells: Map<string, number[]> }

function segIndex(line: Polyline, cell = 200): SegIndex {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < line.xs.length - 1; i++) {
    const x0 = Math.min(line.xs[i], line.xs[i + 1]), x1 = Math.max(line.xs[i], line.xs[i + 1]);
    const y0 = Math.min(line.ys[i], line.ys[i + 1]), y1 = Math.max(line.ys[i], line.ys[i + 1]);
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++) {
      for (let cy = Math.floor(y0 / cell); cy <= Math.floor(y1 / cell); cy++) {
        const k = `${cx}|${cy}`;
        const list = cells.get(k);
        if (list) list.push(i);
        else cells.set(k, [i]);
      }
    }
  }
  return { line, cell, cells };
}

/** `s` sobre la línea si el punto está a `maxM` o menos; si no, `null`. */
function nearS(idx: SegIndex, x: number, y: number, maxM: number): number | null {
  const { line, cell } = idx;
  const r = Math.ceil(maxM / cell);
  const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
  let best = Infinity, bestS = 0;
  const seen = new Set<number>();
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (const i of idx.cells.get(`${cx + dx}|${cy + dy}`) ?? []) {
        if (seen.has(i)) continue;
        seen.add(i);
        const ax = line.xs[i], ay = line.ys[i], bx = line.xs[i + 1], by = line.ys[i + 1];
        const vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
        const t = len2 ? Math.min(1, Math.max(0, ((x - ax) * vx + (y - ay) * vy) / len2)) : 0;
        const d = Math.hypot(x - (ax + t * vx), y - (ay + t * vy));
        if (d < best) {
          best = d;
          bestS = line.cum[i] + t * (line.cum[i + 1] - line.cum[i]);
        }
      }
    }
  }
  return best <= maxM ? bestS : null;
}

/** Los vértices de la línea entre `s0` y `s1` (en metros del marco), con los extremos interpolados. */
function sliceXY(line: Polyline, s0: number, s1: number): [number, number][] {
  const at = (s: number): [number, number] => {
    let i = 0;
    while (i < line.cum.length - 2 && line.cum[i + 1] < s) i++;
    const seg = line.cum[i + 1] - line.cum[i];
    const t = seg > 0 ? Math.min(1, Math.max(0, (s - line.cum[i]) / seg)) : 0;
    return [line.xs[i] + t * (line.xs[i + 1] - line.xs[i]), line.ys[i] + t * (line.ys[i + 1] - line.ys[i])];
  };
  const out: [number, number][] = [at(s0)];
  for (let i = 0; i < line.cum.length; i++) if (line.cum[i] > s0 && line.cum[i] < s1) out.push([line.xs[i], line.ys[i]]);
  out.push(at(s1));
  return out;
}

// ---------- Viajes ----------

/** Corta las posiciones de cada bus en viajes (ordenados por hora). */
export function splitTrips(points: ObservedPoint[], cfg = OBS_CFG): ObservedPoint[][] {
  const byBus = new Map<number, ObservedPoint[]>();
  for (const p of points) {
    const list = byBus.get(p.busId);
    if (list) list.push(p);
    else byBus.set(p.busId, [p]);
  }
  const trips: ObservedPoint[][] = [];
  for (const list of byBus.values()) {
    list.sort((a, b) => a.t - b.t);
    let cur: ObservedPoint[] = [];
    for (const p of list) {
      if (cur.length && p.t - cur[cur.length - 1].t > cfg.TRIP_GAP_MS) {
        trips.push(cur);
        cur = [];
      }
      cur.push(p);
    }
    if (cur.length) trips.push(cur);
  }
  return trips;
}

interface Detour { sA: number; sB: number; pts: [number, number][]; busId: number; day: string }

/**
 * Recorrido observado de un recorrido (empresa y ruta) a partir de sus posiciones. `declared`: el trazado publicado,
 * o `null`. Devuelve `null` si no hay datos suficientes para decir algo.
 */
export function observeRoute(points: ObservedPoint[], declared: LngLat[] | LngLat[][] | null, cfg = OBS_CFG): ObservedRoute | null {
  if (!points.length) return null;
  const frame = makeFrame(points[0].at);
  const days = new Set(points.map((p) => p.day));
  const buses = new Set(points.map((p) => p.busId));
  const minDays = Math.max(cfg.MIN_DAYS, Math.ceil(days.size * cfg.MIN_DAYS_SHARE));
  const trips = splitTrips(points, cfg);
  const line = declared ? preparePolyline(frame, declared) : null;

  if (line && line.length > 0) {
    const idx = segIndex(line);
    let on = 0, total = 0;
    const detours: Detour[] = [];
    for (const trip of trips) {
      let lastOnS: number | null = null;
      let off: [number, number][] = [];
      for (const p of trip) {
        const [x, y] = toXY(frame, p.at);
        const s = nearS(idx, x, y, cfg.OFF_M);
        total++;
        if (s === null) {
          off.push([x, y]);
          continue;
        }
        on++;
        // Salió y volvió más adelante: un desvío (para atrás es la otra mano o el bus dio la vuelta).
        if (off.length && lastOnS !== null && s > lastOnS) detours.push({ sA: lastOnS, sB: s, pts: off, busId: p.busId, day: p.day });
        off = [];
        lastOnS = s;
      }
    }
    const matchShare = total ? on / total : 0;
    if (matchShare >= cfg.REBUILD_MATCH) {
      // Desvíos habituales: muchos buses salen y vuelven por los mismos lugares, en varios días.
      const groups = new Map<string, Detour[]>();
      for (const d of detours) {
        const k = `${Math.round(d.sA / cfg.BIN_M)}|${Math.round(d.sB / cfg.BIN_M)}`;
        const g = groups.get(k);
        if (g) g.push(d);
        else groups.set(k, [d]);
      }
      const habitual = [...groups.values()]
        .filter((g) => new Set(g.map((d) => d.busId)).size >= cfg.MIN_BUSES && new Set(g.map((d) => d.day)).size >= minDays)
        .map((g) => {
          const rep = g.reduce((a, b) => (b.pts.length > a.pts.length ? b : a));
          // Sale y vuelve en el lugar típico del grupo, no en el del viaje elegido.
          const mid = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1];
          return { ...rep, sA: mid(g.map((d) => d.sA)), sB: mid(g.map((d) => d.sB)) };
        })
        .sort((a, b) => a.sA - b.sA);
      const xy: [number, number][] = [];
      let s = 0, used = 0;
      for (const d of habitual) {
        if (d.sA < s || d.sB <= d.sA) continue;
        xy.push(...sliceXY(line, s, d.sA), ...d.pts);
        s = d.sB;
        used++;
      }
      xy.push(...sliceXY(line, s, line.length));
      return { coords: dedupe(xy).map((p) => round(toLngLat(frame, p))), kind: "patched", matchShare, detours: used, buses: buses.size, days: days.size };
    }
    const rebuilt = representative(trips, frame, cfg, minDays);
    return rebuilt && { coords: rebuilt, kind: "rebuilt", matchShare, detours: 0, buses: buses.size, days: days.size };
  }
  const rebuilt = representative(trips, frame, cfg, minDays);
  return rebuilt && { coords: rebuilt, kind: "rebuilt", matchShare: 1, detours: 0, buses: buses.size, days: days.size };
}

/**
 * El viaje que más pasa por los lugares frecuentes (celdas por donde pasan varios buses en varios días): un viaje
 * completo y típico, no uno cortado ni uno que se fue a otro lado.
 */
function representative(allTrips: ObservedPoint[][], frame: Frame, cfg: typeof OBS_CFG, minDays: number): LngLat[] | null {
  const trips = allTrips.flatMap((t) => legs(t, frame));
  const cellOf = (p: ObservedPoint) => {
    const [x, y] = toXY(frame, p.at);
    return `${Math.floor(x / cfg.CELL_M)}|${Math.floor(y / cfg.CELL_M)}`;
  };
  const seen = new Map<string, { buses: Set<number>; days: Set<string> }>();
  for (const trip of trips) {
    for (const p of trip) {
      const k = cellOf(p);
      const c = seen.get(k) ?? { buses: new Set(), days: new Set() };
      c.buses.add(p.busId);
      c.days.add(p.day);
      seen.set(k, c);
    }
  }
  const frequent = new Set([...seen].filter(([, c]) => c.buses.size >= cfg.MIN_BUSES && c.days.size >= minDays).map(([k]) => k));
  let best: ObservedPoint[] | null = null, bestScore = 0;
  for (const trip of trips) {
    if (trip.length < cfg.MIN_TRIP_POINTS) continue;
    const cells = new Set(trip.map(cellOf).filter((k) => frequent.has(k)));
    // Entre viajes que cubren lo mismo, el que menos se sale de lo frecuente.
    const score = cells.size - 0.1 * trip.filter((p) => !frequent.has(cellOf(p))).length;
    if (score > bestScore) {
      best = trip;
      bestScore = score;
    }
  }
  if (!best) return null;
  return dedupe(best.filter((p) => frequent.has(cellOf(p))).map((p) => toXY(frame, p.at))).map((p) => round(toLngLat(frame, p)));
}

/**
 * Un viaje que sigue de largo en la terminal (ida y vuelta sin esperar) se corta donde empieza a volver: en el punto
 * más lejano del inicio, si desde ahí vuelve más de la mitad del camino. Así el recorrido es un solo sentido.
 */
function legs(trip: ObservedPoint[], frame: Frame): ObservedPoint[][] {
  const out: ObservedPoint[][] = [];
  let rest = trip;
  while (rest.length > 2) {
    const xy = rest.map((p) => toXY(frame, p.at));
    const d = xy.map(([x, y]) => Math.hypot(x - xy[0][0], y - xy[0][1]));
    let far = 0;
    for (let i = 1; i < d.length; i++) if (d[i] > d[far]) far = i;
    const back = Math.min(...d.slice(far));
    if (far === 0 || far === d.length - 1 || d[far] - back < d[far] / 2) {
      out.push(rest);
      break;
    }
    out.push(rest.slice(0, far + 1));
    rest = rest.slice(far);
  }
  return out;
}

function dedupe(xy: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const p of xy) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 2) out.push(p);
  }
  return out;
}

const round = ([lng, lat]: LngLat): LngLat => [Math.round(lng * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5];
