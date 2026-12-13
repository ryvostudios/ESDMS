import config from "./config/env.js";
import app from "./app.js";
import { checkDatabaseConnection } from "./config/database.js";
import { startOutboxProcessor } from "./shared/notifications/outbox.processor.js";
import { startJobTimer } from "./shared/jobs/runner.js";

async function startServer() {
  try {
    await checkDatabaseConnection();
    console.log("PostgreSQL connected");

    const server = app.listen(config.port, config.host, () => {
      console.log(`E-Set API running on http://${config.host}:${config.port}`);
    });

    const stopOutboxProcessor = startOutboxProcessor();
    const stopJobTimer = startJobTimer();

    function shutdown(signal) {
      console.log(`${signal} received. Shutting down.`);

      stopOutboxProcessor();
      stopJobTimer();
      server.close(() => {
        process.exit(0);
      });
    }

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  } catch {
    // No driver fields or attached client objects belong in startup logs.
    console.error("Failed to connect to PostgreSQL.");
    process.exit(1);
  }
}

startServer();
