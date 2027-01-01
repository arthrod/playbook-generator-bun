import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/playbook-schema.ts",
  out: "./migrations",
});
