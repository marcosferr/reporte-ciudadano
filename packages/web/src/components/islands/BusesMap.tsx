import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Catalog } from "@rc/core/bus-catalog";
import { lineIndex, searchLines, type LineEntry } from "@rc/core/bus-lines";
import type { LngLat } from "@rc/core/geo";
import { nearbyArea, nearbyArrivals, type NearbyArea, type NearbyLine, type Tracks } from "@rc/core/nearby";
import { KIND_LABEL, searchPlaces, type Place, type PlaceIndex } from "@rc/core/place-search";
import { busLayer, whenToLeaveHref } from "../../lib/client/buses";
import { ArrivalList, LineBadge } from "../transit/Arrivals";
import { FAVORITES_EVENT, getFavoriteLines } from "../../lib/client/favorites";
import { lineColor } from "../../lib/client/line-color";
import { toLiveBus, type LiveFeed } from "../../lib/client/live-buses";
import { ASU_BOUNDS, BASEMAP_STYLE, collapseAttribution } from "../../lib/client/map";
import { loadPlaces } from "../../lib/client/place-index";
import { loadCatalog } from "../../lib/client/route-catalog";
import { capitalize, companyName } from "../../lib/client/transit-format";

type Layer = ReturnType<typeof busLayer>;

/**
 * Los colectivos en vivo a pantalla completa, con buscador de líneas y lugares y la lista de "Cerca de acá": las
 * líneas que pasan a unas tres cuadras del centro del mapa (o de tu ubicación) y cuándo llega el próximo bus.
 * Todo se calcula en el teléfono: el servidor no sabe qué línea ni qué lugar mirás.
 */
export default function BusesMap() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map>(undefined);
  const layerRef = useRef<Layer>(undefined);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [places, setPlaces] = useState<PlaceIndex | null>(null);
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<LineEntry | null>(null);
  const [ramp, setRamp] = useState(false);
  const [sheet, setSheet] = useState<"peek" | "open">("peek");
  const [point, setPoint] = useState<{ at: LngLat; gps: boolean } | null>(null);
  const [feed, setFeed] = useState<LiveFeed | null>(null);
  const [nearby, setNearby] = useState<NearbyLine[] | null>(null);
  const areaRef = useRef<NearbyArea | null>(null);
  const tracksRef = useRef<Tracks>(new Map());
  const gpsRef = useRef(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  // /buses#linea=41-nanduti-sa abre el mapa con esa línea elegida (desde la página de la línea).
  const wantedRef = useRef<string | null>(null);

  const lines = useMemo(() => (catalog ? lineIndex(catalog) : []), [catalog]);
  const foundLines = useMemo(() => searchLines(lines, query, 6), [lines, query]);
  const foundPlaces = useMemo(() => (places && query.trim().length >= 3 ? searchPlaces(places, query, 4) : []), [places, query]);

  useEffect(() => {
    const read = () => setFavorites(getFavoriteLines());
    read();
    window.addEventListener(FAVORITES_EVENT, read);
    const m = /^#linea=([\w-]+)$/.exec(location.hash);
    if (m) {
      wantedRef.current = m[1];
      history.replaceState(null, "", location.pathname + location.search);
    }
    return () => window.removeEventListener(FAVORITES_EVENT, read);
  }, []);

  useEffect(() => {
    const id = wantedRef.current;
    if (!id || !lines.length || !layerRef.current) return;
    const l = lines.find((x) => x.id === id);
    wantedRef.current = null;
    if (l) setFocus(l);
  }, [lines, feed === null]);

  useEffect(() => {
    loadCatalog().then(({ catalog }) => (catalog ? setCatalog(catalog) : setCatalogError(true)));
    const map = new maplibregl.Map({
      container: el.current!,
      style: BASEMAP_STYLE,
      bounds: ASU_BOUNDS,
      fitBoundsOptions: { padding: 24 },
      maxBounds: [[-66, -30], [-51, -16]],
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    collapseAttribution(map);
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, fitBoundsOptions: { maxZoom: 16 }, trackUserLocation: true });
    map.addControl(geo, "top-right");
    geo.on("geolocate", (e) => {
      gpsRef.current = true;
      setPoint({ at: [e.coords.longitude, e.coords.latitude], gps: true });
    });
    geo.on("trackuserlocationend", () => (gpsRef.current = false));
    const center = () => {
      if (gpsRef.current) return;
      const c = map.getCenter();
      setPoint({ at: [c.lng, c.lat], gps: false });
    };
    map.on("load", () => {
      addStopLayer(map);
      const layer = busLayer(map, { onData: setFeed });
      layerRef.current = layer;
      layer.show(true);
      center();
    });
    map.on("moveend", center);
    // Las paradas se bajan recién cuando se acerca el mapa (el índice de lugares pesa unos cientos de KB).
    map.on("moveend", () => {
      if (map.getZoom() >= STOPS_MINZOOM - 0.5) loadPlaces().then((p) => p && setPlaces((old) => old ?? p));
    });
    return () => {
      layerRef.current?.destroy();
      map.remove();
    };
  }, []);

  useEffect(() => {
    const src = mapRef.current?.getSource("stops") as maplibregl.GeoJSONSource | undefined;
    if (!places || !src) return;
    src.setData({
      type: "FeatureCollection",
      features: places.entries.filter((e) => e.place.kind === "stop" && e.place.id).map((e) => ({
        type: "Feature", geometry: { type: "Point", coordinates: [e.place.lng, e.place.lat] }, properties: { id: e.place.id, name: e.place.name },
      })),
    });
  }, [places]);

  // El buscador de lugares se baja recién cuando alguien escribe.
  useEffect(() => {
    if (query.trim().length >= 3 && !places) loadPlaces().then(setPlaces);
  }, [query, places]);

  useEffect(() => {
    layerRef.current?.setFilter({ ...(focus ? { companyCode: focus.companyCode, ...(focus.line ? { line: focus.line } : {}) } : {}), ramp });
  }, [focus, ramp, feed === null]);

  // La línea elegida: sus recorridos en el mapa y el mapa encuadrado en ellos.
  useEffect(() => {
    const layer = layerRef.current, map = mapRef.current;
    if (!layer || !map) return;
    if (!focus) {
      layer.setRoutes([]);
      return;
    }
    const color = lineColor(focus.line);
    layer.setRoutes(focus.routes.map((r) => ({
      type: "Feature",
      geometry: isMulti(r.coords) ? { type: "MultiLineString", coordinates: r.coords } : { type: "LineString", coordinates: r.coords },
      properties: { color },
    })));
    const b = new maplibregl.LngLatBounds();
    for (const r of focus.routes) for (const c of pointsOf(r.coords)) b.extend(c);
    if (!b.isEmpty()) map.fitBounds(b, { padding: { top: 120, bottom: 220, left: 40, right: 40 }, maxZoom: 15 });
  }, [focus]);

  // Un lugar nuevo para "Cerca de acá": se vuelve a armar la lista de líneas y se olvida el seguimiento anterior.
  useEffect(() => {
    if (!catalog || !point) return;
    areaRef.current = nearbyArea(catalog, point.at);
    tracksRef.current = new Map();
    setNearby(feed ? arrivals(catalog, areaRef.current, feed) : areaRef.current.options.map((option) => ({ option, next: [] })));
  }, [catalog, point]);

  useEffect(() => {
    if (catalog && areaRef.current && feed) setNearby(arrivals(catalog, areaRef.current, feed));
  }, [feed]);

  function arrivals(c: Catalog, area: NearbyArea, f: LiveFeed): NearbyLine[] {
    const now = Date.now() - (f.clockOffsetMs ?? 0);
    const r = nearbyArrivals(c, area, tracksRef.current, f.features.map(toLiveBus), now);
    tracksRef.current = r.tracks;
    return r.lines;
  }

  function pickLine(l: LineEntry) {
    setFocus(l);
    setQuery("");
    setSheet("peek");
  }

  function pickPlace(p: Place) {
    if (p.kind === "stop" && p.id) {
      location.assign(`/buses/parada/${encodeURIComponent(p.id)}`);
      return;
    }
    gpsRef.current = false;
    setQuery("");
    mapRef.current?.flyTo({ center: [p.lng, p.lat], zoom: 16 });
  }

  function lineOf(n: NearbyLine): LineEntry | undefined {
    return lines.find((l) => l.companyCode === n.option.companyCode && l.routes.some((r) => n.option.routes.some((p) => p.key === r.key)));
  }

  const now = Date.now() - (feed?.clockOffsetMs ?? 0);
  const liveCount = focus && feed ? feed.features.filter((f) => f.properties.companyCode === focus.companyCode && (f.properties.line?.split(/\s*-\s*/)[0] ?? null) === focus.line).length : null;
  const searching = query.trim().length > 0;

  return (
    <div className="relative h-full w-full">
      <div ref={el} className="h-full w-full" role="region" aria-label="Mapa de colectivos en vivo" />
      {/* Sin GPS, "Cerca de acá" es el centro del mapa: una mira lo marca. */}
      {point && !point.gps && !focus && (
        <span aria-hidden className="pointer-events-none absolute top-1/2 left-1/2 z-10 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-surface/60" />
      )}

      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 space-y-2 p-3 md:w-[26rem]">
        <div className="pointer-events-auto relative">
          <label htmlFor="buscar-colectivo" className="sr-only">Buscar línea, empresa o lugar</label>
          <input id="buscar-colectivo" className="input py-2.5 pr-9 shadow" type="search" autoComplete="off" placeholder="Línea, empresa o lugar"
            value={query} onChange={(e) => setQuery(e.target.value)} aria-controls="resultados-colectivo" />
          {searching && (
            <div id="resultados-colectivo" className="popover absolute inset-x-0 top-full mt-1 max-h-[60vh] overflow-y-auto p-1">
              {catalogError && <p role="alert" className="px-3 py-2 text-sm text-danger">No se pudieron bajar las líneas. Probá de nuevo más tarde.</p>}
              {foundLines.length === 0 && foundPlaces.length === 0 && (
                <p role="status" className="px-3 py-2 text-sm text-fg-subtle">{catalog || catalogError ? "No encontramos esa línea ni ese lugar." : "Cargando líneas…"}</p>
              )}
              {foundLines.length > 0 && (
                <ul aria-label="Líneas">
                  {foundLines.map((l) => (
                    <li key={l.id}>
                      <button className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-2" onClick={() => pickLine(l)}>
                        <LineBadge line={l.line} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold">{l.companyName ? companyName(l.companyName) : "Empresa sin nombre"}</span>
                          <span className="block truncate text-xs text-fg-subtle">{l.places.slice(0, 3).map(capitalize).join(" · ") || "Sin extremos publicados"}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {foundPlaces.length > 0 && (
                <ul aria-label="Lugares" className="mt-1 border-t border-line pt-1">
                  {foundPlaces.map((p, i) => (
                    <li key={`${p.name}-${i}`}>
                      <button className="w-full rounded-lg px-2 py-2 text-left hover:bg-surface-2" onClick={() => pickPlace(p)}>
                        <span className="block text-sm font-semibold">{p.name}</span>
                        <span className="block text-xs text-fg-subtle">{KIND_LABEL[p.kind]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="pointer-events-auto flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
          <button onClick={() => setRamp(!ramp)} aria-pressed={ramp}
            className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold shadow ring-1 ${ramp ? "bg-brand-600 text-white ring-transparent" : "bg-surface text-fg-muted ring-line"}`}>
            <span aria-hidden>♿</span> Con rampa
          </button>
          <a href="/buses/cuando-salgo" className="flex shrink-0 items-center rounded-xl bg-surface px-3 py-1.5 text-xs font-semibold text-fg-muted shadow ring-1 ring-line">
            <span aria-hidden>⏱️</span>&nbsp;¿Cuándo salgo?
          </a>
          <a href="/buses/viaje" className="flex shrink-0 items-center rounded-xl bg-surface px-3 py-1.5 text-xs font-semibold text-fg-muted shadow ring-1 ring-line">
            <span aria-hidden>🧭</span>&nbsp;¿Cómo llego?
          </a>
          <a href="/buses/lineas" className="flex shrink-0 items-center rounded-xl bg-surface px-3 py-1.5 text-xs font-semibold text-fg-muted shadow ring-1 ring-line">Líneas</a>
          {favorites.map((id) => lines.find((l) => l.id === id)).filter((l): l is LineEntry => !!l).map((l) => (
            <button key={l.id} onClick={() => pickLine(l)} aria-pressed={focus?.id === l.id} title={l.companyName ? companyName(l.companyName) : undefined}
              className={`flex shrink-0 items-center gap-1 rounded-xl px-2 py-1 text-xs font-semibold shadow ring-1 ${focus?.id === l.id ? "bg-brand-600 text-white ring-transparent" : "bg-surface text-fg-muted ring-line"}`}>
              <span aria-hidden>★</span><LineBadge line={l.line} small /><span className="sr-only">Línea favorita {l.line}</span>
            </button>
          ))}
        </div>
      </div>

      <section
        className={`absolute inset-x-0 bottom-0 z-20 mx-auto max-w-xl rounded-t-3xl bg-raised shadow-[0_-8px_30px_rgba(0,0,0,.12)] transition-[height] duration-300 md:bottom-4 md:right-4 md:left-auto md:mx-0 md:w-96 md:rounded-3xl ${sheet === "open" ? "h-[65%]" : "h-[9rem] md:h-[70%]"}`}
        aria-labelledby="panel-colectivos"
      >
        <button className="flex w-full flex-col items-center pt-2 pb-1 md:hidden" onClick={() => setSheet(sheet === "open" ? "peek" : "open")}
          aria-label={focus ? "Detalle de la línea" : "Líneas cerca de acá"} aria-expanded={sheet === "open"} aria-controls="contenido-colectivos">
          <span className="h-1.5 w-10 rounded-full bg-fill-strong" aria-hidden />
        </button>
        <div id="contenido-colectivos" className="h-[calc(100%-1.5rem)] overflow-y-auto px-4 pb-4 md:pt-4">
          {focus ? (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <LineBadge line={focus.line} large />
                <div className="min-w-0 flex-1">
                  <h2 id="panel-colectivos" className="truncate font-bold">{focus.companyName ? companyName(focus.companyName) : "Empresa sin nombre"}</h2>
                  <p role="status" className="text-sm text-fg-subtle">
                    {liveCount === null ? "Buscando buses…" : liveCount === 0 ? "Sin buses en vivo ahora" : `${liveCount} ${liveCount === 1 ? "bus" : "buses"} en vivo`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <a className="text-sm font-semibold text-accent" href={`/buses/linea/${focus.id}`}>Ver línea →</a>
                  <button className="text-sm text-fg-muted underline" onClick={() => setFocus(null)}>Ver todas</button>
                </div>
              </div>
              <ul className="space-y-1" aria-label="Ramales">
                {focus.routes.map((r) => (
                  <li key={r.key} className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 hover:bg-surface-2">
                    <span className="min-w-0 text-sm">
                      <span className="font-semibold">{r.line ?? `Recorrido ${r.route}`}</span>
                      <span className="block truncate text-xs text-fg-subtle">
                        {r.from && r.to ? `${capitalize(r.from)} → ${capitalize(r.to)}` : "Extremos no publicados"}{r.direction ? ` · ${r.direction}` : ""}
                      </span>
                    </span>
                    <a href={whenToLeaveHref(r.companyCode, r.route)} className="shrink-0 text-xs font-semibold text-accent">⏱️ Cuándo salgo</a>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-fg-subtle">
                {focus.routes.some((r) => r.source === "observed") ? "Algunos ramales se dibujan según el GPS de los buses: lo publicado por el VMT no coincide." : "Recorridos publicados por el VMT."}
              </p>
            </div>
          ) : (
            <div>
              <h2 id="panel-colectivos" className="font-bold">{point?.gps ? "Cerca tuyo" : "Cerca de acá"}</h2>
              <p className="pb-2 text-xs text-fg-subtle">Líneas que pasan a unas tres cuadras{point?.gps ? " de tu ubicación" : " del centro del mapa"}.</p>
              {feed && feed.delayed.length > 0 && (
                <p role="status" className="mb-2 rounded-xl bg-warning-soft px-3 py-2 text-xs">
                  El VMT está mandando atrasados los datos de {feed.delayed.length === 1 ? companyName(feed.delayed[0].company) : `${feed.delayed.length} empresas`}: sus buses pueden no aparecer.
                </p>
              )}
              {!catalog && !catalogError && <p role="status" className="py-4 text-center text-sm text-fg-subtle">Cargando líneas…</p>}
              {catalogError && <p role="alert" className="py-4 text-center text-sm text-danger">No se pudieron bajar los recorridos. Probá de nuevo más tarde.</p>}
              {nearby && nearby.length === 0 && (
                <p className="py-4 text-center text-sm text-fg-subtle">No pasa ninguna línea publicada por acá. Mové el mapa o buscá una línea.</p>
              )}
              {nearby && <ArrivalList lines={nearby} now={now} label="Líneas cerca" onPick={(n) => { const l = lineOf(n); if (l) pickLine(l); }} />}
              <p className="pt-2 text-xs text-fg-subtle">Posiciones y recorridos: prototipo del VMT/MOPC. Las llegadas son una estimación.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

const STOPS_MINZOOM = 15;

/** Paradas del VMT, de cerca; al tocar una, su nombre y el enlace a su página con los próximos buses. */
function addStopLayer(map: maplibregl.Map) {
  map.addSource("stops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "stops", type: "circle", source: "stops", minzoom: STOPS_MINZOOM,
    paint: { "circle-radius": 5, "circle-color": "#ffffff", "circle-stroke-color": "#0f6b55", "circle-stroke-width": 2 },
  }, map.getLayer("bus-route") ? "bus-route" : undefined);
  map.on("click", "stops", (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = f.properties as { id: string; name: string };
    const root = document.createElement("div");
    root.className = "p-3";
    const name = document.createElement("p");
    name.className = "font-semibold text-fg";
    name.textContent = `🚏 ${p.name}`;
    const link = document.createElement("a");
    link.href = `/buses/parada/${encodeURIComponent(p.id)}`;
    link.className = "mt-1 block text-sm font-semibold text-accent";
    link.textContent = "Próximos buses →";
    root.append(name, link);
    new maplibregl.Popup({ offset: 8, closeButton: false, maxWidth: "260px" }).setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number]).setDOMContent(root).addTo(map);
  });
  map.on("mouseenter", "stops", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "stops", () => (map.getCanvas().style.cursor = ""));
}

const isMulti = (c: LngLat[] | LngLat[][]): c is LngLat[][] => Array.isArray(c[0]?.[0]);
const pointsOf = (c: LngLat[] | LngLat[][]): LngLat[] => (isMulti(c) ? c.flat() : c);
