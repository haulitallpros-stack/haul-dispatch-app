import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { uploadDir } from "./db.js";
import { httpError } from "./util.js";

const MIME_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function saveDataUrl(dataUrl, prefix = "file") {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!match) throw httpError(400, /^data:image\/hei[cf]/i.test(String(dataUrl || "")) ? "HEIC photos can't be shown in the app. Take the photo with the camera button, or set iPhone Settings > Camera > Formats to Most Compatible." : "Upload a PNG, JPEG, or WebP photo.");
  const mime = match[1];
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buf.length) throw httpError(400, "That photo was empty.");
  if (buf.length > 12_000_000) throw httpError(400, "That photo is over 12 MB. Take it again; the app shrinks new photos.");
  const filename = `${prefix}-${randomUUID()}.${MIME_EXT[mime]}`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  return { filename, mime, byteSize: buf.length };
}

export function saveBuffer(buf, ext, prefix = "file") {
  const filename = `${prefix}-${randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  return filename;
}

export function safeUploadPath(filename) {
  if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const full = path.join(uploadDir, filename);
  if (!full.startsWith(uploadDir)) return null;
  if (!fs.existsSync(full)) return null;
  return full;
}

export function removeUpload(filename) {
  const full = safeUploadPath(filename);
  if (full) fs.rmSync(full, { force: true });
}

const CERT_MIME_EXT = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function saveCertificateDataUrl(dataUrl, originalName = "", prefix = "fac-cert") {
  const match = /^data:(application\/pdf|image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!match) throw httpError(400, "Upload a PDF, PNG, JPEG, or WebP diversion certificate.");
  const mime = match[1];
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buf.length) throw httpError(400, "That certificate file was empty.");
  if (buf.length > 15_000_000) throw httpError(400, "Certificate file is over 15 MB.");
  const ext = CERT_MIME_EXT[mime];
  const filename = `${prefix}-${randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  const cleanName = String(originalName || "").replace(/[^a-zA-Z0-9._ -]/g, "").trim().slice(0, 120) || `certificate.${ext}`;
  return { filename, mime, originalName: cleanName, byteSize: buf.length };
}
