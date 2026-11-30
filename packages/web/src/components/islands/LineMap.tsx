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

/** Los recorridos de una línea y sus buses en vivo. */
export default function LineMap({ companyCode, line, routes }: { companyCode: number; line: string | null; routes: LineMapRoute[] }) {
  const el = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<number | null>(null);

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
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const color = lineColor(line);
    let layer: ReturnType<typeof busLayer> | undefined;
    map.on("load", () => {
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

  return (
    <div className="space-y-2">
      <div ref={el} className="h-[55vh] min-h-72 w-full overflow-hidden rounded-2xl ring-1 ring-line" role="region" aria-label="Mapa de la línea con sus buses en vivo" />
      <p role="status" className="text-sm text-fg-muted">
        {live === null ? "Buscando buses en vivo…" : live === 0 ? "Ahora no hay buses de esta línea en el VMT." : `${live} ${live === 1 ? "bus" : "buses"} en vivo ahora.`}
      </p>
    </div>
  );
}
