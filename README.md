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
