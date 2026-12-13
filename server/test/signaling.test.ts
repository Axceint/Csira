import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocket } from "ws";
import { parseFromServer, parseToServer, relayOnly, type FromServer } from "../../shared/protocol.ts";
import { serve, turnCredentials } from "../signaling.ts";
import { Species } from "../species.ts";

const SDP = [
  "v=0",
  "a=candidate:1 1 udp 1 192.168.1.5 5000 typ host",
  "a=candidate:2 1 udp 1 203.0.113.9 5001 typ srflx raddr 192.168.1.5 rport 5000",
  "a=candidate:3 1 udp 1 198.51.100.2 49160 typ relay raddr 203.0.113.9 rport 5001",
].join("\r\n");

test("only relay candidates survive, without the address behind them", () => {
  const out = relayOnly(SDP);
  assert.ok(out.includes("198.51.100.2 49160 typ relay raddr 0.0.0.0 rport 0"));
  assert.ok(!out.includes("192.168.1.5"));
  assert.ok(!out.includes("203.0.113.9"));
});

test("malformed messages are refused", () => {
  const good = { type: "signal", to: "0123456789abcdef", signal: { kind: "offer", sdp: "v=0" } };
  assert.ok(parseToServer(JSON.stringify(good)));
  for (const bad of [
    "nonsense",
    "null",
    "[]",
    JSON.stringify({ ...good, to: "../etc" }),
    JSON.stringify({ ...good, signal: { kind: "eval", sdp: "v=0" } }),
    JSON.stringify({ ...good, signal: { kind: "offer", sdp: 4 } }),
    JSON.stringify({ ...good, signal: { kind: "offer", sdp: "x".repeat(20_000) } }),
  ]) {
    assert.equal(parseToServer(bad), null, bad.slice(0, 60));
  }
  assert.equal(parseFromServer(JSON.stringify({ type: "welcome", id: "0123456789abcdef", epoch: -1, iceServers: [] })), null);
});

test("TURN credentials match coturn's shared-secret scheme", () => {
  const { username, credential } = turnCredentials(["turn:x"], "s3cret", "abc", 0);
  assert.equal(username, "3600:abc");
  assert.equal(credential, createHmac("sha1", "s3cret").update("3600:abc").digest("base64"));
});

test("signals pass only between introduced peers, scrubbed", async () => {
  const server = serve({ port: 0, turnUrls: ["turn:x"], turnSecret: "s", species: new Species(":memory:") });
  await once(server.http, "listening");
  const { port } = server.http.address() as { port: number };

  const join = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const inbox: FromServer[] = [];
    socket.on("message", (d) => inbox.push(parseFromServer(d.toString())!));
    const next = async (type: FromServer["type"]) => {
      for (;;) {
        const i = inbox.findIndex((m) => m.type === type);
        if (i >= 0) return inbox.splice(i, 1)[0] as any;
        await once(socket, "message");
      }
    };
    await once(socket, "open");
    return { socket, next, inbox, id: (await next("welcome")).id as string };
  };

  const a = await join();
  const b = await join();
  assert.deepEqual((await b.next("peers")).ids, [a.id]);
  b.socket.send(JSON.stringify({ type: "signal", to: a.id, signal: { kind: "offer", sdp: SDP } }));
  const relayed = await a.next("signal");
  assert.equal(relayed.from, b.id);
  assert.ok(!relayed.signal.sdp.includes("192.168.1.5"));

  b.socket.close();
  assert.equal((await a.next("gone")).id, b.id);
  a.socket.send("not json");
  const [code] = await once(a.socket, "close");
  assert.equal(code, 1008);
  server.close();
});

test("one address cannot take every place", async () => {
  const server = serve({ port: 0, turnUrls: ["turn:x"], turnSecret: "s", species: new Species(":memory:"), trustProxy: true });
  await once(server.http, "listening");
  const { port } = server.http.address() as { port: number };
  const open = async (address: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-forwarded-for": `9.9.9.9, ${address}` } });
    const outcome = new Promise<string>((resolve) => {
      socket.once("message", () => resolve("admitted"));
      socket.once("close", () => resolve("refused"));
    });
    return outcome;
  };
  for (let i = 0; i < 16; i++) assert.equal(await open("1.1.1.1"), "admitted");
  assert.equal(await open("1.1.1.1"), "refused");
  assert.equal(await open("2.2.2.2"), "admitted");
  server.close();
});
