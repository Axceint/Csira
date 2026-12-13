use crate::rng::Rng;

pub const INPUTS: usize = 8;
pub const HIDDEN: usize = 8;
pub const OUTPUTS: usize = 5;
/// input->hidden, hidden->hidden, hidden bias, hidden->output, output bias, input->output.
pub const WEIGHTS: usize = INPUTS * HIDDEN
    + HIDDEN * HIDDEN
    + HIDDEN
    + HIDDEN * OUTPUTS
    + OUTPUTS
    + INPUTS * OUTPUTS;
pub const WEIGHT_LIMIT: f32 = 4.0;

pub const SIZE: usize = 0;
pub const SPEED: usize = 1;
pub const SENSE: usize = 2;
pub const METABOLISM: usize = 3;
pub const COLOR: usize = 4;
pub const TRAITS: usize = 5;
pub const TRAIT_BOUNDS: [(f32, f32); TRAITS] = [
    (0.5, 2.0),
    (0.5, 4.0),
    (10.0, 120.0),
    (0.5, 2.0),
    (0.0, 1.0),
];

pub const BYTES: usize = (WEIGHTS + TRAITS) * 4;

const WEIGHT_MUTATION_RATE: f32 = 0.08;
const WEIGHT_MUTATION_SD: f32 = 0.25;
const TRAIT_MUTATION_RATE: f32 = 0.2;
/// Fraction of the trait's range.
const TRAIT_MUTATION_SD: f32 = 0.04;

#[derive(Clone)]
pub struct Genome {
    pub weights: [f32; WEIGHTS],
    pub traits: [f32; TRAITS],
}

impl Genome {
    pub fn random(rng: &mut Rng) -> Self {
        let mut g = Genome {
            weights: [0.0; WEIGHTS],
            traits: [0.0; TRAITS],
        };
        for w in &mut g.weights {
            *w = rng.normal().clamp(-WEIGHT_LIMIT, WEIGHT_LIMIT);
        }
        for (t, (lo, hi)) in g.traits.iter_mut().zip(TRAIT_BOUNDS) {
            *t = rng.range(lo, hi);
        }
        g
    }

    pub fn mutated(&self, rng: &mut Rng) -> Self {
        let mut g = self.clone();
        for w in &mut g.weights {
            if rng.f32() < WEIGHT_MUTATION_RATE {
                *w = (*w + rng.normal() * WEIGHT_MUTATION_SD).clamp(-WEIGHT_LIMIT, WEIGHT_LIMIT);
            }
        }
        for (t, (lo, hi)) in g.traits.iter_mut().zip(TRAIT_BOUNDS) {
            if rng.f32() < TRAIT_MUTATION_RATE {
                *t = (*t + rng.normal() * TRAIT_MUTATION_SD * (hi - lo)).clamp(lo, hi);
            }
        }
        g
    }

    /// Little-endian `f32`s: weights, then traits.
    pub fn to_bytes(&self) -> [u8; BYTES] {
        let mut out = [0; BYTES];
        for (chunk, v) in out.chunks_exact_mut(4).zip(self.weights.iter().chain(&self.traits)) {
            chunk.copy_from_slice(&v.to_le_bytes());
        }
        out
    }

    /// Rejects anything of the wrong length, non-finite or out of range.
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != BYTES {
            return None;
        }
        let mut g = Genome {
            weights: [0.0; WEIGHTS],
            traits: [0.0; TRAITS],
        };
        let values = g.weights.iter_mut().chain(&mut g.traits);
        for (v, chunk) in values.zip(bytes.chunks_exact(4)) {
            *v = f32::from_le_bytes(chunk.try_into().ok()?);
        }
        let weights_ok = g.weights.iter().all(|w| w.abs() <= WEIGHT_LIMIT);
        let traits_ok = g
            .traits
            .iter()
            .zip(TRAIT_BOUNDS)
            .all(|(t, (lo, hi))| *t >= lo && *t <= hi);
        (weights_ok && traits_ok).then_some(g)
    }

    /// FNV-1a over the encoded genome.
    pub fn hash(&self) -> u64 {
        self.to_bytes().iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| {
            (h ^ b as u64).wrapping_mul(0x0100_0000_01b3)
        })
    }

    /// Zeroes every weight into output `o`, leaving it neutral.
    pub fn neutralize_output(&mut self, o: usize) {
        let out_at = INPUTS * HIDDEN + HIDDEN * HIDDEN + HIDDEN;
        let bias_at = out_at + HIDDEN * OUTPUTS;
        let skip_at = bias_at + OUTPUTS;
        self.weights[out_at + o * HIDDEN..][..HIDDEN].fill(0.0);
        self.weights[bias_at + o] = 0.0;
        self.weights[skip_at + o * INPUTS..][..INPUTS].fill(0.0);
    }

    /// Root mean square weight difference.
    pub fn distance(&self, other: &Genome) -> f32 {
        let sum: f32 = self
            .weights
            .iter()
            .zip(&other.weights)
            .map(|(a, b)| (a - b) * (a - b))
            .sum();
        (sum / WEIGHTS as f32).sqrt()
    }

    /// Runs one step of the recurrent net, updating `hidden`.
    pub fn think(&self, input: &[f32; INPUTS], hidden: &mut [f32; HIDDEN]) -> [f32; OUTPUTS] {
        let (w_in, w) = self.weights.split_at(INPUTS * HIDDEN);
        let (w_rec, w) = w.split_at(HIDDEN * HIDDEN);
        let (bias_h, w) = w.split_at(HIDDEN);
        let (w_out, w) = w.split_at(HIDDEN * OUTPUTS);
        let (bias_o, w_skip) = w.split_at(OUTPUTS);

        let mut next = [0.0; HIDDEN];
        for h in 0..HIDDEN {
            next[h] = squash(
                bias_h[h]
                    + dot(&w_in[h * INPUTS..][..INPUTS], input)
                    + dot(&w_rec[h * HIDDEN..][..HIDDEN], hidden),
            );
        }
        *hidden = next;

        let mut out = [0.0; OUTPUTS];
        for o in 0..OUTPUTS {
            out[o] = squash(
                bias_o[o]
                    + dot(&w_out[o * HIDDEN..][..HIDDEN], hidden)
                    + dot(&w_skip[o * INPUTS..][..INPUTS], input),
            );
        }
        out
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Rational tanh approximation.
fn squash(x: f32) -> f32 {
    let x = x.clamp(-3.0, 3.0);
    x * (27.0 + x * x) / (27.0 + 9.0 * x * x)
}
