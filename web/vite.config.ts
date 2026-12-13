import { defineConfig } from "vite";

// A second server can be checked beside the first by setting API_PORT.
const api = `localhost:${process.env.API_PORT ?? 8787}`;

export default defineConfig({
  server: {
    proxy: {
      "/signal": { target: `ws://${api}`, ws: true },
      "/api": `http://${api}`,
    },
    fs: { allow: [".."] },
  },
});
