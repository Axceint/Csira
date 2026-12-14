import { MAX_FOSSILS_PER_BEAT } from "../../shared/protocol";
import { TICKS_PER_SECOND, type Crossing, type Details, type FromWorker, type ToWorker } from "./messages";

interface Exports {
  memory: WebAssembly.Memory;
  genome_buffer(): number;
  genesis(seed: number): number;
  empty(seed: number): void;
  census(maxFossils: number): number;
  step(timeOfDay: number): void;
  feed(x: number, y: number): number;
  build_shelter(x: number, y: number): number;
  snapshot(): number;
  out_len(): number;
  inspect(id: number): number;
  set_link(epoch: number, linked: number): void;
  emigrant(): number;
  packet_buffer(): number;
  immigrate(): number;
}

const TICK_MS = 1000 / TICKS_PER_SECOND;
/** A longer gap than this is hibernation: time is skipped, not replayed. */
const MAX_CATCH_UP = 4;
const FEED_EVERY_MS = 2000;
const SHELTER_EVERY_MS = 10_000;
const CENSUS_EVERY_MS = 5000;

const post = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

let wasm: Exports;
let ticks = 0;
let watched: number | null = null;
let link = { epoch: 0, linked: false };
let begun = false;
let founder = false;
let reported = -Infinity;
let wasAlive = false;
const lastUsed = { feed: -Infinity, shelter: -Infinity };

/** 0.25 is local noon, the warmest point of the simulated day. */
function timeOfDay(): number {
  const now = new Date();
  const hours = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
  return ((hours - 6 + 24) % 24) / 24;
}

function hex(words: Uint32Array, at: number): string {
  return words[at].toString(16).padStart(8, "0") + words[at + 1].toString(16).padStart(8, "0");
}

function inspect(id: number): Details | null {
  const ptr = wasm.inspect(id);
  if (!ptr) return null;
  const words = new Uint32Array(wasm.memory.buffer, ptr, 10 + 17 * 2);
  const floats = new Float32Array(wasm.memory.buffer, ptr, 9);
  const [relatives] = new Uint32Array(wasm.memory.buffer, ptr + 44 * 4, 1);
  const kin = Array.from(new Uint32Array(wasm.memory.buffer, ptr + 45 * 4, relatives));
  const ancestors = Array.from({ length: 16 }, (_, i) => hex(words, 12 + i * 2));
  return {
    id,
    kin,
    age: words[0] / TICKS_PER_SECOND,
    generation: words[1],
    energy: floats[2],
    maxEnergy: floats[3],
    size: floats[4],
    speed: floats[5],
    sense: floats[6],
    metabolism: floats[7],
    color: floats[8],
    hosts: words[9],
    hash: hex(words, 10),
    ancestors: ancestors.filter((h) => h !== "0000000000000000"),
  };
}

const PACKET_WORDS = 1072 / 4;

function crossingAt(ptr: number): Crossing {
  const words = new Uint32Array(wasm.memory.buffer, ptr, 4);
  const floats = new Float32Array(wasm.memory.buffer, ptr, 2);
  return { x: floats[0], y: floats[1], generation: words[2], hosts: words[3] };
}

function departures() {
  const ptr = wasm.emigrant();
  if (!ptr) return;
  const crossing = crossingAt(ptr);
  const packet = wasm.memory.buffer.slice(ptr + 16, ptr + 16 + PACKET_WORDS * 4);
  post({ type: "emigrant", crossing, packet }, [packet]);
}

function arrive(packet: ArrayBuffer) {
  if (packet.byteLength !== PACKET_WORDS * 4) return;
  const buffer = wasm.packet_buffer();
  new Uint8Array(wasm.memory.buffer, buffer, packet.byteLength).set(new Uint8Array(packet));
  const ptr = wasm.immigrate();
  if (ptr) post({ type: "arrived", crossing: crossingAt(ptr) });
}

function census(now: number) {
  const population = new Uint32Array(wasm.memory.buffer, wasm.snapshot(), 1)[0];
  // The first sign of life is reported at once.
  if (now - reported < CENSUS_EVERY_MS && (wasAlive || population === 0)) return;
  reported = now;
  wasAlive = population > 0;
  const ptr = wasm.census(MAX_FOSSILS_PER_BEAT);
  const head = new Uint32Array(wasm.memory.buffer, ptr, 6);
  const [size, speed, sense] = new Float32Array(wasm.memory.buffer, ptr + 8, 3);
  const words = new Uint32Array(wasm.memory.buffer, ptr + 24, head[5] * 4);
  const fossils = Array.from({ length: head[5] }, (_, i): [string, string] => [hex(words, i * 4), hex(words, i * 4 + 2)]);
  post({ type: "census", report: { population: head[0], generation: head[1], size, speed, sense, fossils } });
}

function send() {
  const ptr = wasm.snapshot();
  const words = wasm.memory.buffer.slice(ptr, ptr + wasm.out_len() * 4);
  post({ type: "snapshot", words, ticks }, [words]);
  if (watched !== null) post({ type: "details", details: inspect(watched) });
}

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

/** Builds the patch once the server has said whether this tab founds the species. */
function begin() {
  if (!wasm || !begun) return;
  if (founder) {
    if (!wasm.genesis(randomSeed())) throw new Error("the ancestor genome is invalid");
  } else {
    wasm.empty(randomSeed());
  }
  wasm.set_link(link.epoch, Number(link.linked));

  let due = performance.now();
  const loop = () => {
    let now = performance.now();
    if (now - due > MAX_CATCH_UP * TICK_MS) due = now;
    let stepped = false;
    while (due <= now) {
      wasm.step(timeOfDay());
      departures();
      ticks++;
      due += TICK_MS;
      stepped = true;
    }
    if (stepped) {
      census(now);
      send();
    }
    setTimeout(loop, Math.max(0, due - performance.now()));
  };
  loop();
}

async function load() {
  const [module, ancestor] = await Promise.all([fetch("/csira.wasm"), fetch("/ancestor.bin")]);
  if (!module.ok || !ancestor.ok) throw new Error("habitat files are missing");
  const instance = (await WebAssembly.instantiate(await module.arrayBuffer())).instance;
  const exports = instance.exports as unknown as Exports;
  const bytes = new Uint8Array(await ancestor.arrayBuffer());
  const ptr = exports.genome_buffer();
  new Uint8Array(exports.memory.buffer, ptr, bytes.length).set(bytes);
  wasm = exports;
  begin();
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "link") {
    link = message;
    wasm?.set_link(link.epoch, Number(link.linked));
    return;
  }
  if (message.type === "begin") {
    if (!begun) {
      begun = true;
      founder = message.found;
      begin();
    } else if (message.found && !founder) {
      // Genesis was handed on to a tab that started empty.
      founder = true;
      if (wasm) {
        wasm.genesis(randomSeed());
        wasm.set_link(link.epoch, Number(link.linked));
      }
    }
    return;
  }
  if (!wasm || !begun) return;
  if (message.type === "immigrant") return arrive(message.packet);
  if (message.type === "select") {
    watched = message.id;
    if (watched !== null) post({ type: "details", details: inspect(watched) });
    return;
  }
  const { tool, x, y } = message;
  const wait = (tool === "feed" ? FEED_EVERY_MS : SHELTER_EVERY_MS) - (performance.now() - lastUsed[tool]);
  if (wait > 0) {
    post({ type: "status", text: `wait ${Math.ceil(wait / 1000)} s` });
    return;
  }
  const done = tool === "feed" ? wasm.feed(x, y) : wasm.build_shelter(x, y);
  if (done) lastUsed[tool] = performance.now();
  const refused = tool === "feed" ? "the water is already full of food" : "no room for another shelter";
  post({ type: "status", text: done ? "" : refused });
};

load().catch((error: Error) => post({ type: "status", text: error.message }));
