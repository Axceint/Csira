# Csira

Artificial creatures that live only in open browser tabs. See [PLAN.md](PLAN.md).

## Phase 1: headless simulation

```
cargo test --release
cargo run --release -p csira-headless -- --seeds 10 --generations 10000 --out runs/full
node scripts/plot.mjs runs/full
```

Open `runs/full/plots.html`. A generation is the median lineage depth of the living population.

`summary.csv` compares pellets eaten per creature per 1000 ticks for evolved genomes, random genomes,
evolved bodies with random brains, and evolved genomes that cannot see food or neighbours.

## Phase 2: one habitat in the browser

```
cd web
npm install
npm run dev     # builds the WASM, then serves on http://localhost:5173
npm test        # builds the WASM, then checks it against the shipped ancestor
```

`web/public/ancestor.bin` is the frozen founder every habitat starts from. It was evolved with
`cargo run --release -p csira-headless -- --seeds 1 --ancestor web/public/ancestor.bin`.

## Phase 3: migration between tabs

```
cd server && npm install
```

Create `deploy/.env` (never committed):

```
TURN_SECRET=<long random string>
TURN_EXTERNAL_IP=<this machine's LAN address>
TURN_URLS=turn:<that address>:3478?transport=udp,turn:<that address>:3478?transport=tcp
```

Then, from the repository root, each in its own terminal:

```
docker compose -f deploy/compose.yaml up -d
npm --prefix server start
npm --prefix web run dev
```

Open http://localhost:5173 in two tabs. Tests: `npm --prefix server test`, `npm --prefix web test`.

Tabs connect only through the TURN relay, so neither learns the other's address. This setup reaches
one network; crossing networks needs a relay with a public address.

## Phase 4: extinction and the fossil record

The server keeps epochs, statistics and genome hashes in `server/csira.db`. The first tab of an epoch
seeds it; every other tab starts empty and is colonised by migrants. When no tab has reported a living
creature for 60 seconds the epoch ends for good and the site shows only the record.

During development, run `npm --prefix server run dev` in place of `start`, and begin a new epoch with
`npm --prefix server run reset`. The reset exists only in `server/dev.ts`, which production never loads.

`npm --prefix server run churn` puts 100 hosts through joining and leaving.
See [what a modified client can do](docs/LIMITS.md).

## Phase 5: polish and deployment

The habitat can be used by keyboard (focus the water, arrows, Enter), described in words, and holds
still under the reduced-motion setting. Deployment files are in [deploy](deploy/README.md).
