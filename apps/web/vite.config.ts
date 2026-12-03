import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 8704,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:8701",
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  preview: { port: 8705, strictPort: true },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});
