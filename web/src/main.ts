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
    if (species !== null && species !== epoch) {
      alone = false;
      return location.reload();
    }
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
    warn(hosts <= 1 && Number(element("population").textContent) > 0);
  },
  extinct,
});

/** True while no other tab holds a living creature. */
let alone = false;
const usualNotice = element("notice").textContent;
function warn(last: boolean) {
  if (last === alone) return;
  alone = last;
  element("notice").textContent = last
    ? "Yours is the only tab with living creatures: closing it may end the species."
    : usualNotice;
}
addEventListener("beforeunload", (event) => alone && event.preventDefault());

/** The species is gone: nothing runs any more, only the record is shown. */
function extinct() {
  alone = false;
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
/** Living relatives of the watched creature. */
let kin = new Set<number>();
/** Room for 500 creatures, 600 food, shelters, fading dead and a ring round each creature. */
const sprites = new Float32Array(2000 * FLOATS);
const FADE_MS = 900;
const MAX_GHOSTS = 200;
const still = matchMedia("(prefers-reduced-motion: reduce)");
/** Creature id to when it first appeared, while it is still growing in. */
const born = new Map<number, number>();
let ghosts: { x: number; y: number; heading: number; size: number; color: number; at: number }[] = [];
/** Keyboard crosshair, shown only while the water has focus from the keyboard. */
let cursor: { x: number; y: number } | null = null;
const seen = { born: 0, died: 0, left: 0, arrived: 0 };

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

/** Notes who appeared and who vanished between two snapshots. */
function census(before: Snapshot, after: Snapshot) {
  for (const id of after.index.keys()) {
    if (before.index.has(id)) continue;
    seen.born++;
    if (!document.hidden) born.set(id, after.at);
  }
  for (const [id, o] of before.index) {
    if (after.index.has(id)) continue;
    seen.died++;
    born.delete(id);
    if (document.hidden || still.matches || ghosts.length >= MAX_GHOSTS) continue;
    const f = before.floats;
    ghosts.push({ x: f[o + 1], y: f[o + 2], heading: f[o + 3], size: f[o + 4], color: f[o + 5], at: after.at });
  }
}

function draw(snapshot: Snapshot, t: number, now: number) {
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
    const appeared = born.get(words[o]);
    const grown = appeared === undefined || still.matches ? 1 : Math.min(1, (now - appeared) / FADE_MS);
    if (grown === 1) born.delete(words[o]);
    const d = (10 + 14 * size) * (0.4 + 0.6 * grown);
    sprite(x, y, d, floats[o + 3], hue(floats[o + 5]), (0.35 + 0.65 * floats[o + 6]) * grown, CREATURE);
    if (words[o] === selected) sprite(x, y, 30 + 14 * size, 0, [0.9, 1, 0.95], 0.9, RING);
    else if (kin.has(words[o])) sprite(x, y, 22 + 14 * size, 0, [0.95, 0.8, 0.5], 0.6, RING);
  }
  ghosts = ghosts.filter((g) => now - g.at < FADE_MS);
  for (const g of ghosts) {
    const left = 1 - (now - g.at) / FADE_MS;
    sprite(g.x, g.y, (10 + 14 * g.size) * left, g.heading, hue(g.color), 0.5 * left, CREATURE);
  }
  if (cursor) sprite(cursor.x, cursor.y, 44, 0, [1, 1, 1], 1, RING);
  renderer.draw(sprites, count, still.matches ? 0 : now / 1000);
}

let drawn = 0;
/** Set by input, so a still view answers at once. */
let redraw = true;
let frames = 0;
let since = performance.now();
function frame(now: number) {
  // With reduced motion the water is a slow series of stills.
  if (current && (!still.matches || now - drawn >= 2000 || redraw)) {
    drawn = now;
    redraw = false;
    draw(current, still.matches ? 1 : Math.min(1, (now - current.at) / (1000 / TICKS_PER_SECOND)), now);
  }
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
  born.clear();
  ghosts = [];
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
  kin = new Set(details?.kin);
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
    ...row("relatives here", String(details.kin.length)),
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
  redraw = true;
  selected = id;
  kin.clear();
  element("inspector").hidden = id === null;
  element("ancestors").replaceChildren();
  send({ type: "select", id });
}

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  if (message.type === "snapshot") {
    previous = current;
    current = read(message.words);
    if (previous) census(previous, current);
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

/** Uses the chosen tool at a point in the water. */
function act(x: number, y: number, reach: number) {
  if (!current) return;
  redraw = true;
  if (tool !== "watch") {
    send({ type: "place", tool, x, y });
    return;
  }
  let best: number | null = null;
  let distance = reach ** 2;
  for (const [id, offset] of current.index) {
    const d = (current.floats[offset + 1] - x) ** 2 + (current.floats[offset + 2] - y) ** 2;
    if (d < distance) {
      best = id;
      distance = d;
    }
  }
  select(best);
  element("status").textContent = best === null ? "nothing there" : "watching a creature";
}

canvas.addEventListener("pointerdown", (event) => {
  const { side, left, top } = renderer.view;
  const x = ((event.clientX - left) / side) * WORLD_SIDE;
  const y = ((event.clientY - top) / side) * WORLD_SIDE;
  cursor = null;
  redraw = true;
  if (x < 0 || y < 0 || x >= WORLD_SIDE || y >= WORLD_SIDE) return;
  // A finger is blunter than a mouse.
  const pixels = event.pointerType === "touch" ? 30 : 20;
  act(x, y, (pixels / side) * WORLD_SIDE);
});

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
canvas.addEventListener("keydown", (event) => {
  const move = ARROWS[event.key];
  if (!move && event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  cursor ??= { x: WORLD_SIDE / 2, y: WORLD_SIDE / 2 };
  redraw = true;
  if (move) {
    const step = event.shiftKey ? 100 : 25;
    cursor.x = (cursor.x + move[0] * step + WORLD_SIDE) % WORLD_SIDE;
    cursor.y = (cursor.y + move[1] * step + WORLD_SIDE) % WORLD_SIDE;
  } else {
    act(cursor.x, cursor.y, 60);
  }
});
canvas.addEventListener("blur", () => {
  cursor = null;
  redraw = true;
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
  alone = false;
  worker.terminate();
  net.close();
  const gone = Object.assign(document.createElement("p"), { className: "gone", textContent: "This habitat is gone." });
  document.body.replaceChildren(gone);
});

/** Above zero by day, when food is richer and moving cheaper; below zero by night. */
function warmth(): number {
  const now = new Date();
  return Math.sin(((now.getHours() + now.getMinutes() / 60 - 6) / 24) * 2 * Math.PI);
}
function light() {
  const w = warmth();
  element("lens").style.setProperty("--glow", `hsl(${w > 0 ? 45 : 215} 55% 60% / ${0.04 + 0.09 * Math.abs(w)})`);
}
light();
setInterval(light, 60_000);

const COLOURS = ["rose", "violet", "blue", "teal", "green", "amber"];

/** The habitat in words, for anyone who cannot or would rather not watch it. */
function describe(): string[] {
  if (!current) return ["The habitat is not ready yet."];
  const { words, floats } = current;
  const [creatures, food, shelters] = words;
  const colours = new Array<number>(COLOURS.length).fill(0);
  const quarters = [0, 0, 0, 0];
  let size = 0;
  for (const o of current.index.values()) {
    colours[Math.round(floats[o + 5] * COLOURS.length) % COLOURS.length]++;
    quarters[(floats[o + 2] < WORLD_SIDE / 2 ? 0 : 2) + (floats[o + 1] < WORLD_SIDE / 2 ? 0 : 1)]++;
    size += floats[o + 4];
  }
  const lines: string[] = [];
  if (creatures === 0) {
    lines.push("No creature lives here. Migrants may arrive from other tabs.");
  } else {
    const mean = size / creatures;
    const body = mean < 0.8 ? "small" : mean < 1.3 ? "middle-sized" : "large";
    const colour = COLOURS[colours.indexOf(Math.max(...colours))];
    const where = ["upper left", "upper right", "lower left", "lower right"][quarters.indexOf(Math.max(...quarters))];
    lines.push(`${creatures} creatures live here, mostly ${body} and ${colour}.`);
    lines.push(`They are thickest in the ${where}.`);
  }
  lines.push(
    warmth() > 0 ? "It is day here: food is richer and moving is cheaper." : "It is night here: food is scarcer and moving costs more.",
  );
  lines.push(`${food} crumbs of food drift in the water, with ${shelters} shelter${shelters === 1 ? "" : "s"}.`);
  lines.push(
    `Since the last description: ${seen.born} appeared, ${seen.died} vanished, ` +
      `${travel.arrived - seen.arrived} arrived from elsewhere and ${travel.left - seen.left} left.`,
  );
  Object.assign(seen, { born: 0, died: 0, arrived: travel.arrived, left: travel.left });
  return lines;
}

function fill(panel: HTMLElement) {
  if (panel.id === "tree") return void showTree(panel);
  if (panel.id === "describe") panel.replaceChildren(...describe().map((line) => Object.assign(document.createElement("p"), { textContent: line })));
}

const toggles = document.querySelectorAll<HTMLButtonElement>("[data-panel]");
for (const button of toggles) {
  button.addEventListener("click", () => {
    const open = element(button.dataset.panel!).hidden;
    for (const other of toggles) {
      const panel = element(other.dataset.panel!);
      panel.hidden = !(open && other === button);
      other.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) fill(panel);
    }
  });
}
setInterval(() => {
  if (document.hidden) return;
  for (const button of toggles) {
    const panel = document.getElementById(button.dataset.panel!);
    if (panel && !panel.hidden) fill(panel);
  }
}, 15_000);

element("more").addEventListener("click", (event) => {
  const open = element("stats").classList.toggle("open");
  (event.currentTarget as HTMLElement).setAttribute("aria-expanded", String(open));
});
