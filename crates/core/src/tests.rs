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

#[test]
fn feeding_and_shelter_keep_the_ledger_balanced() {
    let ancestor = Genome::random(&mut Rng::new(5));
    let mut w = World::genesis(Config::default(), &ancestor, 5);
    for i in 0..600 {
        if i % 50 == 0 {
            w.feed(100.0, 100.0);
            w.build_shelter(500.0, 500.0);
        }
        w.step();
        assert!((w.stored_energy() - (w.energy_in - w.energy_out)).abs() < 1e-6);
        assert!(w.shelters.len() <= MAX_SHELTERS);
    }
    assert!(!w.feed(f32::NAN, 0.0));
    assert!(!w.build_shelter(0.0, f32::INFINITY));
}

#[test]
fn genome_bytes_are_validated() {
    let g = Genome::random(&mut Rng::new(2));
    let bytes = g.to_bytes();
    assert_eq!(Genome::from_bytes(&bytes).unwrap().hash(), g.hash());
    assert!(Genome::from_bytes(&bytes[1..]).is_none());
    for bad in [f32::NAN, f32::INFINITY, WEIGHT_LIMIT + 0.1] {
        let mut b = bytes;
        b[..4].copy_from_slice(&bad.to_le_bytes());
        assert!(Genome::from_bytes(&b).is_none(), "accepted {bad}");
    }
    let mut b = bytes;
    b[BYTES - 4..].copy_from_slice(&2.0f32.to_le_bytes());
    assert!(Genome::from_bytes(&b).is_none(), "accepted a trait out of range");
}

#[test]
fn children_remember_their_ancestors() {
    let mut w = World::new(Config::default(), 4);
    while !w.creatures.iter().any(|c| c.generation >= 3) {
        w.step();
        assert!(w.tick < 20_000);
    }
    let c = w.creatures.iter().find(|c| c.generation >= 3).unwrap();
    assert!(c.ancestors[..3].iter().all(|&h| h != 0));
    assert_eq!(c.ancestors[c.generation.min(16) as usize..].iter().filter(|&&h| h != 0).count(), 0);
}
