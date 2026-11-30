import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { busLayer } from "../../lib/client/buses";
import { lineColor } from "../../lib/client/line-color";
import type { LiveFeed } from "../../lib/client/live-buses";
import { BASEMAP_STYLE, collapseAttribution } from "../../lib/client/map";

type Coords = [number, number][] | [number, number][][];
export interface LineMapRoute { route: string; coords: Coords }

const isMulti = (c: Coords): c is [number, number][][] => Array.isArray(c[0]?.[0]);

/**
 * Los recorridos de una línea y sus buses en vivo. `declared`: los recorridos publicados por el VMT que el GPS
 * corrigió, para mostrarlos punteados y comparar.
 */
export default function LineMap({ companyCode, line, routes, declared = [] }: { companyCode: number; line: string | null; routes: LineMapRoute[]; declared?: LineMapRoute[] }) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map>(undefined);
  const [live, setLive] = useState<number | null>(null);
  const [showDeclared, setShowDeclared] = useState(false);

  useEffect(() => {
    const b = new maplibregl.LngLatBounds();
    for (const r of routes) for (const c of isMulti(r.coords) ? r.coords.flat() : r.coords) b.extend(c);
    const map = new maplibregl.Map({
      container: el.current!,
      style: BASEMAP_STYLE,
      ...(b.isEmpty() ? { center: [-57.6, -25.3], zoom: 11 } : { bounds: b, fitBoundsOptions: { padding: 30, maxZoom: 15 } }),
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      cooperativeGestures: true,
    });
    collapseAttribution(map);
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const color = lineColor(line);
    let layer: ReturnType<typeof busLayer> | undefined;
    map.on("load", () => {
      map.addSource("declared", {
        type: "geojson",
        data: { type: "FeatureCollection", features: declared.map((r) => ({ type: "Feature", geometry: { type: "MultiLineString", coordinates: isMulti(r.coords) ? r.coords : [r.coords] }, properties: {} })) },
      });
      map.addLayer({
        id: "declared", type: "line", source: "declared", layout: { visibility: "none", "line-cap": "round" },
        paint: { "line-color": "#495057", "line-width": 3, "line-dasharray": [1.5, 1.5], "line-opacity": 0.8 },
      });
      const onData = (feed: LiveFeed) =>
        setLive(feed.features.filter((f) => f.properties.companyCode === companyCode && (f.properties.line?.split(/\s*-\s*/)[0] ?? null) === line).length);
      layer = busLayer(map, { onData });
      layer.setFilter({ companyCode, ...(line ? { line } : {}) });
      layer.setRoutes(routes.map((r) => ({
        type: "Feature",
        geometry: isMulti(r.coords) ? { type: "MultiLineString", coordinates: r.coords } : { type: "LineString", coordinates: r.coords },
        properties: { color },
      })));
      layer.show(true);
    });
    return () => {
      layer?.destroy();
      map.remove();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer("declared")) map.setLayoutProperty("declared", "visibility", showDeclared ? "visible" : "none");
  }, [showDeclared]);

  return (
    <div className="space-y-2">
      <div ref={el} className="h-[55vh] min-h-72 w-full overflow-hidden rounded-2xl ring-1 ring-line" role="region" aria-label="Mapa de la línea con sus buses en vivo" />
      {declared.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showDeclared} onChange={(e) => setShowDeclared(e.target.checked)} />
          Mostrar también el recorrido oficial del VMT (punteado)
        </label>
      )}
      <p role="status" className="text-sm text-fg-muted">
        {live === null ? "Buscando buses en vivo…" : live === 0 ? "Ahora no hay buses de esta línea en el VMT." : `${live} ${live === 1 ? "bus" : "buses"} en vivo ahora.`}
      </p>
    </div>
  );
}
