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
