-- Qué recorridos pasan por cada parada del VMT (/paradas?id_itinerario=N), para la página de cada parada.
-- Se reemplaza entera con las paradas, una vez por día (places.ts, syncStops).
CREATE TABLE bus_stop_routes (
  stop_id       text NOT NULL,              -- places.source_id con source = 'vmt'
  company_code  int  NOT NULL,
  route_hex     text NOT NULL,              -- en minúsculas, como bus_routes
  PRIMARY KEY (stop_id, company_code, route_hex)
);
CREATE INDEX bus_stop_routes_route ON bus_stop_routes (company_code, route_hex);
