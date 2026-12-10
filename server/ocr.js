import { parseTicketText } from "../shared/ticketParse.js";
import { listFacilities } from "./store.js";

let workerPromise = null;

async function worker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      return createWorker("eng");
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export async function readTicket(buffer) {
  const facilities = listFacilities();
  try {
    const engine = await worker();
    const result = await engine.recognize(buffer);
    const text = result?.data?.text || "";
    return { ok: true, text, fields: parseTicketText(text, facilities) };
  } catch (err) {
    console.error("ticket ocr failed", err);
    return {
      ok: false,
      text: "",
      fields: parseTicketText("", facilities),
      error: "Couldn't read that ticket. Type the numbers from the paper.",
    };
  }
}
