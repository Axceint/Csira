import { TICKS_PER_SECOND, type Details, type FromWorker, type ToWorker } from "./messages";

interface Exports {
  memory: WebAssembly.Memory;
  genome_buffer(): number;
  genesis(seed: number): number;
  step(timeOfDay: number): void;
  feed(x: number, y: number): number;
  build_shelter(x: number, y: number): number;
  snapshot(): number;
  out_len(): number;
  inspect(id: number): number;
}

const TICK_MS = 1000 / TICKS_PER_SECOND;
/** A longer gap than this is hibernation: time is skipped, not replayed. */
const MAX_CATCH_UP = 4;
const FEED_EVERY_MS = 2000;
const SHELTER_EVERY_MS = 10_000;

const post = (message: FromWorker, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

let wasm: Exports;
let ticks = 0;
let watched: number | null = null;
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
  const words = new Uint32Array(wasm.memory.buffer, ptr, 9 + 17 * 2);
  const floats = new Float32Array(wasm.memory.buffer, ptr, 9);
  const ancestors = Array.from({ length: 16 }, (_, i) => hex(words, 11 + i * 2));
  return {
    id,
    age: words[0] / TICKS_PER_SECOND,
    generation: words[1],
    energy: floats[2],
    maxEnergy: floats[3],
    size: floats[4],
    speed: floats[5],
    sense: floats[6],
    metabolism: floats[7],
    color: floats[8],
    hash: hex(words, 9),
    ancestors: ancestors.filter((h) => h !== "0000000000000000"),
  };
}

function send() {
  const ptr = wasm.snapshot();
  const words = wasm.memory.buffer.slice(ptr, ptr + wasm.out_len() * 4);
  post({ type: "snapshot", words, ticks }, [words]);
  if (watched !== null) post({ type: "details", details: inspect(watched) });
}

async function start() {
  const [module, ancestor] = await Promise.all([fetch("/csira.wasm"), fetch("/ancestor.bin")]);
  if (!module.ok || !ancestor.ok) throw new Error("habitat files are missing");
  wasm = (await WebAssembly.instantiate(await module.arrayBuffer())).instance.exports as unknown as Exports;
  const bytes = new Uint8Array(await ancestor.arrayBuffer());
  const ptr = wasm.genome_buffer();
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  if (!wasm.genesis(crypto.getRandomValues(new Uint32Array(1))[0])) throw new Error("the ancestor genome is invalid");

  let due = performance.now();
  const loop = () => {
    let now = performance.now();
    if (now - due > MAX_CATCH_UP * TICK_MS) due = now;
    let stepped = false;
    while (due <= now) {
      wasm.step(timeOfDay());
      ticks++;
      due += TICK_MS;
      stepped = true;
    }
    if (stepped) send();
    setTimeout(loop, Math.max(0, due - performance.now()));
  };
  loop();
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (!wasm) return;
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

start().catch((error: Error) => post({ type: "status", text: error.message }));
