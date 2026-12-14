// Loads the built WASM with the shipped ancestor and checks the habitat fills and survives.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const { instance } = await WebAssembly.instantiate(read("../public/csira.wasm"));
const wasm = instance.exports;
const ancestor = read("../public/ancestor.bin");
// Allocating can grow the memory, so take the pointer before viewing it.
const buffer = wasm.genome_buffer();
new Uint8Array(wasm.memory.buffer, buffer, ancestor.length).set(ancestor);
assert(wasm.genesis(1), "ancestor rejected");

const snapshot = () => {
  const ptr = wasm.snapshot();
  return new Uint32Array(wasm.memory.buffer, ptr, wasm.out_len());
};
// Midnight, the leanest hour.
for (const time of [0.75, 0.25]) {
  let low = Infinity;
  let high = 0;
  const start = performance.now();
  for (let tick = 0; tick < 6000; tick++) {
    wasm.step(time);
    const population = snapshot()[0];
    low = Math.min(low, population);
    high = Math.max(high, population);
  }
  const ms = (performance.now() - start) / 6000;
  console.log(`time ${time}: population ${low}-${high}, now ${snapshot()[0]}, ${ms.toFixed(2)} ms per tick`);
  assert(low > 0 && high <= 500);
}
const id = snapshot()[4];
assert(wasm.inspect(id), "cannot inspect a living creature");
assert(!wasm.inspect(0));
for (let tick = 0; tick < 600; tick++) wasm.step(0.25);
const living = snapshot();
const ids = new Set(Array.from({ length: living[0] }, (_, i) => living[4 + i * 7]));
let related = 0;
for (const one of ids) {
  const at = wasm.inspect(one);
  const all = new Uint32Array(wasm.memory.buffer, at, wasm.out_len());
  assert.equal(all.length, 45 + all[44]);
  assert(all.subarray(45).every((k) => ids.has(k) && k !== one));
  related += all[44];
}
assert(related > 0, "nobody has a relative");
assert(wasm.build_shelter(10, 10) && !wasm.feed(NaN, 0));

// One habitat's emigrant enters another of the same epoch.
wasm.set_link(3, 1);
let ptr = 0;
for (let tick = 0; tick < 6000 && !ptr; tick++) {
  wasm.step(0.25);
  ptr = wasm.emigrant();
}
assert(ptr, "nobody left");
const packet = new Uint8Array(wasm.memory.buffer, ptr + 16, 1072).slice();
const send = () => {
  const at = wasm.packet_buffer();
  new Uint8Array(wasm.memory.buffer, at, packet.length).set(packet);
  return wasm.immigrate();
};
assert(wasm.genesis(2));
wasm.set_link(3, 0);
for (let tick = 0; tick < 2000 && snapshot()[0] >= 500; tick++) wasm.step(0.75);
assert(send(), "valid migrant refused");
assert(!send(), "replayed migrant accepted");

// An unseeded patch holds nobody until a migrant comes; births are reported once.
wasm.empty(4);
wasm.set_link(3, 0);
wasm.step(0.25);
assert.equal(snapshot()[0], 0);
assert(send(), "an empty patch refused a migrant");
assert.equal(snapshot()[0], 1);
assert(wasm.genesis(5));
for (let tick = 0; tick < 600; tick++) wasm.step(0.25);
const census = () => new Uint32Array(wasm.memory.buffer, wasm.census(100), 6)[5];
let reported = 0;
for (let n = census(); n > 0; n = census()) reported += n;
assert(reported > 0, "no births reported");
assert.equal(census(), 0);
