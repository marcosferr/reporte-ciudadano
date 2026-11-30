/**
 * Las líneas de colectivo tal como las conoce la gente: empresa y número ("Ñandutí, línea 30"), con todos sus ramales.
 * Se arman del catálogo de recorridos (bus-catalog.ts) y se buscan en el teléfono.
 */
import { normLine, type Catalog, type CatalogRoute } from "./bus-catalog";
import { normSearch } from "./place-search";

export interface LineEntry {
  /** `22-41`: empresa y número. Va en la URL de la línea. */
  id: string;
  companyCode: number;
  companyName: string | null;
  /** El número sin ramal ("41"); `null` para recorridos que el VMT publica sin línea. */
  line: string | null;
  routes: CatalogRoute[];
  /** Orígenes y destinos de todos sus ramales, sin repetir, tal como los escribe el VMT. */
  places: string[];
  /** Texto normalizado para buscar. */
  text: string;
}

const order = (a: LineEntry, b: LineEntry) =>
  (a.line === null ? 1 : 0) - (b.line === null ? 1 : 0) ||
  (a.line ?? "").localeCompare(b.line ?? "", "es", { numeric: true }) ||
  (a.companyName ?? "").localeCompare(b.companyName ?? "", "es");

export function lineIndex(catalog: Catalog): LineEntry[] {
  const byId = new Map<string, LineEntry>();
  for (const r of catalog.routes.values()) {
    const line = r.line ? normLine(r.line) || null : null;
    const id = line ? `${r.companyCode}-${line.toLowerCase().replace(/[^a-z0-9]+/g, "")}` : `${r.companyCode}-r${r.route}`;
    let e = byId.get(id);
    if (!e) {
      e = { id, companyCode: r.companyCode, companyName: r.companyName, line: line && r.line!.split(/\s*-\s*/)[0].trim(), routes: [], places: [], text: "" };
      byId.set(id, e);
    }
    e.routes.push(r);
    for (const p of [r.from, r.to]) if (p && !e.places.some((q) => normSearch(q) === normSearch(p))) e.places.push(p);
  }
  for (const e of byId.values()) {
    e.routes.sort((a, b) => (a.line ?? "").localeCompare(b.line ?? "", "es", { numeric: true }) || a.route.localeCompare(b.route));
    e.text = normSearch([e.line ?? "", e.companyName ?? "", ...e.places].join(" "));
  }
  return [...byId.values()].sort(order);
}

/**
 * Busca por número ("41"), empresa ("nanduti") o lugar ("luque"). El número exacto va primero, después los que
 * empiezan igual y al final los que nombran la empresa o un lugar con todas las palabras buscadas.
 */
export function searchLines(lines: LineEntry[], query: string, limit = 8): LineEntry[] {
  const q = normSearch(query);
  if (!q) return [];
  const words = q.split(" ");
  const scored: { e: LineEntry; score: number }[] = [];
  for (const e of lines) {
    const num = e.line ? normSearch(e.line) : "";
    let score = 0;
    if (num && num === q) score = 3;
    else if (num && num.startsWith(q)) score = 2;
    else if (words.every((w) => e.text.includes(w))) score = 1;
    if (score) scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score || order(a.e, b.e)).slice(0, limit).map((s) => s.e);
}
