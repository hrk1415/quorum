/**
 * Development runner: starts the Express API on :8788 (tsx watch) and Vite on
 * :5183 (which proxies /api to the API). One command, two processes.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiPort = process.env.QUORUM_API_PORT ?? "8788";
const webPort = process.env.QUORUM_WEB_PORT ?? "5183";

const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const viteCli = path.join(root, "node_modules", "vite", "bin", "vite.js");

for (const [label, file] of [
  ["tsx", tsxCli],
  ["vite", viteCli],
]) {
  if (!existsSync(file)) {
    console.error(`Could not find ${label} at ${file}. Run "npm install" first.`);
    process.exit(1);
  }
}

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill();
      } catch {
        // already gone
      }
    }
  }
  setTimeout(() => process.exit(code), 150);
}

function launch(label, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`${label} exited with code ${code ?? 0}; stopping the other process.`);
      shutdown(code ?? 1);
    }
  });
  children.push(child);
}

launch("api", [tsxCli, "server/index.ts"], { PORT: apiPort });
launch("web", [viteCli, "--port", webPort, "--strictPort"], { QUORUM_API_PORT: apiPort });

console.log(`Quorum dev: web http://localhost:${webPort}  ·  api http://localhost:${apiPort}`);
console.log("Press Ctrl+C to stop both.");

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
