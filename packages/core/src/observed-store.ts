/**
 * Arma y guarda los recorridos observados (observed-routes.ts) a partir de varios días de posiciones (los Parquet de
 * VmtCompactor). Lo usan el script local (scripts/observe-routes.ts) y la Lambda RoutesObserver.
 */
import { parquetReadObjects } from "hyparquet";
import { sql } from "./db";
import type { LngLat } from "./geo";
import { OBS_CFG, observeRoute, type ObservedPoint, type ObservedRoute } from "./observed-routes";

// Solo los reportes en movimiento: un bus parado en la terminal no dice nada del recorrido.
const MOVING_KMH = 5;

export interface PositionRow { reported_at: Date | number; company_code: number; bus_id: number; route_hex: string; line: string | null; lat: number; lon: number; speed: number | null }

const COLUMNS = ["reported_at", "company_code", "bus_id", "route_hex", "line", "lat", "lon", "speed"];

/** Las posiciones de un día, de su Parquet (el de VmtCompactor), con las columnas que usa el observador. */
export async function readPositions(file: ArrayBuffer): Promise<PositionRow[]> {
  return (await parquetReadObjects({ file, columns: COLUMNS })) as PositionRow[];
}

export interface ObservedResult extends ObservedRoute { companyCode: number; route: string; line: string | null }

/**
 * `readDay(date)` devuelve las posiciones del día. Se procesa de a un día y se guardan solo los puntos en
 * movimiento, así entra en memoria aunque sean millones.
 */
export async function buildObservedRoutes(dates: string[], readDay: (date: string) => Promise<PositionRow[]>, cfg = OBS_CFG): Promise<ObservedResult[]> {
  const byRoute = new Map<string, { points: ObservedPoint[]; lines: Map<string, number> }>();
  for (const date of dates) {
    let rows: PositionRow[];
    try {
      rows = await readDay(date);
    } catch (err) {
      console.warn("día sin posiciones", date, err);
      continue;
    }
    for (const r of rows) {
      if (!r.route_hex || r.route_hex === "0000" || (r.speed ?? 0) < MOVING_KMH) continue;
      const key = `${r.company_code}:${r.route_hex.toLowerCase()}`;
      let e = byRoute.get(key);
      if (!e) byRoute.set(key, (e = { points: [], lines: new Map() }));
      e.points.push({ t: typeof r.reported_at === "number" ? r.reported_at : r.reported_at.getTime(), busId: r.bus_id, day: date, at: [r.lon, r.lat] });
      if (r.line) e.lines.set(r.line, (e.lines.get(r.line) ?? 0) + 1);
    }
  }
  const declared = new Map(
    (await sql()<{ company_code: number; route_hex: string; geometry: { type: string; coordinates: LngLat[] | LngLat[][] } }[]>`
      SELECT company_code, route_hex, ST_AsGeoJSON(geom, 6)::json AS geometry FROM bus_routes`)
      .map((r) => [`${r.company_code}:${r.route_hex}`, r.geometry.coordinates]),
  );
  const out: ObservedResult[] = [];
  for (const [key, e] of byRoute) {
    const [company, route] = key.split(":");
    const r = observeRoute(e.points, declared.get(key) ?? null, cfg);
    if (!r || r.coords.length < 2) continue;
    const line = [...e.lines].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    out.push({ ...r, companyCode: Number(company), route, line });
  }
  return out;
}

/** Reemplaza los recorridos observados guardados. */
export async function saveObservedRoutes(routes: ObservedResult[]): Promise<void> {
  const rows = routes.map((r) => ({
    company_code: r.companyCode, route_hex: r.route, line: r.line, kind: r.kind, match_share: r.matchShare, detours: r.detours,
    buses: r.buses, days: r.days, geom: JSON.stringify({ type: "LineString", coordinates: r.coords }),
  }));
  await sql().begin(async (tx) => {
    await tx`DELETE FROM bus_routes_observed`;
    for (let i = 0; i < rows.length; i += 200) {
      await tx`
        INSERT INTO bus_routes_observed (company_code, route_hex, line, kind, match_share, detours, buses, days, geom)
        SELECT r.company_code, r.route_hex, r.line, r.kind, r.match_share, r.detours, r.buses, r.days, ST_SetSRID(ST_GeomFromGeoJSON(r.geom), 4326)
        FROM jsonb_to_recordset(${tx.json(rows.slice(i, i + 200))}) AS r(company_code int, route_hex text, line text, kind text, match_share real, detours int, buses int, days int, geom text)`;
    }
  });
}
