import { createApp } from "./app.js";
import { listenUrls } from "./config.js";

const app = createApp();
try {
  const port = await app.listen();
  console.log(`Shooting Scoring System v${app.version}`);
  for (const url of listenUrls(app.config.host, port)) console.log(`  ${url}`);
  console.log(`  Data: ${app.config.dataDir}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

// Stop in an orderly way. `code` is the exit code. A process manager starts the
// server again after a code that is not 0 (for example `Restart=on-failure`).
let stopping = false;
async function stop(signal, code = 0) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: stopping`);
  const timer = setTimeout(() => process.exit(1), 10_000);
  timer.unref();
  try {
    await app.close();
  } finally {
    process.exit(code);
  }
}
app.server.on("lock-lost", () => stop("lock lost", 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(signal));
for (const event of ["uncaughtException", "unhandledRejection"])
  process.on(event, (error) => {
    console.error(`${event}:`, error);
    process.exitCode = 1;
    stop(event, 1).finally(() => process.exit(1));
  });
