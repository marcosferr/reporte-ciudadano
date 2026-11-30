/**
 * Servicio de una línea según lo que guarda VmtCompactor (`bus_line_activity`): cuántos buses en movimiento tuvo
 * cada hora del día, en promedio, en días hábiles, sábados y domingos.
 */
import { sql } from "./db";
import { lineKey } from "./vmt-history";

export type DayType = "habil" | "sabado" | "domingo";

export interface HourlyService {
  dayType: DayType;
  /** Hora de Paraguay, 0 a 23. */
  hour: number;
  /** Buses en movimiento en esa hora, en promedio (los días sin ninguno cuentan como cero). */
  buses: number;
}

export interface LineService {
  /** Días de cada tipo con datos en la ventana: sin días, no hay promedio. */
  days: Record<DayType, number>;
  hours: HourlyService[];
}

/**
 * Promedio por hora de una línea (empresa y número) en los últimos `days` días. Un recorrido sin línea se mide solo,
 * con la actividad por recorrido (`routeHex`).
 */
export async function lineService(q: { companyCode: number; line: string | null; routeHex?: string }, days = 28, now = new Date()): Promise<LineService> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const dayRows = await sql()<{ day_type: DayType; n: number }[]>`
    WITH d AS (SELECT DISTINCT (hour AT TIME ZONE 'America/Asuncion')::date AS day FROM bus_route_activity WHERE hour >= ${since} AND hour < ${now})
    SELECT CASE WHEN extract(isodow FROM day) <= 5 THEN 'habil' WHEN extract(isodow FROM day) = 6 THEN 'sabado' ELSE 'domingo' END AS day_type,
      count(*)::int AS n
    FROM d GROUP BY 1`;
  const count: Record<DayType, number> = { habil: 0, sabado: 0, domingo: 0 };
  for (const r of dayRows) count[r.day_type] = r.n;
  const line = lineKey(q.line);
  if (!line && !q.routeHex) return { days: count, hours: [] };
  const source = line
    ? sql()`SELECT hour, moving_buses FROM bus_line_activity WHERE company_code = ${q.companyCode} AND line = ${line} AND hour >= ${since} AND hour < ${now}`
    : sql()`SELECT hour, moving_buses FROM bus_route_activity WHERE company_code = ${q.companyCode} AND route_hex = ${q.routeHex!.toLowerCase()} AND hour >= ${since} AND hour < ${now}`;
  const rows = await sql()<{ day_type: DayType; h: number; total: number }[]>`
    WITH x AS (SELECT hour AT TIME ZONE 'America/Asuncion' AS t, moving_buses AS b FROM (${source}) s)
    SELECT CASE WHEN extract(isodow FROM t) <= 5 THEN 'habil' WHEN extract(isodow FROM t) = 6 THEN 'sabado' ELSE 'domingo' END AS day_type,
      extract(hour FROM t)::int AS h, sum(b)::float AS total
    FROM x GROUP BY 1, 2`;
  const hours = rows
    .filter((r) => count[r.day_type] > 0)
    .map((r) => ({ dayType: r.day_type, hour: r.h, buses: Math.round((r.total / count[r.day_type]) * 10) / 10 }))
    .sort((a, b) => a.dayType.localeCompare(b.dayType) || a.hour - b.hour);
  return { days: count, hours };
}
