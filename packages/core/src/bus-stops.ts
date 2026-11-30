/**
 * Una parada del VMT con las líneas que pasan por ella (bus_stop_routes), para su página en /buses/parada/[id].
 */
import { sql } from "./db";

// La misma parada con el mismo nombre a menos de ~30 m: el VMT la repite con otro id en otros recorridos.
const SAME_STOP_DEG = 0.0003;

export interface StopRoute {
  companyCode: number; companyName: string | null; route: string;
  line: string | null; direction: string | null; from: string | null; to: string | null;
}

export interface StopInfo { id: string; name: string; lng: number; lat: number; routes: StopRoute[] }

export async function getStop(id: string): Promise<StopInfo | null> {
  const [stop] = await sql()<{ name: string; lng: number; lat: number }[]>`
    SELECT name, ST_X(geom) AS lng, ST_Y(geom) AS lat FROM places WHERE source = 'vmt' AND source_id = ${id}`;
  if (!stop) return null;
  const routes = await sql()<{ company_code: number; company_name: string | null; route_hex: string; line: string | null; direction: string | null; origin: string | null; destination: string | null }[]>`
    WITH same AS (
      SELECT p.source_id FROM places p, places me
      WHERE me.source = 'vmt' AND me.source_id = ${id} AND p.source = 'vmt' AND p.name = me.name
        AND ST_DWithin(p.geom, me.geom, ${SAME_STOP_DEG}))
    SELECT DISTINCT r.company_code, r.company_name, r.route_hex, r.line, r.direction, r.origin, r.destination
    FROM bus_stop_routes s JOIN bus_routes r USING (company_code, route_hex)
    WHERE s.stop_id IN (SELECT source_id FROM same)
    ORDER BY r.line NULLS LAST, r.company_code, r.route_hex`;
  return {
    id, name: stop.name, lng: stop.lng, lat: stop.lat,
    routes: routes.map((r) => ({
      companyCode: r.company_code, companyName: r.company_name, route: r.route_hex,
      line: r.line, direction: r.direction, from: r.origin, to: r.destination,
    })),
  };
}
