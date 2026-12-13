// Usage: node scripts/plot.mjs runs/full  ->  runs/full/plots.html
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const dir = process.argv[2] ?? "runs";
const read = (name) => {
  const [head, ...rows] = readFileSync(`${dir}/${name}`, "utf8").trim().split("\n");
  const keys = head.split(",");
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [keys[i], v])));
};

const seeds = readdirSync(dir)
  .filter((f) => /^seed-\d+\.csv$/.test(f))
  .sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5)))
  .map((f) => ({ name: f.slice(0, -4), rows: read(f) }));
const colors = seeds.map((_, i) => `hsl(${(i * 360) / seeds.length} 65% 55%)`);

function chart(key) {
  const W = 800, H = 220, L = 50, B = 20;
  const maxX = Math.max(...seeds.flatMap((s) => s.rows.map((r) => +r.generation)), 1);
  const maxY = Math.max(...seeds.flatMap((s) => s.rows.map((r) => +r[key])), 1e-9);
  const lines = seeds.map((s, i) => {
    const step = Math.max(1, Math.floor(s.rows.length / 600));
    const pts = s.rows
      .filter((_, j) => j % step === 0)
      .map((r) => `${L + (r.generation / maxX) * (W - L)},${(H - B) * (1 - r[key] / maxY)}`);
    return `<polyline fill="none" stroke="${colors[i]}" points="${pts.join(" ")}"><title>${s.name}</title></polyline>`;
  });
  return `<h2>${key}</h2><svg viewBox="0 -12 ${W} ${H + 12}">
<line x1="${L}" y1="${H - B}" x2="${W}" y2="${H - B}" stroke="#555"/>
<text x="0" y="0">${+maxY.toPrecision(3)}</text><text x="0" y="${H - B}">0</text>
<text x="${W}" y="${H}" text-anchor="end">generation ${maxX}</text>${lines.join("")}</svg>`;
}

function trajectories(file) {
  const groups = {};
  for (const r of read(file)) ((groups[r.group] ??= {})[r.id] ??= []).push(r);
  return Object.entries(groups)
    .map(([group, paths]) => {
      const lines = Object.values(paths).map((path, i) => {
        // Break the path where it wraps around the torus.
        let d = "", px, py;
        for (const { x, y } of path) {
          d += `${px === undefined || Math.abs(x - px) > 500 || Math.abs(y - py) > 500 ? "M" : "L"}${x} ${y}`;
          px = x;
          py = y;
        }
        return `<path fill="none" stroke="hsl(${i * 30} 65% 55%)" stroke-width="2" d="${d}"/>`;
      });
      return `<figure><svg viewBox="0 0 1000 1000" style="border:1px solid #555">${lines.join("")}</svg><figcaption>${group}</figcaption></figure>`;
    })
    .join("");
}

const summary = read("summary.csv");
const table = `<table><tr>${Object.keys(summary[0]).map((k) => `<th>${k}</th>`).join("")}</tr>${summary
  .map((r) => `<tr>${Object.values(r).map((v) => `<td>${v}</td>`).join("")}</tr>`)
  .join("")}</table>`;
const firstTraj = summary.find((r) => r.survived === "true")?.seed;

writeFileSync(
  `${dir}/plots.html`,
  `<!doctype html><meta charset="utf-8"><title>Phase 1 runs</title>
<style>body{background:#0b0f0e;color:#cdd8d3;font:13px system-ui;max-width:900px;margin:auto;padding:16px}
svg{width:100%;fill:#cdd8d3}table{border-collapse:collapse;font-size:11px}td,th{padding:2px 6px;border:1px solid #333}
.t{display:grid;grid-template-columns:1fr 1fr;gap:12px}figure{margin:0}</style>
<h1>Phase 1: ${seeds.length} seeds</h1>${table}
${["population", "diversity", "size", "speed", "sense", "metabolism", "color"].map(chart).join("")}
${firstTraj ? `<h2>Paths of 12 creatures, seed ${firstTraj}</h2><div class="t">${trajectories(`traj-${firstTraj}.csv`)}</div>` : ""}`,
);
console.log(`wrote ${dir}/plots.html`);
