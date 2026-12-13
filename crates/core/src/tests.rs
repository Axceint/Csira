use crate::genome::*;
use crate::rng::Rng;
use crate::world::*;

#[test]
fn energy_is_conserved() {
    let mut w = World::new(Config::default(), 7);
    for _ in 0..5000 {
        w.step();
        let balance = w.energy_in - w.energy_out;
        assert!(
            (w.stored_energy() - balance).abs() < 1e-6,
            "tick {}: stored {} balance {}",
            w.tick,
            w.stored_energy(),
            balance
        );
    }
    assert!(w.creatures.iter().all(|c| c.energy > 0.0 && c.energy <= c.max_energy()));
}

#[test]
fn mutation_stays_in_bounds() {
    let mut rng = Rng::new(1);
    let mut g = Genome::random(&mut rng);
    for _ in 0..20_000 {
        g = g.mutated(&mut rng);
        assert!(g.weights.iter().all(|w| w.abs() <= WEIGHT_LIMIT));
        for (t, (lo, hi)) in g.traits.iter().zip(TRAIT_BOUNDS) {
            assert!(*t >= lo && *t <= hi);
        }
    }
}

#[test]
fn population_respects_cap() {
    let config = Config {
        influx: 200.0,
        population_cap: 120,
        founders: 120,
        ..Config::default()
    };
    let mut w = World::new(config, 3);
    for _ in 0..2000 {
        w.step();
        assert!(w.creatures.len() <= 120);
    }
}

#[test]
fn same_seed_same_history() {
    let run = || {
        let mut w = World::new(Config::default(), 11);
        for _ in 0..1000 {
            w.step();
        }
        (w.creatures.len(), w.energy_out.to_bits())
    };
    assert_eq!(run(), run());
}
