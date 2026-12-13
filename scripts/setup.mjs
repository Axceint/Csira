// Installs the web and server packages and writes deploy/.env for local use.
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
for (const dir of ["web", "server"]) execSync(`npm --prefix ${dir} ci`, { cwd: root, stdio: "inherit" });

const env = `${root}/deploy/.env`;
if (existsSync(env)) {
  console.log("deploy/.env exists; leaving it alone");
} else {
  // The relay must be reached by an address both the browser and its container can use.
  const address = Object.entries(networkInterfaces())
    .filter(([name]) => !/vethernet|wsl|docker|^br-|veth|virtualbox|vmware|tun|tap/i.test(name))
    .flatMap(([, list]) => list ?? [])
    .find((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))?.address;
  if (!address) throw new Error("no network address found; connect to a network and run setup again");
  const turn = (transport) => `turn:${address}:3478?transport=${transport}`;
  writeFileSync(
    env,
    `TURN_SECRET=${randomBytes(24).toString("hex")}\nTURN_EXTERNAL_IP=${address}\nTURN_URLS=${turn("udp")},${turn("tcp")}\n`,
  );
  console.log(`wrote deploy/.env for ${address} (edit it if your network address changes)`);
}
