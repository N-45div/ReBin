import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        station: resolve(__dirname, "index.html"),
        display: resolve(__dirname, "display.html"),
      },
    },
  },
  server: { host: true, port: 5173 },
});
