# Csira

A species of small artificial creatures that lives only inside open browser tabs. The creatures move,
eat, breed with mutation, die, and migrate between tabs. When no tab anywhere holds a living
creature, the species is extinct.

## Run it locally

You need:

- [Node.js](https://nodejs.org) 22.18 or newer
- [Rust](https://rustup.rs). On Windows, accept rustup's offer to install the Visual Studio build
  tools, or choose the `x86_64-pc-windows-gnu` host. The WASM target is installed automatically.
- [Docker](https://www.docker.com), running. It provides the relay that tabs migrate through.

```
git clone https://github.com/Axceint/Csira.git
cd Csira
npm run setup
npm run turn
npm run dev
```

Open http://localhost:5173. The first tab is seeded with creatures; open a second one and watch it
fill as migrants arrive. Close every tab for a minute and the species dies. `npm run reset`, in
another terminal, starts a new one.

`npm run setup` writes `deploy/.env` with a random relay secret and this machine's network address.
If that address changes, or setup picked the wrong adapter, edit the file and run `npm run turn`
again. Without Docker a single tab still runs, but nothing can migrate. The relay reaches your own
network only.

Click a creature to watch it: its living relatives are ringed. The light in the dish follows your
clock, warm by day when food is richer, cool by night. If yours is the only tab with living
creatures, the page says so and asks before closing.

## Test

```
npm test
npm --prefix server run churn
```

The first runs the Rust, WASM and server tests. The second puts 100 simulated hosts through joining
and leaving.

## Experiments

The same simulation runs without a browser:

```
cargo run --release -p csira-headless -- --seeds 10 --generations 10000 --out runs/full
node scripts/plot.mjs runs/full
```

Open `runs/full/plots.html`. A full run takes about half an hour on a 12-thread laptop. A generation
is the median lineage depth of the living population. `summary.csv` compares pellets eaten per
creature per 1000 ticks for evolved genomes, random genomes, evolved bodies with random brains, and
evolved genomes that cannot see.

`web/public/ancestor.bin` is the frozen founder every epoch starts from, written by adding
`--ancestor web/public/ancestor.bin` to a run.

## Layout

| Path | What it is |
| --- | --- |
| `crates/core` | simulation, genomes, migrant packet; no dependencies |
| `crates/headless` | command-line experiments |
| `crates/wasm` | the core as WASM for the browser |
| `web` | Vite and TypeScript front end |
| `server` | signaling, epochs, fossil record |
| `shared` | messages used by both |
| `deploy` | relay for local use, and [unbuilt production files](deploy/README.md) |

See [the plan](PLAN.md) and [what a modified client can do](docs/LIMITS.md).
