import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Catalog } from "@rc/core/bus-catalog";
import { distanceM, type LngLat } from "@rc/core/geo";
import { nearbyArea, nearbyArrivals, type NearbyArea, type Tracks } from "@rc/core/nearby";
import { KIND_LABEL, searchPlaces, type PlaceIndex } from "@rc/core/place-search";
import { legCoords, planTrips, type BusLeg, type Journey } from "@rc/core/planner";
import { lineColor } from "../../lib/client/line-color";
import { fetchLiveBuses, REFRESH_MS, startPolling, toLiveBus } from "../../lib/client/live-buses";
import { ASU_BOUNDS, BASEMAP_STYLE, collapseAttribution } from "../../lib/client/map";
import { loadPlaces } from "../../lib/client/place-index";
import { loadCatalog } from "../../lib/client/route-catalog";
import { capitalize, companyName, distance, minutesRange } from "../../lib/client/transit-format";
import { LineBadge } from "../transit/Arrivals";

interface End { at: LngLat; label: string }
type Field = "from" | "to";

const mins = (s: number) => Math.max(1, Math.round(s / 60));

/**
 * ¿Cómo llego? De un lugar a otro en colectivo, directo o con un trasbordo. Se calcula en el teléfono con el catálogo
 * de recorridos: el servidor no sabe de dónde a dónde vas.
 */
export default function TripPlanner() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map>(undefined);
  const markers = useRef<Partial<Record<Field, maplibregl.Marker>>>({});
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [places, setPlaces] = useState<PlaceIndex | null>(null);
  const [ends, setEnds] = useState<Partial<Record<Field, End>>>({});
  const [editing, setEditing] = useState<Field>("from");
  const [query, setQuery] = useState<Record<Field, string>>({ from: "", to: "" });
  const [picked, setPicked] = useState(0);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [next, setNext] = useState<Record<number, [number, number] | null>>({});
  const editingRef = useRef(editing);
  editingRef.current = editing;

  useEffect(() => {
    loadCatalog().then(({ catalog }) => (catalog ? setCatalog(catalog) : setCatalogError(true)));
    loadPlaces().then(setPlaces);
    const map = new maplibregl.Map({
      container: el.current!, style: BASEMAP_STYLE, bounds: ASU_BOUNDS, fitBoundsOptions: { padding: 24 },
      attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
    });
    collapseAttribution(map);
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    mapRef.current = map;
    map.on("load", () => {
      map.addSource("plan", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "plan-walk", type: "line", source: "plan", filter: ["==", ["get", "kind"], "walk"], paint: { "line-color": "#495057", "line-width": 3, "line-dasharray": [1, 1.5] } });
      map.addLayer({ id: "plan-bus", type: "line", source: "plan", filter: ["==", ["get", "kind"], "bus"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 6 } });
    });
    // Tocar el mapa elige el lugar del campo que se está completando.
    map.on("click", (e) => setEnd(editingRef.current, { at: [e.lngLat.lng, e.lngLat.lat], label: "Punto en el mapa" }));
    return () => map.remove();
  }, []);

  function setEnd(field: Field, end: End) {
    setEnds((old) => ({ ...old, [field]: end }));
    setQuery((q) => ({ ...q, [field]: "" }));
    setPicked(0);
    const map = mapRef.current;
    if (!map) return;
    markers.current[field]?.remove();
    const dot = document.createElement("span");
    dot.className = `flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-white shadow ring-2 ring-white ${field === "from" ? "bg-brand-600" : "bg-alert-500"}`;
    dot.textContent = field === "from" ? "A" : "B";
    dot.setAttribute("aria-hidden", "true");
    markers.current[field] = new maplibregl.Marker({ element: dot }).setLngLat(end.at).addTo(map);
    if (field === "from") setEditing("to");
  }

  function myLocation() {
    if (!navigator.geolocation) return setGeoError("Tu navegador no da la ubicación.");
    setLocating(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLocating(false);
        setEnd("from", { at: [p.coords.longitude, p.coords.latitude], label: "Tu ubicación" });
        mapRef.current?.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 14 });
      },
      () => {
        setLocating(false);
        setGeoError("No pudimos obtener tu ubicación. Buscá el lugar o tocá el mapa.");
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  const journeys = useMemo(() => (catalog && ends.from && ends.to ? planTrips(catalog, ends.from.at, ends.to.at) : null), [catalog, ends.from, ends.to]);

  // La parada más cercana a cada bajada, para decir "bajate en ..." (si hay una a menos de 150 m).
  const stopNear = (at: LngLat): string | null => {
    if (!places) return null;
    let best: { name: string; d: number } | null = null;
    for (const e of places.entries) {
      if (e.place.kind !== "stop") continue;
      const d = distanceM(at, [e.place.lng, e.place.lat]);
      if (d < 150 && (!best || d < best.d)) best = { name: e.place.name, d };
    }
    return best?.name ?? null;
  };

  // El viaje elegido en el mapa.
  useEffect(() => {
    const map = mapRef.current, src = map?.getSource("plan") as maplibregl.GeoJSONSource | undefined;
    if (!map || !src || !catalog) return;
    const j = journeys?.[picked];
    const features: GeoJSON.Feature[] = (j?.legs ?? []).map((l) =>
      l.kind === "walk"
        ? { type: "Feature", geometry: { type: "LineString", coordinates: [l.from, l.to] }, properties: { kind: "walk" } }
        : { type: "Feature", geometry: { type: "LineString", coordinates: legCoords(catalog, l) }, properties: { kind: "bus", color: lineColor(l.route.line) } });
    src.setData({ type: "FeatureCollection", features });
    if (j) {
      const b = new maplibregl.LngLatBounds();
      for (const f of features) for (const c of (f.geometry as GeoJSON.LineString).coordinates) b.extend(c as [number, number]);
      map.fitBounds(b, { padding: 50, maxZoom: 15 });
    }
  }, [journeys, picked, catalog]);

  // El próximo bus en la primera subida de cada opción, en vivo (como en ¿Cuándo salgo?).
  useEffect(() => {
    if (!catalog || !journeys?.length) return;
    const areas: { i: number; area: NearbyArea; tracks: Tracks }[] = [];
    journeys.forEach((j, i) => {
      const first = j.legs.find((l): l is BusLeg => l.kind === "bus");
      if (first) areas.push({ i, area: nearbyArea(catalog, first.board, 60, new Set([first.key])), tracks: new Map() });
    });
    setNext({});
    let firstPoll = true;
    const polling = startPolling(async (signal) => {
      const feed = await fetchLiveBuses(signal, undefined, { snapshot: firstPoll });
      if (!feed) return;
      firstPoll = false;
      const now = Date.now() - (feed.clockOffsetMs ?? 0);
      const buses = feed.features.map(toLiveBus);
      const out: Record<number, [number, number] | null> = {};
      for (const a of areas) {
        const r = nearbyArrivals(catalog, a.area, a.tracks, buses, now);
        a.tracks = r.tracks;
        const e = r.lines.flatMap((l) => l.next).sort((x, y) => x.earlyAt - y.earlyAt)[0];
        out[a.i] = e ? [e.earlyAt - now, e.lateAt - now] : null;
      }
      setNext(out);
    }, { intervalMs: REFRESH_MS });
    return () => polling.stop();
  }, [journeys, catalog]);

  function field(f: Field, label: string) {
    const q = query[f];
    const found = places && q.trim().length >= 2 ? searchPlaces(places, q, 6) : [];
    return (
      <div className="relative">
        <label htmlFor={`viaje-${f}`} className="mb-1 block text-xs font-semibold text-fg-muted">{label}</label>
        <div className="flex gap-2">
          <input id={`viaje-${f}`} className={`input py-2.5 ${editing === f ? "ring-2 ring-accent" : ""}`} type="search" autoComplete="off"
            placeholder={ends[f]?.label ?? (f === "from" ? "Buscá un lugar o tocá el mapa" : "¿A dónde vas?")}
            value={q} onFocus={() => setEditing(f)} onChange={(e) => setQuery({ ...query, [f]: e.target.value })} />
          {f === "from" && (
            <button className="btn btn-ghost shrink-0 ring-1 ring-line" onClick={myLocation} disabled={locating} aria-label="Usar mi ubicación">
              {locating ? "…" : "📍"}
            </button>
          )}
        </div>
        {found.length > 0 && (
          <ul className="popover absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto p-1" aria-label={`Lugares para ${label.toLowerCase()}`}>
            {found.map((p, i) => (
              <li key={`${p.name}-${i}`}>
                <button className="w-full rounded-lg px-2 py-2 text-left hover:bg-surface-2" onClick={() => {
                  setEnd(f, { at: [p.lng, p.lat], label: p.name });
                  mapRef.current?.flyTo({ center: [p.lng, p.lat], zoom: 14 });
                }}>
                  <span className="block text-sm font-semibold">{p.name}</span>
                  <span className="block text-xs text-fg-subtle">{KIND_LABEL[p.kind]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-[24rem_1fr]">
      <div className="space-y-3">
        {field("from", "Desde")}
        {field("to", "Hasta")}
        <p className="text-xs text-fg-subtle">También podés tocar el mapa: elige el lugar del campo marcado.</p>
        {geoError && <p role="alert" className="text-sm text-danger">{geoError}</p>}
        {catalogError && <p role="alert" className="text-sm text-danger">No se pudieron bajar los recorridos. Probá de nuevo más tarde.</p>}
        <section aria-labelledby="opciones" aria-live="polite">
          <h2 id="opciones" className="sr-only">Opciones de viaje</h2>
          {journeys && journeys.length === 0 && (
            <p className="card p-4 text-sm">No encontramos un viaje con hasta un trasbordo. Probá con un punto de partida o de llegada más cerca de una avenida.</p>
          )}
          <ol className="space-y-2">
            {journeys?.map((j, i) => {
              const bus = j.legs.filter((l): l is BusLeg => l.kind === "bus");
              const live = next[i];
              const last = bus.at(-1);
              const getOff = last && stopNear(last.alight);
              return (
                <li key={i}>
                  <button onClick={() => setPicked(i)} aria-pressed={picked === i}
                    className={`card w-full p-3 text-left ${picked === i ? "ring-2 ring-accent" : ""}`}>
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="text-lg font-bold">~{mins(j.seconds)} min</span>
                      <span className="text-xs text-fg-subtle">
                        {bus.length === 0 ? "Caminando" : j.transfers === 0 ? "Directo" : "1 trasbordo"} · {distance(j.walkMeters)} a pie
                      </span>
                    </span>
                    <span className="mt-2 flex flex-wrap items-center gap-1.5 text-sm" aria-label="Tramos">
                      {j.legs.map((l, k) => l.kind === "walk" ? (
                        l.meters > 30 && <span key={k} className="text-fg-muted">🚶 {mins(l.seconds)} min</span>
                      ) : (
                        <span key={k} className="flex items-center gap-1">
                          <LineBadge line={l.route.line?.split(/\s*-\s*/)[0] ?? null} small />
                          <span className="text-xs">{l.route.to ? `hacia ${capitalize(l.route.to)}` : companyName(l.route.companyName ?? "")}</span>
                        </span>
                      )).filter(Boolean).flatMap((x, k, all) => (k < all.length - 1 ? [x, <span key={`s${k}`} aria-hidden className="text-fg-subtle">›</span>] : [x]))}
                    </span>
                    {bus.length > 0 && (
                      <span className="mt-1 block text-xs text-fg-subtle">
                        {live === undefined ? "Buscando el próximo bus…" : live === null ? "Sin buses en camino a la primera parada ahora" : `Próximo bus en ${minutesRange(live[0], live[1])}`}
                        {getOff ? ` · Bajate cerca de ${getOff}` : ""}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
        <p className="text-xs text-fg-subtle">Tiempos estimados con la velocidad promedio de los colectivos y una espera de 8 min por bus. Todo se calcula en tu teléfono.</p>
      </div>
      <div ref={el} className="h-[60vh] min-h-80 w-full overflow-hidden rounded-2xl ring-1 ring-line md:h-[75vh]" role="region" aria-label="Mapa del viaje" />
    </div>
  );
}
