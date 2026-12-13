import { serve } from "./signaling.ts";
import { Species } from "./species.ts";

const secret = process.env.TURN_SECRET;
if (!secret) throw new Error("TURN_SECRET is not set; it must match coturn's static-auth-secret");
const port = Number(process.env.PORT ?? 8787);
const turnUrls = (process.env.TURN_URLS ?? "turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp").split(",");

const species = new Species(process.env.DB_PATH ?? "csira.db");
serve({ port, turnUrls, turnSecret: secret, species, trustProxy: process.env.TRUST_PROXY === "1" });
console.log(`signaling on :${port}, TURN ${turnUrls.join(" ")}`);
