import { useEffect, useRef, useState } from "react";
import type { Catalog } from "@rc/core/bus-catalog";
import { nearbyArea, nearbyArrivals, type NearbyArea, type NearbyLine, type Tracks } from "@rc/core/nearby";
import { fetchLiveBuses, REFRESH_MS, startPolling, toLiveBus } from "../../lib/client/live-buses";
import { loadCatalog } from "../../lib/client/route-catalog";
import { ArrivalList } from "../transit/Arrivals";

// La parada del VMT puede estar corrida unos metros del trazado del recorrido.
const STOP_RADIUS_M = 100;

/** Próximos buses de las líneas que pasan por una parada, calculados en el teléfono como en ¿Cuándo salgo?. */
export default function StopArrivals({ lng, lat, keys }: { lng: number; lat: number; keys: string[] }) {
  const [lines, setLines] = useState<NearbyLine[] | null>(null);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(Date.now());
  const catalogRef = useRef<Catalog | null>(null);
  const areaRef = useRef<NearbyArea | null>(null);
  const tracksRef = useRef<Tracks>(new Map());

  useEffect(() => {
    let polling: ReturnType<typeof startPolling> | undefined;
    loadCatalog().then(({ catalog }) => {
      if (!catalog) return setError(true);
      catalogRef.current = catalog;
      areaRef.current = nearbyArea(catalog, [lng, lat], STOP_RADIUS_M, new Set(keys));
      setLines(areaRef.current.options.map((option) => ({ option, next: [] })));
      let first = true;
      polling = startPolling(async (signal) => {
        const feed = await fetchLiveBuses(signal, undefined, { snapshot: first });
        if (!feed || !catalogRef.current || !areaRef.current) return;
        first = false;
        const t = Date.now() - (feed.clockOffsetMs ?? 0);
        const r = nearbyArrivals(catalogRef.current, areaRef.current, tracksRef.current, feed.features.map(toLiveBus), t);
        tracksRef.current = r.tracks;
        setNow(t);
        setLines(r.lines);
      }, { intervalMs: REFRESH_MS });
    });
    return () => polling?.stop();
  }, []);

  if (error) return <p role="alert" className="text-danger">No se pudieron bajar los recorridos. Probá de nuevo más tarde.</p>;
  if (!lines) return <p role="status" className="text-fg-subtle">Buscando los próximos buses…</p>;
  if (!lines.length) return <p className="text-fg-subtle">Los recorridos publicados de esta parada no pasan por su ubicación.</p>;
  return <div className="card p-2"><ArrivalList lines={lines} now={now} label="Próximos buses" /></div>;
}
