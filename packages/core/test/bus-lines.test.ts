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
    expect(lines.map((l) => l.id)).toEqual(["8-4", "22-41", "8-410", "5-r0300"]);
    const l41 = lines.find((l) => l.id === "22-41")!;
    expect(l41.line).toBe("41");
    expect(l41.routes.map((r) => r.route)).toEqual(["00a1", "00a2"]);
    // "LAMBARÉ" y "LAMBARE" son el mismo lugar.
    expect(l41.places).toEqual(["LAMBARÉ", "ASUNCIÓN"]);
  });

  it("busca por número exacto primero, después por prefijo, empresa o lugar", () => {
    expect(searchLines(lines, "41").map((l) => l.id)).toEqual(["22-41", "8-410"]);
    expect(searchLines(lines, "4").map((l) => l.id)).toEqual(["8-4", "22-41", "8-410"]);
    expect(searchLines(lines, "nanduti").map((l) => l.id)).toEqual(["22-41"]);
    expect(searchLines(lines, "capiata").map((l) => l.id)).toEqual(["8-410"]);
    expect(searchLines(lines, "  ")).toEqual([]);
  });
});
