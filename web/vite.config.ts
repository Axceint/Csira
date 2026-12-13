import { defineConfig } from "vite";

export default defineConfig({
  server: {
    proxy: { "/signal": { target: "ws://localhost:8787", ws: true } },
    fs: { allow: [".."] },
  },
});
