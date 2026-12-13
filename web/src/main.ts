import { CREATURE, DOT, FLOATS, RING, createRenderer } from "./gl";
import { showRecord, showTree } from "./fossils";
import { connect } from "./net";
import { TICKS_PER_SECOND, WORLD_SIDE, type Crossing, type Details, type FromWorker, type Tool, type ToWorker } from "./messages";

const STRIDE = 7;
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = element<HTMLCanvasElement>("dish");
const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
const send = (message: ToWorker) => worker.postMessage(message);
const renderer = createRenderer(canvas);
let species: number | null = null;
const net = connect({
  link({ epoch, peers }) {
    element("peers").textContent = String(peers);
    send({ type: "link", epoch, linked: peers > 0 });
  },
  packet: (packet) => worker.postMessage({ type: "immigrant", packet } satisfies ToWorker, [packet]),
  welcome(epoch, state) {
    if (state === "extinct") return extinct();
    // Creatures from a dead epoch are discarded with the page.
    if (species !== null && species !== epoch) return location.reload();
    species = epoch;
    element("status").textContent = "";
    // A founding order follows at once when it applies.
    setTimeout(() => send({ type: "begin", found: false }), 500);
  },
  found: () => send({ type: "begin", found: true }),
  species(population, hosts, age) {
    element("global").textContent = String(population);
    element("hosts").textContent = String(hosts);
    element("species-age").textContent = clock(age);
  },
  extinct,
});

/** The species is gone: nothing runs any more, only the record is shown. */
function extinct() {
  worker.terminate();
  net.close();
  void showRecord();
}
const travel = { left: 0, arrived: 0 };

/** Marks a migrant at the edge where it left or entered. */
function mark(crossing: Crossing, direction: "left" | "arrived") {
  element(direction).textContent = String(++travel[direction]);
  if (document.hidden) return;
  const { side, left, top } = renderer.view;
  const label = Object.assign(document.createElement("span"), {
    className: `migrant ${direction}`,
    textContent: `${direction === "left" ? "leaving" : "arrived"} · gen ${crossing.generation} · hosts ${crossing.hosts}`,
  });
  const x = left + (crossing.x / WORLD_SIDE) * side;
  const y = top + (crossing.y / WORLD_SIDE) * side;
  label.style.left = `${Math.min(Math.max(x, 4), innerWidth - 190)}px`;
  label.style.top = `${Math.min(Math.max(y, 4), innerHeight - 20)}px`;
  document.body.append(label);
  setTimeout(() => label.remove(), 4000);
}

interface Snapshot {
  words: Uint32Array;
  floats: Float32Array;
  at: number;
  /** Creature id to word offset. */
  index: Map<number, number>;
}

let previous: Snapshot | null = null;
let current: Snapshot | null = null;
let tool: Tool = "watch";
let selected: number | null = null;
/** Room for 500 creatures, 600 food, 3 shelters and the selection ring. */
const sprites = new Float32Array(1200 * FLOATS);

function read(buffer: ArrayBuffer): Snapshot {
  const words = new Uint32Array(buffer);
  const index = new Map<number, number>();
  for (let i = 0; i < words[0]; i++) index.set(words[4 + i * STRIDE], 4 + i * STRIDE);
  return { words, floats: new Float32Array(buffer), at: performance.now(), index };
}

/** Interpolates on the torus, taking the short way across an edge. */
function blend(from: number, to: number, t: number, period: number): number {
  let d = to - from;
  if (d > period / 2) d -= period;
  if (d < -period / 2) d += period;
  return (from + d * t + period) % period;
}

function position(snapshot: Snapshot, offset: number, t: number): [number, number] {
  const { floats } = snapshot;
  const before = previous?.index.get(snapshot.words[offset]);
  let x = floats[offset + 1];
  let y = floats[offset + 2];
  if (previous && before !== undefined) {
    x = blend(previous.floats[before + 1], x, t, WORLD_SIDE);
    y = blend(previous.floats[before + 2], y, t, WORLD_SIDE);
  }
  return [x, y];
}

function hue(value: number): [number, number, number] {
  const channel = (shift: number) => 0.62 + 0.3 * Math.cos(2 * Math.PI * (value + shift));
  return [channel(0), channel(1 / 3), channel(2 / 3)];
}

let count = 0;
function sprite(x: number, y: number, d: number, heading: number, rgb: readonly number[], alpha: number, kind: number) {
  sprites.set([x, y, d, heading, rgb[0], rgb[1], rgb[2], alpha, kind], count++ * FLOATS);
}

function draw(snapshot: Snapshot, t: number) {
  const { words, floats } = snapshot;
  const [creatures, food, shelters] = words;
  const foodAt = 4 + creatures * STRIDE;
  const shelterAt = foodAt + food * 2;
  count = 0;
  for (let i = 0; i < shelters; i++) {
    const o = shelterAt + i * 3;
    sprite(floats[o], floats[o + 1], 120, 0, [0.45, 0.6, 0.75], 0.25 + 0.5 * floats[o + 2], RING);
  }
  for (let i = 0; i < food; i++) {
    const o = foodAt + i * 2;
    sprite(floats[o], floats[o + 1], 7, 0, [0.55, 0.72, 0.45], 0.55, DOT);
  }
  for (let i = 0; i < creatures; i++) {
    const o = 4 + i * STRIDE;
    const [x, y] = position(snapshot, o, t);
    const size = floats[o + 4];
    sprite(x, y, 10 + 14 * size, floats[o + 3], hue(floats[o + 5]), 0.35 + 0.65 * floats[o + 6], CREATURE);
    if (words[o] === selected) sprite(x, y, 30 + 14 * size, 0, [0.9, 1, 0.95], 0.9, RING);
  }
  renderer.draw(sprites, count);
}

let frames = 0;
let since = performance.now();
function frame(now: number) {
  if (current) draw(current, Math.min(1, (now - current.at) / (1000 / TICKS_PER_SECOND)));
  frames++;
  if (now - since >= 1000) {
    element("fps").textContent = String(Math.round((frames * 1000) / (now - since)));
    frames = 0;
    since = now;
  }
  requestAnimationFrame(frame);
}
// requestAnimationFrame stops by itself in hidden tabs, so rendering pauses with them.
requestAnimationFrame(frame);
document.addEventListener("visibilitychange", () => {
  previous = null;
  frames = 0;
  since = performance.now();
});

const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const hours = Math.floor(s / 3600);
  const rest = `${String(Math.floor(s / 60) % 60).padStart(hours ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
  return hours ? `${hours}:${rest}` : rest;
};

function show(details: Details | null) {
  if (selected === null || (details && details.id !== selected)) return;
  if (!details) {
    element("details").replaceChildren(...row("state", "died"));
    return;
  }
  element("details").replaceChildren(
    ...row("age", `${details.age.toFixed(0)} s`),
    ...row("energy", `${details.energy.toFixed(0)} / ${details.maxEnergy.toFixed(0)}`),
    ...row("generation", String(details.generation)),
    ...row("hosts travelled", String(details.hosts)),
    ...row("size", details.size.toFixed(2)),
    ...row("speed", details.speed.toFixed(2)),
    ...row("sense range", details.sense.toFixed(0)),
    ...row("metabolism", details.metabolism.toFixed(2)),
    ...row("genome", details.hash.slice(0, 8)),
  );
  element("ancestors").replaceChildren(
    ...details.ancestors.map((hash) => Object.assign(document.createElement("li"), { textContent: hash.slice(0, 8) })),
  );
}

function row(name: string, value: string): HTMLElement[] {
  return [
    Object.assign(document.createElement("dt"), { textContent: name }),
    Object.assign(document.createElement("dd"), { textContent: value }),
  ];
}

function select(id: number | null) {
  selected = id;
  element("inspector").hidden = id === null;
  element("ancestors").replaceChildren();
  send({ type: "select", id });
}

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  if (message.type === "snapshot") {
    previous = current;
    current = read(message.words);
    element("population").textContent = String(current.words[0]);
    element("generation").textContent = String(current.words[3]);
    element("age").textContent = clock(message.ticks / TICKS_PER_SECOND);
  } else if (message.type === "details") {
    show(message.details);
  } else if (message.type === "emigrant") {
    mark(message.crossing, "left");
    net.send(message.packet);
  } else if (message.type === "census") {
    net.beat(message.report);
  } else if (message.type === "arrived") {
    mark(message.crossing, "arrived");
  } else {
    element("status").textContent = message.text;
  }
};

canvas.addEventListener("pointerdown", (event) => {
  const { side, left, top } = renderer.view;
  const x = ((event.clientX - left) / side) * WORLD_SIDE;
  const y = ((event.clientY - top) / side) * WORLD_SIDE;
  if (x < 0 || y < 0 || x >= WORLD_SIDE || y >= WORLD_SIDE || !current) return;
  if (tool !== "watch") {
    send({ type: "place", tool, x, y });
    return;
  }
  let best: number | null = null;
  // Within 20 CSS pixels of the pointer.
  let distance = ((20 / side) * WORLD_SIDE) ** 2;
  for (const [id, offset] of current.index) {
    const d = (current.floats[offset + 1] - x) ** 2 + (current.floats[offset + 2] - y) ** 2;
    if (d < distance) {
      best = id;
      distance = d;
    }
  }
  select(best);
});

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
  button.addEventListener("click", () => {
    tool = button.dataset.tool as Tool;
    element("status").textContent = tool === "watch" ? "" : "click the water to place it";
    for (const other of document.querySelectorAll("[data-tool]")) {
      other.setAttribute("aria-pressed", String(other === button));
    }
  });
}
element("close").addEventListener("click", () => select(null));
addEventListener("keydown", (event) => event.key === "Escape" && select(null));

element("leave").addEventListener("click", () => {
  if (!confirm("Leave? Every creature in this tab dies.")) return;
  worker.terminate();
  net.close();
  const gone = Object.assign(document.createElement("p"), { className: "gone", textContent: "This habitat is gone." });
  document.body.replaceChildren(gone);
});

element("tree-toggle").addEventListener("click", (event) => {
  const panel = element("tree");
  panel.hidden = !panel.hidden;
  (event.currentTarget as HTMLElement).setAttribute("aria-pressed", String(!panel.hidden));
  if (!panel.hidden) void showTree(panel);
});
setInterval(() => {
  const panel = document.getElementById("tree");
  if (panel && !panel.hidden && !document.hidden) void showTree(panel);
}, 10_000);
