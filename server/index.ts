/**
 * Production entry point: serves the API and (when dist/ has been built) the
 * client on one port. Configure with PORT and QUORUM_DATA.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app";
import { PollStore } from "./store";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number.parseInt(process.env.PORT ?? "5183", 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid PORT: ${process.env.PORT}`);
  process.exit(1);
}

const dataFile = process.env.QUORUM_DATA ?? path.join(root, "data", "quorum.json");
const distDir = path.join(root, "dist");
const hasClient = existsSync(path.join(distDir, "index.html"));

let store: PollStore;
try {
  store = new PollStore(dataFile, { seed: true });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error("Move or delete the data file to start fresh with the demo polls.");
  process.exit(1);
}

const app = createApp({ store, distDir });
const server = app.listen(port, () => {
  console.log(`Quorum is listening on http://localhost:${port}`);
  console.log(`  data file: ${dataFile}`);
  if (hasClient) {
    console.log("  serving the built client from dist/");
  } else {
    console.log("  dist/ not found — API only. Run \"npm run build\" to serve the app.");
  }
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Set PORT to a free port and try again.`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
