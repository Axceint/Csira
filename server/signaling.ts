import { createHmac, randomBytes, randomInt } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import {
  MAX_MESSAGE_BYTES,
  MAX_PEERS,
  parseToServer,
  relayOnly,
  type FromServer,
  type IceServer,
} from "../shared/protocol.ts";

/** Peers a newcomer is introduced to. */
const INTRODUCTIONS = 3;
const MAX_CONNECTIONS = 500;
const MESSAGES_PER_MINUTE = 60;
const CREDENTIAL_SECONDS = 3600;

export interface Options {
  port: number;
  turnUrls: string[];
  turnSecret: string;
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

export function serve({ port, turnUrls, turnSecret }: Options) {
  const epoch = randomInt(1, 0x7fffffff);
  const peers = new Map<string, Peer>();
  const server = new WebSocketServer({ port, maxPayload: MAX_MESSAGE_BYTES });
  const send = (peer: Peer, message: FromServer) => peer.socket.send(JSON.stringify(message));
  const refill = setInterval(() => peers.forEach((p) => (p.budget = MESSAGES_PER_MINUTE)), 60_000);
  server.on("close", () => clearInterval(refill));

  server.on("connection", (socket) => {
    if (peers.size >= MAX_CONNECTIONS) return socket.close(1013, "full");
    const id = randomBytes(8).toString("hex");
    const peer: Peer = { socket, links: new Set(), budget: MESSAGES_PER_MINUTE };

    const open = [...peers].filter(([, p]) => p.links.size < MAX_PEERS);
    const chosen: string[] = [];
    while (chosen.length < INTRODUCTIONS && open.length > 0) {
      const [[otherId, other]] = open.splice(randomInt(open.length), 1);
      chosen.push(otherId);
      other.links.add(id);
      peer.links.add(otherId);
    }
    peers.set(id, peer);
    send(peer, { type: "welcome", id, epoch, iceServers: [turnCredentials(turnUrls, turnSecret, id)] });
    send(peer, { type: "peers", ids: chosen });

    socket.on("message", (data, isBinary) => {
      if (isBinary || peer.budget-- <= 0) return socket.close(1008, "too much");
      const message = parseToServer(data.toString());
      if (!message) return socket.close(1008, "bad message");
      const target = peer.links.has(message.to) ? peers.get(message.to) : undefined;
      if (!target) return;
      const { kind, sdp } = message.signal;
      send(target, { type: "signal", from: id, signal: { kind, sdp: relayOnly(sdp) } });
    });
    socket.on("error", () => socket.close());
    socket.on("close", () => {
      peers.delete(id);
      for (const otherId of peer.links) {
        const other = peers.get(otherId);
        if (!other) continue;
        other.links.delete(id);
        send(other, { type: "gone", id });
      }
    });
  });
  return server;
}
