import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "notifications-unit", include: ["test/unit/**/*.test.ts"], environment: "node" },
});
