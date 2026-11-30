/**
 * Recorridos de los colectivos, guardados en la base. El VMT tarda segundos en armar los de una empresa y
 * cambian muy de vez en cuando, así que se traen una vez por día (Lambda BusRoutesSync) y el mapa los lee de acá.
 */
import type { CatalogFeature } from "./bus-catalog";
import { sql } from "./db";
import type { LngLat } from "./geo";
import { vmt, vmtTry, type VmtCompany, type VmtItinerary } from "./vmt";

// Los recorridos de una empresa grande pesan cientos de KB y el prototipo llega a tardar más de 15 s en armarlos.
const ITINERARIES_TIMEOUT_MS = 60_000;
// Empresas pedidas a la vez: rápido sin cargar al prototipo con las 34 juntas.
const CONCURRENCY = 4;
// Simplificación del catálogo que se baja al teléfono (~3 m): de 240 mil vértices a 44 mil, ~130 KB con gzip.
export const CATALOG_TOLERANCE_DEG = 0.00003;

export interface BusRoute {
  type: "Feature";
  geometry: { type: "MultiLineString"; coordinates: [number, number][][] };
  properties: { line: string | null; direction: string | null; from: string | null; to: string | null; source?: "declared" | "observed" };
}

/** Respuesta cruda de `/itinerarios` por empresa, para el historial de recorridos (ver vmt-history.ts). */
export interface ItinerariesSnapshot {
  synced_at: string;
  companies: { code: number; status: number | null; latency_ms: number; error?: string; itineraries?: unknown[] }[];
}

export interface SyncOptions {
  /** No empieza a pedir empresas después de este instante (ms epoch); las que quedan conservan sus recorridos. */
  deadline?: number;
}

/** Un itinerario sirve para dibujar el recorrido de un bus si tiene ruta, está vigente y su trazado es una línea. */
function drawable(i: VmtItinerary): boolean {
  if (!i.ruta_hex || i.vigente === false || !i.geojson) return false;
  const g = i.geojson;
  if (g.type === "LineString") return Array.isArray(g.coordinates) && g.coordinates.length >= 2;
  if (g.type === "MultiLineString") return Array.isArray(g.coordinates) && g.coordinates.length > 0 && g.coordinates.every((l) => Array.isArray(l) && l.length >= 2);
  return false;
}

/**
 * Reemplaza los recorridos guardados por los del VMT. Una empresa que falla, que vuelve sin recorridos o que no se
 * llegó a pedir antes de `deadline` conserva los que ya tenía; una que el VMT ya no lista se borra.
 */
export async function syncBusRoutes(opts: SyncOptions = {}): Promise<{ routes: number; failed: number[]; skipped: number[]; snapshot: ItinerariesSnapshot }> {
  const syncedAt = new Date().toISOString();
  const codes = (await vmt<VmtCompany>("/empresas")).map((c) => c.cod_catalogo);
  const fetched = new Map<number, VmtItinerary[]>();
  const failed: number[] = [];
  const skipped: number[] = [];
  const snapshot: ItinerariesSnapshot = { synced_at: syncedAt, companies: [] };

  const queue = [...codes];
  async function worker() {
    for (let code = queue.shift(); code !== undefined; code = queue.shift()) {
      if (opts.deadline && Date.now() > opts.deadline) {
        skipped.push(code);
        continue;
      }
      const r = await vmtTry<VmtItinerary>(`/itinerarios?cod_catalogo=${code}`, ITINERARIES_TIMEOUT_MS);
      snapshot.companies.push({ code, status: r.status, latency_ms: r.latencyMs, error: r.error, itineraries: r.data });
      if (!r.data) {
        console.error(r.error);
        failed.push(code);
        continue;
      }
      const itineraries = r.data.filter(drawable);
      if (itineraries.length) fetched.set(code, itineraries);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (!fetched.size) throw new Error(`VMT: no llegó ningún recorrido de las ${codes.length} empresas`);

  let routes = 0;
  await sql().begin(async (tx) => {
    await tx`DELETE FROM bus_routes WHERE company_code NOT IN ${tx(codes)}`;
    for (const [code, itineraries] of fetched) {
      await tx`DELETE FROM bus_routes WHERE company_code = ${code}`;
      // Solo lo que se guarda: el VMT manda además la vigencia, observaciones, etc.
      const rows = itineraries.map(({ ruta_hex, ruta_linea, sentido, origen, destino, eot_nombre, geojson }) => ({ ruta_hex, ruta_linea, sentido, origen, destino, eot_nombre: eot_nombre ?? null, geojson }));
      // Si el VMT repite un ruta_hex en la misma empresa queda el primero.
      const inserted = await tx`
        INSERT INTO bus_routes (company_code, route_hex, line, direction, origin, destination, company_name, geom)
        SELECT ${code}, lower(r.ruta_hex), r.ruta_linea, r.sentido, r.origen, r.destino, r.eot_nombre,
          ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(r.geojson), 4326))
        FROM jsonb_to_recordset(${tx.json(rows)})
          AS r(ruta_hex text, ruta_linea text, sentido text, origen text, destino text, eot_nombre text, geojson text)
        ON CONFLICT DO NOTHING`;
      routes += inserted.count;
    }
  });
  failed.sort((a, b) => a - b);
  skipped.sort((a, b) => a - b);
  snapshot.companies.sort((a, b) => a.code - b.code);
  return { routes, failed, skipped, snapshot };
}

/** Carga los recorridos solo si la tabla está vacía (primer deploy). */
export async function syncBusRoutesIfEmpty(opts: SyncOptions = {}): Promise<boolean> {
  const [{ n }] = await sql()<{ n: number }[]>`SELECT count(*)::int AS n FROM bus_routes`;
  if (n > 0) return false;
  await syncBusRoutes(opts);
  return true;
}

/**
 * Recorridos observados que se usan en lugar del publicado (o además, si el VMT no publicó ese recorrido). Solo los
 * plausibles: un desvío no puede achicar a la mitad ni duplicar el recorrido, uno armado de cero no puede ser mucho
 * más largo que el publicado y uno sin publicado no puede pasar de 70 km (sería un bus que siguió de largo).
 */
const USABLE_OBSERVED = (s: ReturnType<typeof sql>) => s`
  SELECT o.* FROM bus_routes_observed o LEFT JOIN bus_routes d USING (company_code, route_hex)
  WHERE (o.kind = 'patched' AND o.detours > 0 AND d.geom IS NOT NULL
         AND ST_Length(o.geom::geography) BETWEEN 0.5 * ST_Length(d.geom::geography) AND 2 * ST_Length(d.geom::geography))
     OR (o.kind = 'rebuilt' AND d.geom IS NOT NULL AND ST_Length(o.geom::geography) <= 1.5 * ST_Length(d.geom::geography) + 5000)
     OR (o.kind = 'rebuilt' AND d.geom IS NULL AND ST_Length(o.geom::geography) <= 70000)`;

/**
 * Todos los recorridos: el publicado o, si el GPS muestra otro camino, el observado. Las empresas de los recorridos
 * que el VMT no publicó salen de otro recorrido suyo.
 */
const ALL_ROUTES = (s: ReturnType<typeof sql>) => s`
  WITH obs AS (${USABLE_OBSERVED(s)}),
  names AS (SELECT DISTINCT ON (company_code) company_code, company_name FROM bus_routes ORDER BY company_code, company_name NULLS LAST)
  SELECT r.company_code, r.route_hex, r.company_name, r.line, r.direction, r.origin, r.destination,
    COALESCE(ST_Multi(o.geom), r.geom) AS geom, CASE WHEN o.geom IS NULL THEN 'declared' ELSE 'observed' END AS source
  FROM bus_routes r LEFT JOIN obs o USING (company_code, route_hex)
  UNION ALL
  SELECT o.company_code, o.route_hex, n.company_name, o.line, NULL, NULL, NULL, ST_Multi(o.geom), 'observed'
  FROM obs o LEFT JOIN names n USING (company_code)
  WHERE NOT EXISTS (SELECT 1 FROM bus_routes r WHERE r.company_code = o.company_code AND r.route_hex = o.route_hex)`;

/** Recorrido de un bus: su `route` es el `ruta_hex` de uno de los itinerarios de su empresa. */
export async function getBusRoute(companyCode: number, route: string): Promise<BusRoute | null> {
  const s = sql();
  const [row] = await s<{ geometry: BusRoute["geometry"]; line: string | null; direction: string | null; origin: string | null; destination: string | null; source: "declared" | "observed" }[]>`
    SELECT ST_AsGeoJSON(geom, 6)::json AS geometry, line, direction, origin, destination, source
    FROM (${ALL_ROUTES(s)}) r WHERE company_code = ${companyCode} AND route_hex = ${route.toLowerCase()}`;
  if (!row) return null;
  return {
    type: "Feature",
    geometry: row.geometry,
    properties: { line: row.line, direction: row.direction, from: row.origin, to: row.destination, ...(row.source === "observed" ? { source: "observed" as const } : {}) },
  };
}

/** El recorrido tal como lo publica el VMT (para comparar con el observado en la página de la línea). */
export async function declaredRoutes(companyCode: number, routes: string[]): Promise<{ route: string; coords: LngLat[][] }[]> {
  if (!routes.length) return [];
  const rows = await sql()<{ route_hex: string; geometry: { coordinates: LngLat[][] } }[]>`
    SELECT route_hex, ST_AsGeoJSON(ST_Simplify(geom, ${CATALOG_TOLERANCE_DEG}, true), 5)::json AS geometry
    FROM bus_routes WHERE company_code = ${companyCode} AND route_hex = ANY(${routes.map((r) => r.toLowerCase())})`;
  return rows.map((r) => ({ route: r.route_hex, coords: r.geometry.coordinates }));
}

/**
 * Todos los recorridos, simplificados, para el catálogo que se baja entero al teléfono (/api/buses/routes): así
 * nunca se pide uno en particular y el servidor no sabe qué línea le interesa a nadie. Un recorrido de una sola
 * parte va como LineString. `ST_LineMerge` no se usa: puede dar vuelta el orden de los vértices, que es el sentido
 * de viaje.
 */
export async function listBusRoutes(): Promise<CatalogFeature[]> {
  const s = sql();
  const rows = await s<{ company_code: number; route_hex: string; company_name: string | null; line: string | null; direction: string | null; origin: string | null; destination: string | null; source: "declared" | "observed"; geometry: CatalogFeature["geometry"] }[]>`
    SELECT company_code, route_hex, company_name, line, direction, origin, destination, source,
      ST_AsGeoJSON(CASE WHEN ST_NumGeometries(g) = 1 THEN ST_GeometryN(g, 1) ELSE g END, 5)::json AS geometry
    FROM (SELECT *, ST_Simplify(geom, ${CATALOG_TOLERANCE_DEG}, true) AS g FROM (${ALL_ROUTES(s)}) a) r
    ORDER BY company_code, route_hex`;
  return rows.map((r) => ({
    type: "Feature",
    geometry: r.geometry,
    properties: {
      company: r.company_code, companyName: r.company_name, route: r.route_hex,
      line: r.line, direction: r.direction, from: r.origin, to: r.destination,
      ...(r.source === "observed" ? { source: "observed" as const } : {}),
    },
  }));
}
