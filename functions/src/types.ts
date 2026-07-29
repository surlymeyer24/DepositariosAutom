import { firestore } from "firebase-admin";

export interface TransaccionDoc {
  depositarioId: string;
  bolsaId: string;
  transaccionOriginal: number;
  operadorDni: string;
  operadorNombre: string;
  sector: string;
  turno: string;
  fechaHora: firestore.Timestamp;
  billetes: Record<string, number>;
  totalDeposito: number;
  totalBolsa: number;
  cantTotalBilletes: number;
  moneda: string;
  creadoEn: firestore.FieldValue;
}

export interface BolsaDoc {
  depositarioId: string;
  numero: number;
  archivoOrigen: string;
  fechaInicio: firestore.FieldValue;
  fechaFin: firestore.Timestamp | null;
  totalAcumulado: number;
  totalBilletes: number;
  cantTransacciones: number | firestore.FieldValue;
  moneda: string;
}

export interface FilaCSV {
  transaccion: number;
  dni: string;
  nombre: string;
  sector: string;
  fechaHora: string;
  billetes: Record<string, number>;
  totalDeposito: number;
  totalBolsa: number;
  cantTotalBilletes: number;
  moneda: string;
}
