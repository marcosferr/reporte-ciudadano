-- Recorridos según el GPS (observed-routes.ts): el declarado con sus desvíos habituales, o armado entero si no hay
-- declarado o los buses hacen otro camino. Lo reemplaza entero RoutesObserver, una vez por semana. El catálogo usa
-- el observado en lugar del declarado cuando cambia algo (kind = 'rebuilt' o detours > 0).
CREATE TABLE bus_routes_observed (
  company_code  int         NOT NULL,
  route_hex     text        NOT NULL,              -- en minúsculas
  line          text,                              -- linea_label más frecuente de los buses de este recorrido
  kind          text        NOT NULL,              -- 'patched' | 'rebuilt'
  match_share   real        NOT NULL,              -- parte de las posiciones sobre el declarado (1 sin declarado)
  detours       int         NOT NULL,
  buses         int         NOT NULL,
  days          int         NOT NULL,
  geom          geometry(LineString, 4326) NOT NULL,
  built_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_code, route_hex)
);
