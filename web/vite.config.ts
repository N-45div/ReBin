import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        station: resolve(import.meta.dirname, "index.html"),
        display: resolve(import.meta.dirname, "display.html"),
        eval: resolve(import.meta.dirname, "eval.html"),
      },
    },
  },
  server: { host: true, port: 5173 },
});
