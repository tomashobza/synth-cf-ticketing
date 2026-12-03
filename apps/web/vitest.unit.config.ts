import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { name: "web-unit", include: ["test/unit/**/*.test.ts"], environment: "happy-dom" },
});
