import { formatStamp } from "./model.js";

// Phone photos are 3-12 MB at full size (an iPhone shoots 4032x3024 or bigger). Every photo is shrunk on the
// phone before it is sent, so uploads are quick on a weak signal and always fit the server's limits.
export const PHOTO_MAX_BYTES = 2_400_000;

export class PhotoError extends Error {}

async function decode(file) {
  if (!file) throw new PhotoError("Choose a photo.");
  if (file.type && !file.type.startsWith("image/")) throw new PhotoError("That file is not a photo.");
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // fall through to <img>, which some browsers decode more formats with
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode"));
      el.src = url;
    });
    return img;
  } catch {
    const heic = /heic|heif/i.test(file.type || "") || /\.(heic|heif)$/i.test(file.name || "");
    throw new PhotoError(heic
      ? "This browser can't open HEIC photos. Take the photo with the camera button, or on iPhone set Settings > Camera > Formats to Most Compatible."
      : "Couldn't open that photo. Try taking it again.");
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function render(img, max, stampLine) {
  const w = img.width || img.naturalWidth;
  const h = img.height || img.naturalHeight;
  if (!w || !h) throw new PhotoError("That photo looks empty. Try taking it again.");
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoError("This phone ran out of memory for the photo. Close other apps and try again.");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (stampLine) {
    const band = Math.max(36, Math.round(canvas.height * 0.045));
    ctx.fillStyle = "rgba(0,0,0,0.7)";
    ctx.fillRect(0, canvas.height - band, canvas.width, band);
    ctx.fillStyle = "#fff";
    ctx.font = `${Math.round(band * 0.5)}px sans-serif`;
    ctx.fillText(stampLine, 10, canvas.height - Math.round(band * 0.32));
  }
  return canvas;
}

export const dataUrlBytes = (dataUrl) => Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);

// Returns a JPEG data URL no bigger than PHOTO_MAX_BYTES. `stamp` adds the time/GPS band used on proof photos.
// `targetBytes` (drop/pickup photos: ~1600px, ~200-300KB) lowers quality until the photo fits.
export async function shrinkPhoto(file, { max = 2000, quality = 0.8, stamp = null, targetBytes = null } = {}) {
  const img = await decode(file);
  try {
    let size = max;
    let q = quality;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const canvas = render(img, size, stamp);
      const out = canvas.toDataURL("image/jpeg", q);
      canvas.width = 0; canvas.height = 0; // free the memory right away (iOS Safari is strict)
      if (!out.startsWith("data:image/jpeg")) throw new PhotoError("This phone couldn't process the photo. Try again.");
      const bytes = dataUrlBytes(out);
      if (targetBytes && bytes > targetBytes && q > 0.5) {
        q = Math.max(0.5, q - 0.08);
        continue;
      }
      if (bytes <= PHOTO_MAX_BYTES) return out;
      size = Math.round(size * 0.8);
      q = Math.max(0.6, q - 0.06);
    }
    throw new PhotoError("That photo is too large. Try again.");
  } finally {
    img.close?.();
  }
}

export function stampText(takenAt, coords, tz) {
  return `${formatStamp(takenAt, tz)}  ${coords ? `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}` : "GPS off"}`;
}
