import { FilaCSV } from "./types";

export interface IngestRequest {
  depositarioId: string;
  bolsaArchivo: string;
  filas: FilaCSV[];
}

interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validateRequest(body: unknown): ValidationResult {
  if (!body || typeof body !== "object") {
    return { valid: false, error: "Request body is empty or not an object" };
  }

  const b = body as Record<string, unknown>;

  if (!b.depositarioId || typeof b.depositarioId !== "string") {
    return { valid: false, error: "depositarioId is required and must be a string" };
  }

  if (!b.bolsaArchivo || typeof b.bolsaArchivo !== "string") {
    return { valid: false, error: "bolsaArchivo is required and must be a string" };
  }

  if (!Array.isArray(b.filas) || b.filas.length === 0) {
    return { valid: false, error: "filas is required and must be a non-empty array" };
  }

  for (let i = 0; i < b.filas.length; i++) {
    const fila = b.filas[i] as Record<string, unknown>;

    if (typeof fila.transaccion !== "number") {
      return { valid: false, error: `filas[${i}].transaccion must be a number` };
    }
    if (typeof fila.dni !== "string") {
      return { valid: false, error: `filas[${i}].dni must be a string` };
    }
    if (typeof fila.nombre !== "string") {
      return { valid: false, error: `filas[${i}].nombre must be a string` };
    }
    if (typeof fila.sector !== "string") {
      return { valid: false, error: `filas[${i}].sector must be a string` };
    }
    if (typeof fila.fechaHora !== "string") {
      return { valid: false, error: `filas[${i}].fechaHora must be a string` };
    }
    if (typeof fila.totalDeposito !== "number") {
      return { valid: false, error: `filas[${i}].totalDeposito must be a number` };
    }
    if (typeof fila.totalBolsa !== "number") {
      return { valid: false, error: `filas[${i}].totalBolsa must be a number` };
    }
    if (!fila.billetes || typeof fila.billetes !== "object") {
      return { valid: false, error: `filas[${i}].billetes must be an object` };
    }
  }

  return { valid: true };
}
