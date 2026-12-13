import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseToServer, type Beat } from "../../shared/protocol.ts";
import { serve } from "../signaling.ts";
import { Species } from "../species.ts";

const id = (n: number) => n.toString(16).padStart(16, "0");
const beat = (epoch: number, population: number, fossils: [string, string][] = []): Beat => ({
  epoch,
  population,
  generation: 3,
  size: 1,
  speed: 2,
  sense: 60,
  fossils,
});

function born(clock: { t: number }, path = ":memory:") {
  const species = new Species(path, () => clock.t);
  assert.ok(species.claimGenesis("a"));
  species.beat("a", beat(1, 10));
  assert.equal(species.state, "alive");
  return species;
}

test("extinction comes exactly 60 s after the last report of life", () => {
  const clock = { t: 0 };
  const species = born(clock);
  clock.t = 30_000;
  species.beat("a", beat(1, 4));
  species.beat("b", beat(1, 0));
  clock.t = 89_999;
  species.beat("b", beat(1, 0));
  assert.equal(species.tick(), false);
  clock.t = 90_000;
  assert.equal(species.tick(), true);
  assert.equal(species.state, "extinct");
  assert.equal(species.age(), 90);
  species.beat("a", beat(1, 100));
  assert.equal(species.state, "extinct", "a late report revived it");
  assert.equal(species.claimGenesis("c"), false);
});

test("an unborn species cannot die, and genesis happens once", () => {
  const clock = { t: 0 };
  const species = new Species(":memory:", () => clock.t);
  assert.ok(species.claimGenesis("a"));
  assert.ok(!species.claimGenesis("b"), "two founders");
  species.beat("b", beat(1, 9));
  clock.t = 1_000_000;
  assert.equal(species.tick(), false);
  assert.equal(species.state, "unborn", "born from a tab that was not the founder");
  assert.ok(species.claimGenesis("b"), "a silent founder is replaced");
  assert.ok(!species.claimGenesis("b"), "told twice while the grant is fresh");
  species.leave("b");
  assert.ok(species.claimGenesis("c"), "a founder that left is replaced");
  species.beat("c", beat(1, 500));
  assert.ok(!species.claimGenesis("d"));
});

test("reports from another epoch are ignored", () => {
  const clock = { t: 0 };
  const species = born(clock);
  clock.t = 50_000;
  species.beat("a", beat(2, 100, [[id(1), id(2)]]));
  assert.equal(species.tree().length, 0);
  clock.t = 60_000;
  assert.equal(species.tick(), true);
});

test("server downtime does not count, and the record survives a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "csira-"));
  const path = join(dir, "t.db");
  const clock = { t: 0 };
  const first = born(clock, path);
  first.beat("a", beat(1, 10, [[id(2), id(1)]]));
  first.db.close();
  clock.t = 3_600_000;
  const second = new Species(path, () => clock.t);
  assert.equal(second.tick(), false);
  assert.equal(second.tree().length, 1);
  clock.t += 60_000;
  assert.equal(second.tick(), true);
  second.db.close();
  const third = new Species(path);
  assert.equal(third.state, "extinct");
  third.db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

test("the tree keeps tips and forks, and survives forged cycles", () => {
  const species = born({ t: 0 });
  species.beat(
    "a",
    beat(1, 10, [
      [id(1), id(100)],
      [id(2), id(1)],
      [id(3), id(2)],
      [id(4), id(2)],
    ]),
  );
  const tree = species.tree();
  assert.equal(tree.find((n) => n.id === id(4))?.parent, id(2));
  assert.equal(tree.find((n) => n.id === id(2))?.parent, id(1));
  species.beat("a", beat(1, 10, [[id(8), id(9)], [id(9), id(8)]]));
  assert.ok(species.tree().length > 0);
});

test("oversized or out-of-range reports are refused", () => {
  const good = { type: "beat", ...beat(1, 10, [[id(1), id(2)]]) };
  assert.ok(parseToServer(JSON.stringify(good)));
  for (const patch of [
    { population: 501 },
    { population: -1 },
    { population: 1.5 },
    { size: 9 },
    { sense: null },
    { fossils: [["x", id(1)]] },
    { fossils: [[id(1), id(1)]] },
    { fossils: Array.from({ length: 101 }, (_, i) => [id(i), id(i + 1)]) },
  ]) {
    assert.equal(parseToServer(JSON.stringify({ ...good, ...patch })), null, JSON.stringify(patch).slice(0, 50));
  }
});

test("production has no reset route and never loads the dev entry", async () => {
  const server = serve({ port: 0, turnUrls: ["turn:x"], turnSecret: "s", species: new Species(":memory:") });
  await once(server.http, "listening");
  const { port } = server.http.address() as { port: number };
  const response = await fetch(`http://127.0.0.1:${port}/api/dev/reset`, { method: "POST", headers: { "x-csira-dev": "1" } });
  assert.equal(response.status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/record`)).status, 200);
  server.close();
  for (const file of ["main.ts", "signaling.ts", "species.ts"]) {
    assert.ok(!readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes("dev.ts"), file);
  }
});
