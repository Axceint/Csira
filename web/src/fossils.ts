import type { FossilRecord, TreeNode } from "../../shared/protocol";

const SVG = "http://www.w3.org/2000/svg";

function svg(width: number, height: number, label: string): SVGSVGElement {
  const el = document.createElementNS(SVG, "svg");
  el.setAttribute("viewBox", `0 0 ${width} ${height}`);
  el.setAttribute("class", "chart");
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", label);
  return el;
}

function path(parent: SVGSVGElement, d: string, stroke: string) {
  const el = document.createElementNS(SVG, "path");
  el.setAttribute("d", d);
  el.setAttribute("stroke", stroke);
  el.setAttribute("fill", "none");
  parent.append(el);
}

/** Generations run left to right from the common ancestor; each tip has its own row. */
function drawTree(nodes: TreeNode[]): Node {
  if (nodes.length === 0) return text("p", "No lineage has been recorded yet.");
  const width = 640;
  const height = 240;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string | null, TreeNode[]>();
  for (const n of nodes) children.set(n.parent, [...(children.get(n.parent) ?? []), n]);

  const row = new Map<string, number>();
  let rows = 0;
  // Iterative, because lineages can be thousands of forks deep.
  const stack = [...(children.get(null) ?? [])];
  const order: TreeNode[] = [];
  const depth = new Map<string, number>();
  while (stack.length) {
    const node = stack.pop()!;
    order.push(node);
    // Founders sit one birth below the ancestor, which is never itself recorded.
    depth.set(node.id, node.parent ? depth.get(node.parent)! + node.steps : 1);
    stack.push(...(children.get(node.id) ?? []));
  }
  for (const node of order.reverse()) {
    const below = (children.get(node.id) ?? []).map((c) => row.get(c.id)!);
    row.set(node.id, below.length ? below.reduce((a, b) => a + b, 0) / below.length : rows++);
  }

  const deepest = Math.max(1, ...depth.values());
  const x = (n: TreeNode) => 4 + (depth.get(n.id)! / deepest) * (width - 8);
  const y = (n: TreeNode) => 4 + ((row.get(n.id) ?? 0) / Math.max(1, rows - 1)) * (height - 8);
  const figure = svg(width, height, `Tree of life: ${nodes.length} branch points and lineage tips`);
  for (const node of nodes) {
    const up = node.parent ? byId.get(node.parent) : undefined;
    const [fromX, fromY] = up ? [x(up), y(up)] : [4, height / 2];
    path(figure, `M${fromX} ${fromY}V${y(node)}H${x(node)}`, "#5f9c85");
    path(figure, `M${x(node)} ${y(node)}h1.5`, "#cfeee0");
  }
  return figure;
}

const text = (tag: string, content: string) => Object.assign(document.createElement(tag), { textContent: content });

async function load(): Promise<FossilRecord | null> {
  try {
    const response = await fetch("/api/record");
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export async function showTree(panel: HTMLElement) {
  const record = await load();
  panel.replaceChildren(record ? drawTree(record.tree) : text("p", "The fossil record is out of reach."));
}

function duration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return [days && `${days} d`, (days || hours) && `${hours} h`, `${minutes} min`, !days && !hours && `${seconds % 60} s`]
    .filter(Boolean)
    .join(" ");
}

function history(record: FossilRecord): Node {
  const width = 640;
  const height = 120;
  const figure = svg(width, height, `Population over time, highest ${record.peakPopulation}`);
  const last = Math.max(1, record.samples.at(-1)?.at ?? 1);
  const peak = Math.max(1, record.peakPopulation);
  const points = record.samples.map((s) => `${(s.at / last) * width} ${height - (s.population / peak) * (height - 4)}`);
  if (points.length > 1) path(figure, `M${points.join("L")}`, "#9fd8c0");
  return figure;
}

export async function showRecord() {
  const main = Object.assign(document.createElement("main"), { className: "record" });
  document.body.replaceChildren(main);
  main.append(text("h1", "The species is extinct."), text("p", "No tab anywhere held a living creature. What follows is all that remains."));
  const record = await load();
  if (!record) {
    main.append(text("p", "The fossil record is out of reach."));
    return;
  }
  const list = document.createElement("dl");
  for (const [name, value] of [
    ["it lived", duration(record.age)],
    ["most alive at once", String(record.peakPopulation)],
    ["deepest generation", String(record.deepestGeneration)],
  ]) {
    list.append(text("dt", name), text("dd", value));
  }
  main.append(list, text("h2", "population"), history(record), text("h2", "tree of life"), drawTree(record.tree));
}
