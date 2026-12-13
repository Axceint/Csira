// Development entry: the production server plus a reset route.
// Production runs main.ts, which never imports this file.
import { serve } from "./signaling.ts";
import { Species } from "./species.ts";

if (process.env.NODE_ENV === "production") throw new Error("dev.ts must not run in production");
const secret = process.env.TURN_SECRET;
if (!secret) throw new Error("TURN_SECRET is not set; it must match coturn's static-auth-secret");
const port = Number(process.env.PORT ?? 8787);
const turnUrls = (process.env.TURN_URLS ?? "turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp").split(",");
const species = new Species(process.env.DB_PATH ?? "csira.db");

const server = serve({
  port,
  turnUrls,
  turnSecret: secret,
  species,
  routes(request, response) {
    if (request.url !== "/api/dev/reset") return false;
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "");
    // The custom header stops other web pages from sending this across origins.
    if (request.method !== "POST" || !local || request.headers["x-csira-dev"] !== "1") {
      response.writeHead(403).end();
      return true;
    }
    species.db.prepare("INSERT INTO epochs (id) VALUES (?)").run(species.epoch + 1);
    species.load();
    response.end(`epoch ${species.epoch}\n`);
    // Every tab reconnects and finds the new epoch.
    server.disconnect();
    return true;
  },
});
console.log(`DEV signaling on :${port}; reset with: npm run reset`);
