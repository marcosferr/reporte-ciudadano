/**
 * Las líneas de colectivo tal como las conoce la gente: empresa y número ("Ñandutí, línea 30"), con todos sus ramales.
 * Se arman del catálogo de recorridos (bus-catalog.ts) y se buscan en el teléfono.
 */
import { normLine, type Catalog, type CatalogRoute } from "./bus-catalog";
import { normSearch } from "./place-search";

export interface LineEntry {
  /** `41-nanduti-sa`: número y empresa, para la URL de la línea (/buses/linea/41-nanduti-sa). */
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

const slugify = (s: string) => normSearch(s).replace(/ /g, "-");

/** El identificador de una línea en la URL. Sin número de línea, el recorrido (`recorrido-01de-nanduti-sa`). */
export function lineSlug(line: string | null, companyName: string | null, route?: string): string {
  const company = slugify(companyName ?? "") || "sin-empresa";
  const num = line ? slugify(normLine(line)) : "";
  return num ? `${num}-${company}` : `recorrido-${route ?? "0000"}-${company}`;
}

const order = (a: LineEntry, b: LineEntry) =>
  (a.line === null ? 1 : 0) - (b.line === null ? 1 : 0) ||
  (a.line ?? "").localeCompare(b.line ?? "", "es", { numeric: true }) ||
  (a.companyName ?? "").localeCompare(b.companyName ?? "", "es");

export function lineIndex(catalog: Catalog): LineEntry[] {
  const byId = new Map<string, LineEntry>();
  for (const r of catalog.routes.values()) {
    const line = r.line ? normLine(r.line) || null : null;
    const id = lineSlug(line ? r.line : null, r.companyName, r.route);
    let e = byId.get(id);
    // Dos empresas con el mismo nombre normalizado: la segunda lleva el código para no pisar a la primera.
    if (e && e.companyCode !== r.companyCode) e = byId.get(`${id}-${r.companyCode}`);
    if (!e) {
      const key = byId.has(id) ? `${id}-${r.companyCode}` : id;
      e = { id: key, companyCode: r.companyCode, companyName: r.companyName, line: line && r.line!.split(/\s*-\s*/)[0].trim(), routes: [], places: [], text: "" };
      byId.set(key, e);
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
