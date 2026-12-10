export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error("You are offline.");
    err.offline = true;
    throw err;
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: usually the host's own error page while the server restarts after a deploy.
    data = { error: res.status === 413 ? "That upload is too big. Take the photo again." : res.status >= 500 || res.status === 404 ? "The server is restarting or busy. Wait a minute and try again." : `Unexpected reply from the server (${res.status}).` };
    if (res.ok) {
      const err = new Error(data.error);
      err.status = res.status;
      throw err;
    }
  }
  if (res.status === 401 && !path.startsWith("/api/auth/login")) {
    window.dispatchEvent(new Event("haul:unauthorized"));
  }
  if (!res.ok) {
    const err = new Error(data?.error || res.statusText);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error("Choose a photo."));
    if (file.size > 8_000_000) return reject(new Error("That file is over 8 MB."));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read that photo."));
    reader.readAsDataURL(file);
  });
}
