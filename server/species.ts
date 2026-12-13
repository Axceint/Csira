import { DatabaseSync } from "node:sqlite";
import type { Beat, FossilRecord, SpeciesState, TreeNode } from "../shared/protocol.ts";

export const EXTINCTION_MS = 60_000;
/** A founder that has not reported life by now is replaced. */
const FOUNDER_MS = 30_000;
/** A host silent this long no longer counts towards the live totals. */
const STALE_MS = 20_000;
const SAMPLE_MS = 30_000;
/** Births past this are not recorded. */
const MAX_FOSSILS = 500_000;
const TREE_TIPS = 64;

/** The server's whole memory: epochs, statistics and hashes. No genome ever reaches it. */
export class Species {
  readonly db: DatabaseSync;
  readonly extinctionMs: number;
  readonly now: () => number;
  epoch = 0;
  private born: number | null = null;
  private ended: number | null = null;
  private lastLife = 0;
  private lastSample = 0;
  private founder: { host: string; since: number } | null = null;
  private hosts = new Map<string, { at: number; beat: Beat }>();
  private births = new Map<string, { parent: string; at: number }>();

  constructor(path: string, now: () => number = Date.now, extinctionMs = EXTINCTION_MS) {
    this.now = now;
    this.extinctionMs = extinctionMs;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS epochs (id INTEGER PRIMARY KEY, born INTEGER, ended INTEGER);
      CREATE TABLE IF NOT EXISTS births (epoch INTEGER, hash TEXT, parent TEXT, at INTEGER, PRIMARY KEY (epoch, hash));
      CREATE TABLE IF NOT EXISTS samples (epoch INTEGER, at INTEGER, population INTEGER, hosts INTEGER,
        generation INTEGER, size REAL, speed REAL, sense REAL);
      INSERT INTO epochs (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM epochs);
    `);
    this.load();
  }

  /** Reads the newest epoch. Time the server was down never counts towards extinction. */
  load() {
    const row = this.db.prepare("SELECT id, born, ended FROM epochs ORDER BY id DESC LIMIT 1").get() as {
      id: number;
      born: number | null;
      ended: number | null;
    };
    ({ id: this.epoch, born: this.born, ended: this.ended } = row);
    this.lastLife = this.now();
    this.founder = null;
    this.hosts.clear();
    this.births.clear();
    const births = this.db.prepare("SELECT hash, parent, at FROM births WHERE epoch = ? ORDER BY rowid").all(this.epoch);
    for (const b of births as { hash: string; parent: string; at: number }[]) this.births.set(b.hash, b);
  }

  get state(): SpeciesState {
    if (this.ended !== null) return "extinct";
    return this.born === null ? "unborn" : "alive";
  }

  /** True when this host has just been chosen to seed the epoch. */
  claimGenesis(host: string): boolean {
    if (this.state !== "unborn") return false;
    if (this.founder && this.now() - this.founder.since < FOUNDER_MS) return false;
    this.founder = { host, since: this.now() };
    return true;
  }

  leave(host: string) {
    this.hosts.delete(host);
    if (this.founder?.host === host) this.founder = null;
  }

  beat(host: string, beat: Beat) {
    if (beat.epoch !== this.epoch || this.state === "extinct") return;
    const now = this.now();
    if (this.born === null) {
      if (this.founder?.host !== host || beat.population === 0) return;
      this.born = now;
      this.db.prepare("UPDATE epochs SET born = ? WHERE id = ?").run(now, this.epoch);
    }
    this.hosts.set(host, { at: now, beat });
    if (beat.population > 0) this.lastLife = now;
    const insert = this.db.prepare("INSERT OR IGNORE INTO births VALUES (?, ?, ?, ?)");
    for (const [hash, parent] of beat.fossils) {
      if (this.births.size >= MAX_FOSSILS || this.births.has(hash)) continue;
      this.births.set(hash, { parent, at: now });
      insert.run(this.epoch, hash, parent, now);
    }
  }

  totals() {
    let population = 0;
    let hosts = 0;
    let generation = 0;
    const sum = { size: 0, speed: 0, sense: 0 };
    for (const { at, beat } of this.hosts.values()) {
      if (this.now() - at > STALE_MS || beat.population === 0) continue;
      hosts++;
      population += beat.population;
      generation = Math.max(generation, beat.generation);
      sum.size += beat.size * beat.population;
      sum.speed += beat.speed * beat.population;
      sum.sense += beat.sense * beat.population;
    }
    const mean = (v: number) => (population ? v / population : 0);
    return { population, hosts, generation, size: mean(sum.size), speed: mean(sum.speed), sense: mean(sum.sense) };
  }

  age(): number {
    return this.born === null ? 0 : Math.floor(((this.ended ?? this.now()) - this.born) / 1000);
  }

  /** Call about once a second. Returns true on the tick the species dies out. */
  tick(): boolean {
    if (this.state !== "alive") return false;
    const now = this.now();
    if (now - this.lastLife >= this.extinctionMs) {
      this.ended = now;
      this.db.prepare("UPDATE epochs SET ended = ? WHERE id = ?").run(now, this.epoch);
      this.hosts.clear();
      return true;
    }
    if (now - this.lastSample >= SAMPLE_MS) {
      const t = this.totals();
      if (t.population > 0) {
        this.lastSample = now;
        this.db
          .prepare("INSERT INTO samples VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
          .run(this.epoch, now, t.population, t.hosts, t.generation, t.size, t.speed, t.sense);
      }
    }
    return false;
  }

  /** The newest lineages traced back, keeping only tips, forks and roots. */
  tree(): TreeNode[] {
    const tips = [...this.births.keys()].slice(-TREE_TIPS);
    const children = new Map<string, number>();
    const seen = new Set<string>();
    for (let hash of tips) {
      while (!seen.has(hash)) {
        seen.add(hash);
        const parent = this.births.get(hash)!.parent;
        if (!this.births.has(parent)) break;
        children.set(parent, (children.get(parent) ?? 0) + 1);
        hash = parent;
      }
    }
    const tipSet = new Set(tips);
    const kept = [...seen].filter(
      (h) => tipSet.has(h) || (children.get(h) ?? 0) > 1 || !this.births.has(this.births.get(h)!.parent),
    );
    const keptSet = new Set(kept);
    return kept.map((id) => {
      const { at, parent } = this.births.get(id)!;
      let up: string | null = null;
      let steps = 0;
      const walked = new Set([id]);
      // A forged report could make a cycle, so never revisit.
      for (let h = parent; this.births.has(h) && !walked.has(h); h = this.births.get(h)!.parent) {
        walked.add(h);
        steps++;
        if (keptSet.has(h)) {
          up = h;
          break;
        }
      }
      return { id, parent: up, steps, at: Math.floor((at - (this.born ?? at)) / 1000) };
    });
  }

  record(): FossilRecord {
    const samples = this.db
      .prepare(
        "SELECT at, population, hosts, size, speed, sense, generation FROM samples WHERE epoch = ? ORDER BY at",
      )
      .all(this.epoch) as unknown as (FossilRecord["samples"][number] & { generation: number })[];
    const totals = this.totals();
    const stride = Math.max(1, Math.ceil(samples.length / 300));
    return {
      epoch: this.epoch,
      state: this.state,
      age: this.age(),
      population: totals.population,
      hosts: totals.hosts,
      peakPopulation: samples.reduce((m, s) => Math.max(m, s.population), totals.population),
      deepestGeneration: samples.reduce((m, s) => Math.max(m, s.generation), totals.generation),
      samples: samples
        .filter((_, i) => i % stride === 0)
        .map(({ generation: _, ...s }) => ({ ...s, at: Math.floor((s.at - (this.born ?? s.at)) / 1000) })),
      tree: this.tree(),
    };
  }
}
