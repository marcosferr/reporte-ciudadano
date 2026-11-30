/** Posición de los colectivos del área metropolitana, del prototipo del VMT (ver @rc/core/vmt). */
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { buildCatalog, type CatalogFile } from "@rc/core/bus-catalog";
import { lineIndex, type LineEntry } from "@rc/core/bus-lines";
import { listBusRoutes } from "@rc/core/bus-routes";
import { listPlaces } from "@rc/core/places";
import { LATEST_BUSES_KEY, vmt, type VmtBus, type VmtCompany } from "@rc/core/vmt";
import type { BusPoll } from "@rc/core/vmt-history";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { config } from "./config";

// Un bus que no reportó en este tiempo está apagado o fuera de servicio.
const STALE_MS = 2 * 60 * 1000;
// Una empresa con buses que reportaron en este tiempo, pero ninguno en los últimos 2 minutos, está en servicio y el
// VMT está atrasado con sus datos (le pasa a veces a un grupo de empresas: todas quedan minutos atrás a la vez).
const DELAYED_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const BUSES_TTL_MS = 10 * 1000;
// VmtCollector deja una consulta por minuto; una más vieja quiere decir que no está corriendo.
const SNAPSHOT_MAX_AGE_MS = 3 * 60 * 1000;
// Recorrido de un bus que todavía no tiene uno asignado.
const NO_ROUTE = "0000";
// Igual que en el cliente (lib/client/bus-heading.ts): por debajo de esto el bus está detenido y el rumbo calculado es ruido.
const MIN_MOVE_M = 15;

/** Un bus y la empresa por la que se lo pidió (el prototipo identifica los recorridos por empresa). */
export type CompanyBus = VmtBus & { company_code: number };

export interface BusFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: {
    id: number; line: string | null; company: string; companyCode: number; route: string | null;
    ramp: boolean; speed: number; at: string;
    /** Rumbo en grados desde el norte, solo si el bus se movió desde su reporte anterior. */
    heading?: number;
  };
}

/**
 * Memoriza `load(key)` durante `ttl` ms. Pedidos simultáneos comparten la misma promesa (un solo pedido al VMT
 * por instancia, por más usuarios que miren el mapa) y una falla no queda guardada.
 */
export function cached<K, T>(ttl: number, load: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const entries = new Map<K, { at: number; value: Promise<T> }>();
  return (key) => {
    const hit = entries.get(key);
    if (hit && Date.now() - hit.at <= ttl) return hit.value;
    const value = load(key);
    const entry = { at: Date.now(), value };
    entries.set(key, entry);
    value.catch(() => entries.get(key) === entry && entries.delete(key));
    return value;
  };
}

// La lista de empresas casi no cambia. El prototipo solo devuelve buses de a una empresa por pedido.
const companyCodes = cached(HOUR_MS, async () => (await vmt<VmtCompany>("/empresas")).map((r) => r.cod_catalogo));

/**
 * El `rumbo` del VMT no sirve (en una muestra de 139 buses en marcha, 52 desviados más de 45°), pero su
 * `rumbo_calculado`, la dirección entre el reporte anterior y el actual, coincidió en todos. Con el bus detenido
 * viene en 0 o es ruido del GPS.
 */
function heading(b: CompanyBus): number | undefined {
  const moved = b.punto_anterior != null && (b.distancia_entre_puntos_m ?? 0) >= MIN_MOVE_M;
  return moved && typeof b.rumbo_calculado === "number" && Number.isFinite(b.rumbo_calculado) ? b.rumbo_calculado : undefined;
}

export function toFeature(b: CompanyBus): BusFeature {
  const h = heading(b);
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [b.longitude, b.latitude] },
    properties: {
      id: b.id_bus, line: b.linea_label, company: b.eot_nombre, companyCode: b.company_code,
      route: b.route_id && b.route_id !== NO_ROUTE ? b.route_id : null, ramp: b.tiene_rampa === true,
      speed: b.velocidad, at: new Date(b.fecha_hora).toISOString(), ...(h === undefined ? {} : { heading: h }),
    },
  };
}

/** Buses que reportaron hace poco, con coordenadas válidas. Un bus repetido entre empresas queda con su último reporte. */
export function liveBuses(rows: CompanyBus[], now = Date.now()): BusFeature[] {
  const latest = new Map<number, CompanyBus>();
  for (const b of rows) {
    // Una fecha que no se entiende no es un reporte reciente (`now - NaN > STALE_MS` daría falso).
    const at = Date.parse(b.fecha_hora);
    if (!Number.isFinite(b.latitude) || !Number.isFinite(b.longitude) || !Number.isFinite(at) || now - at > STALE_MS) continue;
    const prev = latest.get(b.id_bus);
    if (!prev || at > Date.parse(prev.fecha_hora)) latest.set(b.id_bus, b);
  }
  return [...latest.values()].map(toFeature);
}

/** Una empresa en servicio cuyos datos el VMT está mandando atrasados: sus buses no aparecen en `features`. */
export interface DelayedCompany { companyCode: number; company: string; buses: number; lastAt: string }

/**
 * Empresas cuyos buses reportaron en la última hora pero ninguno en los últimos 2 minutos. Sin esto, ¿Cuándo salgo?
 * diría "no hay colectivos en camino" cuando en realidad los hay y el VMT está atrasado.
 */
export function delayedCompanies(rows: CompanyBus[], now = Date.now()): DelayedCompany[] {
  const byCompany = new Map<number, { company: string; buses: Set<number>; last: number }>();
  for (const b of rows) {
    const at = Date.parse(b.fecha_hora);
    if (!Number.isFinite(at)) continue;
    const c = byCompany.get(b.company_code) ?? { company: b.eot_nombre, buses: new Set<number>(), last: -Infinity };
    c.last = Math.max(c.last, at);
    if (now - at <= DELAYED_MS) c.buses.add(b.id_bus);
    byCompany.set(b.company_code, c);
  }
  const out: DelayedCompany[] = [];
  for (const [companyCode, c] of byCompany) {
    if (!c.buses.size || now - c.last <= STALE_MS) continue;
    out.push({ companyCode, company: c.company, buses: c.buses.size, lastAt: new Date(c.last).toISOString() });
  }
  return out.sort((a, b) => a.companyCode - b.companyCode);
}

export interface LiveBuses { features: BusFeature[]; delayed: DelayedCompany[] }

const toLiveBuses = (rows: CompanyBus[]): LiveBuses => ({ features: liveBuses(rows), delayed: delayedCompanies(rows) });

async function fetchBuses(): Promise<LiveBuses> {
  const codes = await companyCodes(null);
  const results = await Promise.allSettled(
    codes.map(async (c) => (await vmt<VmtBus>(`/buses?cod_catalogo=${c}`)).map((b): CompanyBus => ({ ...b, company_code: c }))),
  );
  const ok = results.filter((r): r is PromiseFulfilledResult<CompanyBus[]> => r.status === "fulfilled");
  // Si cae una empresa se muestran las demás; si caen todas, el prototipo no está respondiendo.
  if (!ok.length && codes.length) throw (results[0] as PromiseRejectedResult).reason;
  const out = toLiveBuses(ok.flatMap((r) => r.value));
  if (out.delayed.length) console.warn("VMT atrasado", out.delayed.map((d) => `${d.companyCode}:${Math.round((Date.now() - Date.parse(d.lastAt)) / 60_000)}min`).join(" "));
  return out;
}

const s3 = new S3Client({});

/** Los buses de la última consulta de VmtCollector, o `null` si no hay una de los últimos minutos. */
async function fetchSnapshot(): Promise<LiveBuses | null> {
  if (!config.mediaBucket) return null; // dev local sin AWS
  const obj = await s3.send(new GetObjectCommand({ Bucket: config.mediaBucket, Key: LATEST_BUSES_KEY }));
  const poll = JSON.parse(gunzipSync(await obj.Body!.transformToByteArray()).toString("utf8")) as BusPoll;
  if (!(Date.now() - Date.parse(poll.polled_at) <= SNAPSHOT_MAX_AGE_MS)) return null;
  return toLiveBuses(poll.companies.flatMap((c) => (c.buses ?? []).map((b): CompanyBus => ({ ...b, company_code: c.code }))));
}

const buses = cached(BUSES_TTL_MS, fetchBuses);
const snapshot = cached(BUSES_TTL_MS, fetchSnapshot);

/**
 * Los buses en vivo. Pedirle al VMT las 34 empresas tarda de 2 a 5 s, así que al abrir el mapa (`snapshot`) se
 * muestra la última consulta de VmtCollector, que sale de S3 enseguida y tiene como mucho un minuto más de atraso.
 * Si no hay una reciente o no se puede leer, se le pide al VMT.
 */
export async function currentBuses({ snapshot: fromSnapshot = false } = {}): Promise<LiveBuses> {
  if (fromSnapshot) {
    const last = await snapshot(null).catch((err) => {
      console.error(err);
      return null;
    });
    if (last) return last;
  }
  return buses(null);
}

/**
 * Catálogo de todos los recorridos (ver @rc/core/bus-catalog), armado una vez por hora por instancia: la consulta
 * simplifica 240 mil vértices. `version` cambia cuando cambia cualquier recorrido.
 */
const catalog = cached(HOUR_MS, async () => {
  const features = await listBusRoutes();
  const version = createHash("sha256").update(JSON.stringify(features)).digest("base64url").slice(0, 12);
  return { body: JSON.stringify({ type: "FeatureCollection", version, features }), etag: `"${version}"` };
});
export const routesCatalog = () => catalog(null);

/** Las líneas (empresa y número, con sus ramales) para las páginas de /buses, del mismo catálogo. */
const lines = cached(HOUR_MS, async () => lineIndex(buildCatalog(JSON.parse((await catalog(null)).body) as CatalogFile)));
export const busLines = (): Promise<LineEntry[]> => lines(null);

/** Paradas y lugares para buscar la parada por nombre (ver @rc/core/places), armado una vez por hora por instancia. */
const places = cached(HOUR_MS, async () => {
  const file = await listPlaces();
  return { body: JSON.stringify(file), etag: `"${file.version}"` };
});
export const placesIndex = () => places(null);
