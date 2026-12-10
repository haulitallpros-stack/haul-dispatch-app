import { api } from "./api.js";
import { enqueue } from "./offline.js";

// Sends a change now, or saves it on the device when offline so it syncs later (same queue the driver app uses).
export async function sendOrQueue(path, method, body) {
  if (!navigator.onLine) {
    await enqueue({ path, method, body });
    return { queued: true };
  }
  try {
    return await api(path, { method, body });
  } catch (err) {
    if (err.offline) {
      await enqueue({ path, method, body });
      return { queued: true };
    }
    throw err;
  }
}
