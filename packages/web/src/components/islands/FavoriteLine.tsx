import { useEffect, useState } from "react";
import { FAVORITES_EVENT, getFavoriteLines, toggleFavoriteLine } from "../../lib/client/favorites";

/** Botón para guardar la línea entre las favoritas (en el teléfono). */
export default function FavoriteLine({ id, name }: { id: string; name: string }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const read = () => setOn(getFavoriteLines().includes(id));
    read();
    window.addEventListener(FAVORITES_EVENT, read);
    return () => window.removeEventListener(FAVORITES_EVENT, read);
  }, [id]);
  return (
    <button className={`btn ${on ? "btn-primary" : "btn-ghost ring-1 ring-line"}`} aria-pressed={on} onClick={() => setOn(toggleFavoriteLine(id))}
      aria-label={on ? `Quitar ${name} de favoritas` : `Guardar ${name} como favorita`}>
      <span aria-hidden>{on ? "★" : "☆"}</span> {on ? "Favorita" : "Guardar"}
    </button>
  );
}
