import * as admin from "firebase-admin";
import { onRequest } from "firebase-functions/v2/https";
import { defineString } from "firebase-functions/params";
import { validateRequest, IngestRequest } from "./validation";
import { normalizeFila } from "./normalize";
import { TransaccionDoc, BolsaDoc } from "./types";

admin.initializeApp();
const db = admin.firestore();

const apiKey = defineString("API_KEY");

export const ingest = onRequest(
  { region: "southamerica-east1", maxInstances: 10 },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ ok: false, error: "Method not allowed" });
      return;
    }

    const key = req.headers["x-api-key"];
    if (!key || key !== apiKey.value()) {
      res.status(401).json({ ok: false, error: "Invalid API key" });
      return;
    }

    const validation = validateRequest(req.body);
    if (!validation.valid) {
      res.status(400).json({ ok: false, error: validation.error });
      return;
    }

    const body = req.body as IngestRequest;
    const { depositarioId, bolsaArchivo } = body;

    const numeroBolsa = extractNumeroBolsa(bolsaArchivo);
    const bolsaId = `${depositarioId}_${numeroBolsa}`;

    let inserted = 0;
    let duplicates = 0;

    const batches: admin.firestore.WriteBatch[] = [];
    let currentBatch = db.batch();
    let opCount = 0;

    for (const fila of body.filas) {
      const existingSnap = await db
        .collection("transacciones")
        .where("depositarioId", "==", depositarioId)
        .where("transaccionOriginal", "==", fila.transaccion)
        .limit(1)
        .get();

      if (!existingSnap.empty) {
        duplicates++;
        continue;
      }

      const normalized = normalizeFila(fila);
      const transDoc: TransaccionDoc = {
        depositarioId,
        bolsaId,
        transaccionOriginal: fila.transaccion,
        operadorDni: normalized.dni,
        operadorNombre: normalized.nombre,
        sector: normalized.sector,
        turno: normalized.turno,
        fechaHora: admin.firestore.Timestamp.fromDate(normalized.fechaHora),
        billetes: normalized.billetes,
        totalDeposito: normalized.totalDeposito,
        totalBolsa: normalized.totalBolsa,
        cantTotalBilletes: normalized.cantTotalBilletes,
        moneda: normalized.moneda,
        creadoEn: admin.firestore.FieldValue.serverTimestamp(),
      };

      const transRef = db.collection("transacciones").doc();
      currentBatch.set(transRef, transDoc);
      opCount++;
      inserted++;

      if (opCount >= 498) {
        batches.push(currentBatch);
        currentBatch = db.batch();
        opCount = 0;
      }
    }

    if (inserted > 0) {
      const bolsaRef = db.collection("bolsas").doc(bolsaId);
      const lastFila = normalizeFila(body.filas[body.filas.length - 1]);

      const bolsaData: Partial<BolsaDoc> = {
        depositarioId,
        numero: numeroBolsa,
        archivoOrigen: bolsaArchivo,
        totalAcumulado: lastFila.totalBolsa,
        totalBilletes: lastFila.cantTotalBilletes,
        moneda: lastFila.moneda,
      };

      currentBatch.set(
        bolsaRef,
        {
          ...bolsaData,
          fechaInicio: admin.firestore.FieldValue.serverTimestamp(),
          cantTransacciones: admin.firestore.FieldValue.increment(inserted),
        },
        { merge: true }
      );

      const depRef = db.collection("depositarios").doc(depositarioId);
      currentBatch.set(
        depRef,
        { ultimaActividad: admin.firestore.FieldValue.serverTimestamp() },
        { merge: true }
      );
      opCount += 2;
    }

    if (opCount > 0) {
      batches.push(currentBatch);
    }

    for (const batch of batches) {
      await batch.commit();
    }

    res.status(200).json({ ok: true, inserted, duplicates, bolsaId });
  }
);

function extractNumeroBolsa(archivo: string): number {
  const match = archivo.match(/Bolsa_(\d+)\.csv/i);
  return match ? parseInt(match[1], 10) : 0;
}
