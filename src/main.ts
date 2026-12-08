import { createServer as createHttpServer } from "node:http";
import { authConfigFromEnv } from "./auth.js";
import { loadConfig } from "./config.js";
import { createHttpHandler } from "./http.js";
import { version } from "./version.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const auth = authConfigFromEnv();
const config = loadConfig();

if (!auth && !["127.0.0.1", "localhost", "::1"].includes(host)) {
  console.error("Refusing to listen on a non-loopback address without auth. Set the AUTH_* variables.");
  process.exit(1);
}

const server = createHttpServer(createHttpHandler(auth, config)).listen(port, host, () => {
  const aliases = [...config.connections.keys()].join(", ") || "none";
  console.log(`Patchbay ${version} listening on http://${host}:${port}/mcp (${auth ? "auth on" : "local mode, no auth"}; connections: ${aliases})`);
});

// Container Apps sends SIGTERM on scale-in: finish open requests, then exit.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
