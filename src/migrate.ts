import dotenv from "dotenv";

dotenv.config();

const isProduction = process.env.NODE_ENV === "production";

const envPath = isProduction ? ".env" : ".env.example";
dotenv.config({ path: envPath, override: true });

import { runMigrations } from "./migrations/runner.js";

const fresh = process.argv.includes("--fresh");

runMigrations({ fresh }).catch((error: unknown) => {
    console.error("\nMIGRATION FAILED:", error instanceof Error ? error.message : error);
    console.error("No record was written for the failed file, so it will be retried on the next run.");
    process.exitCode = 1;
});
