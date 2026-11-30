/**
 * Arma los recorridos observados con los Parquet de posiciones bajados de S3 y los guarda en la base local.
 *
 *   pnpm --filter @rc/core observe-routes -- <carpeta positions/> [días=10] [hasta=AAAA-MM-DD]
 */
import { readFile } from "node:fs/promises";
import { closeDb } from "../src/db";
import { buildObservedRoutes, readPositions, saveObservedRoutes } from "../src/observed-store";
import { addDays } from "../src/vmt-history";

const [dir, daysArg = "10", untilArg] = process.argv.slice(2).filter((a) => a !== "--");
if (!dir) throw new Error("Uso: observe-routes <carpeta positions/> [días] [hasta]");
const until = untilArg ?? addDays(new Date().toISOString().slice(0, 10), -1);
const dates = Array.from({ length: Number(daysArg) }, (_, i) => addDays(until, -i)).reverse();
const routes = await buildObservedRoutes(dates, async (date) => {
  const buf = await readFile(`${dir}/date=${date}/positions.parquet`);
  return readPositions(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
});
await saveObservedRoutes(routes);
const changed = routes.filter((r) => r.kind === "rebuilt" || r.detours > 0);
console.log(`Recorridos observados: ${routes.length} (${changed.length} distintos del declarado: ${changed.filter((r) => r.kind === "rebuilt").length} armados de cero) con ${dates[0]} a ${dates.at(-1)}`);
await closeDb();
