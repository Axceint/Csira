import { serve } from "./signaling.ts";

const secret = process.env.TURN_SECRET;
if (!secret) throw new Error("TURN_SECRET is not set; it must match coturn's static-auth-secret");
const port = Number(process.env.PORT ?? 8787);
const turnUrls = (process.env.TURN_URLS ?? "turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp").split(",");

serve({ port, turnUrls, turnSecret: secret });
console.log(`signaling on :${port}, TURN ${turnUrls.join(" ")}`);
