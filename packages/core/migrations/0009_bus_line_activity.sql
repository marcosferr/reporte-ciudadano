-- Actividad por hora y línea (empresa y número, sin ramal): buses distintos aunque cambien de ramal en la hora.
-- La calcula VmtCompactor junto con bus_route_activity; la página de cada línea muestra su promedio por hora.
CREATE TABLE bus_line_activity (
  hour          timestamptz NOT NULL,     -- inicio de la hora
  company_code  int         NOT NULL,
  line          text        NOT NULL,     -- número de línea normalizado ("41" para "41 - 1")
  buses         int         NOT NULL,     -- buses distintos que reportaron en la hora
  moving_buses  int         NOT NULL,     -- de esos, los que reportaron alguna vez a 5 km/h o más
  PRIMARY KEY (hour, company_code, line)
);
CREATE INDEX bus_line_activity_line ON bus_line_activity (company_code, line, hour);
