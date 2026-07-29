import { FilaCSV } from "./types";

interface NormalizedFila {
  dni: string;
  nombre: string;
  sector: string;
  turno: string;
  fechaHora: Date;
  billetes: Record<string, number>;
  totalDeposito: number;
  totalBolsa: number;
  cantTotalBilletes: number;
  moneda: string;
}

export function normalizeFila(fila: FilaCSV): NormalizedFila {
  const { sector, turno } = parseSectorTurno(fila.sector);

  return {
    dni: fila.dni.trim(),
    nombre: toTitleCase(fila.nombre.trim()),
    sector,
    turno,
    fechaHora: new Date(fila.fechaHora.trim()),
    billetes: normalizeBilletes(fila.billetes),
    totalDeposito: fila.totalDeposito,
    totalBolsa: fila.totalBolsa,
    cantTotalBilletes: fila.cantTotalBilletes,
    moneda: fila.moneda.trim(),
  };
}

function toTitleCase(str: string): string {
  return str
    .toLowerCase()
    .replace(/(?:^|\s)\S/g, (char) => char.toUpperCase());
}

function parseSectorTurno(raw: string): { sector: string; turno: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.+?)\s+Turno\s+(.+)$/i);
  if (match) {
    return { sector: match[1].trim(), turno: match[2].trim() };
  }
  return { sector: trimmed, turno: "Sin turno" };
}

function normalizeBilletes(
  billetes: Record<string, number>
): Record<string, number> {
  const keys = ["2000", "1000", "500", "200", "100", "50", "20", "10"];
  const normalized: Record<string, number> = {};
  for (const key of keys) {
    normalized[key] = billetes[key] ?? 0;
  }
  return normalized;
}
