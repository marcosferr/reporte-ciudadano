import { buildObservedRoutes, readPositions, saveObservedRoutes } from "@rc/core/observed-store";
import { addDays, localParts, positionsKey } from "@rc/core/vmt-history";
import { getBytes } from "./vmt-store";

/**
 * Una vez por semana (infra/buses.ts): arma los recorridos según el GPS de los últimos `days` días de posiciones
 * (los Parquet de VmtCompactor) y los guarda. El catálogo los usa en lugar de los publicados cuando difieren (ver
 * @rc/core/bus-routes). Se puede invocar a mano con `{ "days": 10, "until": "AAAA-MM-DD" }`.
 */
export async function handler(event?: { days?: number; until?: string }) {
  const until = event?.until ?? addDays(localParts(new Date()).date, -1);
  const days = event?.days ?? 10;
  const dates = Array.from({ length: days }, (_, i) => addDays(until, -i)).reverse();
  const routes = await buildObservedRoutes(dates, async (date) => readPositions(await getBytes(positionsKey(date))));
  if (!routes.length) throw new Error(`sin recorridos observados de ${dates[0]} a ${until}`);
  await saveObservedRoutes(routes);
  const result = {
    from: dates[0], until, routes: routes.length,
    patched: routes.filter((r) => r.kind === "patched" && r.detours > 0).length,
    rebuilt: routes.filter((r) => r.kind === "rebuilt").length,
  };
  console.log("recorridos observados", result);
  return result;
}
