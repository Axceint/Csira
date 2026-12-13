// Builds the WASM, then runs the signaling server and the web server together.
import { execSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
if (!existsSync(`${root}/deploy/.env`)) throw new Error("run `npm run setup` first");
execSync("npm --prefix web run wasm", { cwd: root, stdio: "inherit" });

const children = [
  spawn(process.execPath, ["--env-file=../deploy/.env", "dev.ts"], { cwd: `${root}/server`, stdio: "inherit" }),
  spawn(process.execPath, ["node_modules/vite/bin/vite.js"], { cwd: `${root}/web`, stdio: "inherit" }),
];
const stop = () => children.forEach((child) => child.kill());
for (const child of children) child.on("exit", (code) => {
  stop();
  process.exitCode ||= code ?? 0;
});
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
