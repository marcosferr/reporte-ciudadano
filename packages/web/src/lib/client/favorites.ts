/**
 * Líneas favoritas, guardadas solo en el teléfono (como los viajes de ¿Cuándo salgo?): el servidor no sabe cuáles son.
 */
const KEY = "rc:fav-lines";
export const FAVORITES_EVENT = "rc:favorites";

export function getFavoriteLines(storage: Pick<Storage, "getItem"> = localStorage): string[] {
  try {
    const v = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Agrega o saca una línea; devuelve si quedó como favorita. */
export function toggleFavoriteLine(id: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): boolean {
  const list = getFavoriteLines(storage);
  const on = !list.includes(id);
  const next = on ? [id, ...list].slice(0, 30) : list.filter((x) => x !== id);
  try {
    storage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* sin almacenamiento */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FAVORITES_EVENT));
  return on;
}
