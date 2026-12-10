import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const kids = [
  spawn(process.execPath, ["--watch", "server/index.js"], { cwd: root, stdio: "inherit" }),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "0.0.0.0"], { cwd: root, stdio: "inherit" }),
];

function stop() {
  for (const kid of kids) kid.kill("SIGTERM");
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
