import type { NearbyLine } from "@rc/core/nearby";
import { lineColor } from "../../lib/client/line-color";
import { capitalize, companyName, minutesRange } from "../../lib/client/transit-format";

export function LineBadge({ line, large = false, small = false }: { line: string | null; large?: boolean; small?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-lg font-bold text-white ${large ? "h-11 min-w-11 px-2 text-lg" : small ? "h-6 min-w-6 px-1 text-xs" : "h-8 min-w-8 px-1.5 text-sm"}`}
      style={{ background: lineColor(line) }}>
      {line ?? "?"}
    </span>
  );
}

/**
 * Las líneas de un lugar con sus próximas llegadas ("9–14 min"), como en "Cerca de acá" y en cada parada. `now` es la
 * hora real (el reloj del teléfono corregido con el del servidor).
 */
export function ArrivalList({ lines, now, onPick, limit = 25, label }: {
  lines: NearbyLine[]; now: number; onPick?: (n: NearbyLine) => void; limit?: number; label: string;
}) {
  return (
    <ul aria-label={label} aria-live="polite">
      {lines.slice(0, limit).map((n) => {
        const next = n.next[0];
        const body = (
          <>
            <LineBadge line={n.option.line} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{n.option.destination ? `Hacia ${capitalize(n.option.destination)}` : "Destino no publicado"}</span>
              <span className="block truncate text-xs text-fg-subtle">{n.option.companyName ? companyName(n.option.companyName) : "Empresa sin nombre"}</span>
            </span>
            <span className="shrink-0 text-right text-sm">
              {next ? (
                <>
                  <span className="block font-bold text-accent">{minutesRange(next.earlyAt - now, next.lateAt - now)}</span>
                  {n.next.length > 1 && <span className="block text-xs text-fg-subtle">y {minutesRange(n.next[1].earlyAt - now, n.next[1].lateAt - now)}</span>}
                </>
              ) : (
                <span className="text-xs text-fg-subtle">Sin buses en camino</span>
              )}
            </span>
          </>
        );
        return (
          <li key={n.option.id}>
            {onPick ? (
              <button className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-surface-2" onClick={() => onPick(n)}>{body}</button>
            ) : (
              <div className="flex items-center gap-3 px-2 py-2">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
