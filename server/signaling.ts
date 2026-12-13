import { createHmac, randomBytes, randomInt } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  MAX_MESSAGE_BYTES,
  MAX_PEERS,
  parseToServer,
  relayOnly,
  type FromServer,
  type IceServer,
} from "../shared/protocol.ts";
import type { Species } from "./species.ts";

/** Peers a newcomer is introduced to. */
const INTRODUCTIONS = 3;
const MAX_CONNECTIONS = 500;
const MAX_PER_ADDRESS = 16;
const MESSAGES_PER_MINUTE = 60;
const CREDENTIAL_SECONDS = 3600;
const TICK_MS = 1000;
const ANNOUNCE_EVERY = 3;
const RECORD_CACHE_MS = 5000;

export interface Options {
  port: number;
  turnUrls: string[];
  turnSecret: string;
  species: Species;
  tickMs?: number;
  /** Extra HTTP routes; returns true when it handled the request. */
  routes?: (request: IncomingMessage, response: ServerResponse) => boolean;
  /** Set only behind our own reverse proxy, which appends the real client address. */
  trustProxy?: boolean;
}

interface Peer {
  socket: WebSocket;
  /** Peers this one has been introduced to; signals go nowhere else. */
  links: Set<string>;
  budget: number;
}

/** Short-lived credentials in the form coturn's `use-auth-secret` expects. */
export function turnCredentials(urls: string[], secret: string, id: string, now = Date.now()): IceServer {
  const username = `${Math.floor(now / 1000) + CREDENTIAL_SECONDS}:${id}`;
  return { urls, username, credential: createHmac("sha1", secret).update(username).digest("base64") };
}

export function serve({ port, turnUrls, turnSecret, species, tickMs = TICK_MS, routes, trustProxy }: Options) {
  const peers = new Map<string, Peer>();
  const addresses = new Map<string, number>();
  let cached = { at: 0, body: "" };
  const http = createServer((request, response) => {
    if (routes?.(request, response)) return;
    if (request.method !== "GET" || request.url !== "/api/record") return void response.writeHead(404).end();
    if (Date.now() - cached.at >= RECORD_CACHE_MS || species.state === "extinct") {
      cached = { at: Date.now(), body: JSON.stringify(species.record()) };
    }
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(cached.body);
  });
  const server = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  const send = (peer: Peer, message: FromServer) => peer.socket.send(JSON.stringify(message));
  const broadcast = (message: FromServer) => peers.forEach((p) => send(p, message));

  let ticks = 0;
  const tick = setInterval(() => {
    if (species.tick()) return broadcast({ type: "extinct" });
    // Hand genesis on if the chosen founder left or stayed empty. Picking at random
    // means one broken tab cannot hold it for ever.
    if (species.state === "unborn" && peers.size > 0) {
      const [id, peer] = [...peers][randomInt(peers.size)];
      if (species.claimGenesis(id)) send(peer, { type: "found" });
    }
    if (++ticks % ANNOUNCE_EVERY === 0 && species.state === "alive") {
      const { population, hosts } = species.totals();
      broadcast({ type: "species", population, hosts, age: species.age() });
    }
  }, tickMs);
  const refill = setInterval(() => peers.forEach((p) => (p.budget = MESSAGES_PER_MINUTE)), 60_000);
  http.on("close", () => {
    clearInterval(tick);
    clearInterval(refill);
  });

  server.on("connection", (socket, request) => {
    const forwarded = trustProxy ? String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() : "";
    const address = forwarded || request.socket.remoteAddress || "";
    const held = addresses.get(address) ?? 0;
    if (peers.size >= MAX_CONNECTIONS || held >= MAX_PER_ADDRESS) return socket.close(1013, "full");
    addresses.set(address, held + 1);
    const id = randomBytes(8).toString("hex");
    const peer: Peer = { socket, links: new Set(), budget: MESSAGES_PER_MINUTE };
    const extinct = species.state === "extinct";

    const open = extinct ? [] : [...peers].filter(([, p]) => p.links.size < MAX_PEERS);
    const chosen: string[] = [];
    while (chosen.length < INTRODUCTIONS && open.length > 0) {
      const [[otherId, other]] = open.splice(randomInt(open.length), 1);
      chosen.push(otherId);
      other.links.add(id);
      peer.links.add(otherId);
    }
    peers.set(id, peer);
    const iceServers = extinct ? [] : [turnCredentials(turnUrls, turnSecret, id)];
    send(peer, { type: "welcome", id, epoch: species.epoch, state: species.state, iceServers });
    if (species.claimGenesis(id)) send(peer, { type: "found" });
    send(peer, { type: "peers", ids: chosen });

    socket.on("message", (data, isBinary) => {
      if (isBinary || peer.budget-- <= 0) return socket.close(1008, "too much");
      const message = parseToServer(data.toString());
      if (!message) return socket.close(1008, "bad message");
      if (message.type === "beat") {
        // A tab that slept through an extinction is told again.
        if (species.state === "extinct") return send(peer, { type: "extinct" });
        return species.beat(id, message);
      }
      const target = peer.links.has(message.to) ? peers.get(message.to) : undefined;
      if (!target) return;
      const { kind, sdp } = message.signal;
      send(target, { type: "signal", from: id, signal: { kind, sdp: relayOnly(sdp) } });
    });
    socket.on("error", () => socket.close());
    socket.on("close", () => {
      const still = addresses.get(address)! - 1;
      if (still) addresses.set(address, still);
      else addresses.delete(address);
      peers.delete(id);
      species.leave(id);
      for (const otherId of peer.links) {
        const other = peers.get(otherId);
        if (!other) continue;
        other.links.delete(id);
        send(other, { type: "gone", id });
      }
    });
  });
  http.listen(port);
  return {
    http,
    /** Drops every tab; each reconnects on its own. */
    disconnect: () => server.clients.forEach((c) => c.terminate()),
    close() {
      server.clients.forEach((c) => c.terminate());
      server.close();
      http.close();
    },
  };
}
