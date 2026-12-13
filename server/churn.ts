// 100 hosts join and leave at random against a real server with a short extinction clock.
// Life spreads between hosts the way migrants would carry it. Fails on any broken invariant.
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { parseFromServer, type FromServer } from "../shared/protocol.ts";
import { serve } from "./signaling.ts";
import { Species } from "./species.ts";

const HOSTS = 100;
const EXTINCTION_MS = 1500;
const BEAT_MS = 200;

const species = new Species(":memory:", Date.now, EXTINCTION_MS);
const server = serve({ port: 0, turnUrls: ["turn:x"], turnSecret: "s", species, tickMs: 100 });
await once(server.http, "listening");
const { port } = server.http.address() as { port: number };

interface Host {
  socket: WebSocket;
  alive: boolean;
  extinct: boolean;
  founded: boolean;
  beats?: NodeJS.Timeout;
}

let founders = 0;
const living = new Set<Host>();

async function join(): Promise<Host> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const host: Host = { socket, alive: false, extinct: false, founded: false };
  let welcomed: () => void;
  const ready = new Promise<void>((resolve) => (welcomed = resolve));
  socket.on("message", (data) => {
    const message = parseFromServer(data.toString()) as FromServer;
    assert.ok(message, "unreadable message from the server");
    if (message.type === "found") {
      host.founded = host.alive = true;
      founders++;
    } else if (message.type === "extinct" || (message.type === "welcome" && message.state === "extinct")) {
      host.extinct = true;
      host.alive = false;
    }
    if (message.type === "peers") welcomed();
  });
  await ready;
  living.add(host);
  host.beats = setInterval(() => {
    socket.send(
      JSON.stringify({
        type: "beat",
        epoch: 1,
        population: host.alive ? 20 : 0,
        generation: 1,
        size: 1,
        speed: 1,
        sense: 50,
        fossils: [],
      }),
    );
  }, BEAT_MS);
  return host;
}

function leave(host: Host) {
  clearInterval(host.beats);
  host.socket.close();
  living.delete(host);
}

const migrate = () => {
  const donors = [...living].filter((h) => h.alive);
  if (donors.length === 0) return;
  for (const host of living) if (!host.alive && !host.extinct && Math.random() < 0.3) host.alive = true;
};

// The founder stays long enough to be born and to seed others.
const first = await join();
await sleep(BEAT_MS * 2);
assert.equal(species.state, "alive");

let joined = 1;
while (joined < HOSTS) {
  const newcomer = await join();
  joined++;
  migrate();
  // Never remove the last living host while the churn is running.
  for (const host of [...living]) {
    const others = [...living].some((h) => h !== host && h.alive);
    if (living.size > 1 && host !== newcomer && others && Math.random() < 0.2) leave(host);
  }
  await sleep(40);
  assert.equal(species.state, "alive", `died with a living host, after ${joined} hosts`);
}
assert.ok([...living].some((h) => h.alive));
assert.equal(founders, 1, "genesis happened more than once");
console.log(`${joined} hosts joined, ${joined - living.size} left, species alive with ${living.size} hosts`);

const emptied = Date.now();
[...living].forEach(leave);
while ((species.state as string) !== "extinct") await sleep(50);
const waited = Date.now() - emptied;
assert.ok(waited >= EXTINCTION_MS - BEAT_MS - 100 && waited < EXTINCTION_MS + 1000, `extinct after ${waited} ms`);

const late = await join();
assert.ok(late.extinct && !late.founded, "a newcomer revived the species");
leave(late);
console.log(`extinct ${waited} ms after the last host left (limit ${EXTINCTION_MS} ms); newcomers see fossils only`);
server.close();
