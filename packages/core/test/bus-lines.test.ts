import { describe, expect, it } from "vitest";
import { buildCatalog } from "../src/bus-catalog";
import { lineIndex, searchLines } from "../src/bus-lines";
import { file, route } from "./transit-fixtures";

const catalog = buildCatalog(file([
  route(22, "00a1", [[0, 0], [1000, 0]], { line: "41 - 1", companyName: "ÑANDUTI SA", from: "LAMBARÉ", to: "ASUNCIÓN" }),
  route(22, "00a2", [[1000, 0], [0, 0]], { line: "41 - 2", companyName: "ÑANDUTI SA", from: "ASUNCIÓN", to: "LAMBARE" }),
  route(8, "0200", [[0, 0], [0, 1000]], { line: "4", companyName: "MAGNO SA", from: "LUQUE", to: "ASUNCIÓN" }),
  route(8, "0201", [[0, 0], [0, 1000]], { line: "410", companyName: "MAGNO SA", from: "CAPIATÁ", to: "ASUNCIÓN" }),
  route(5, "0300", [[0, 0], [500, 500]], { line: null, companyName: "SAN ISIDRO SRL", from: null, to: null }),
]));
const lines = lineIndex(catalog);

describe("líneas", () => {
  it("junta los ramales de una línea y ordena por número", () => {
    expect(lines.map((l) => l.id)).toEqual(["4-magno-sa", "41-nanduti-sa", "410-magno-sa", "recorrido-0300-san-isidro-srl"]);
    const l41 = lines.find((l) => l.id === "41-nanduti-sa")!;
    expect(l41.line).toBe("41");
    expect(l41.routes.map((r) => r.route)).toEqual(["00a1", "00a2"]);
    // "LAMBARÉ" y "LAMBARE" son el mismo lugar.
    expect(l41.places).toEqual(["LAMBARÉ", "ASUNCIÓN"]);
  });

  it("da a cada línea una URL legible y distingue empresas con el mismo nombre", () => {
    const twin = lineIndex(buildCatalog(file([
      route(1, "0001", [[0, 0], [10, 0]], { line: "5", companyName: "LA SA" }),
      route(2, "0002", [[0, 0], [10, 0]], { line: "5", companyName: "LA SA" }),
    ])));
    expect(twin.map((l) => l.id).sort()).toEqual(["5-la-sa", "5-la-sa-2"]);
  });

  it("busca por número exacto primero, después por prefijo, empresa o lugar", () => {
    expect(searchLines(lines, "41").map((l) => l.id)).toEqual(["41-nanduti-sa", "410-magno-sa"]);
    expect(searchLines(lines, "4").map((l) => l.id)).toEqual(["4-magno-sa", "41-nanduti-sa", "410-magno-sa"]);
    expect(searchLines(lines, "nanduti").map((l) => l.id)).toEqual(["41-nanduti-sa"]);
    expect(searchLines(lines, "capiata").map((l) => l.id)).toEqual(["410-magno-sa"]);
    expect(searchLines(lines, "  ")).toEqual([]);
  });
});
