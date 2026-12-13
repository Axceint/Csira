//! The migrant packet: the only creature data that ever leaves a patch.

use crate::genome::{Genome, BYTES};
use crate::world::ANCESTORS;

const MAGIC: u32 = u32::from_le_bytes(*b"CSM1");
const HEADER: usize = 40;
pub const PACKET_BYTES: usize = HEADER + ANCESTORS * 8 + BYTES;
/// Most energy one migrant may carry.
pub const ENERGY_CAP: f32 = 100.0;
const AGE_CAP: u32 = 100_000;
const GENERATION_CAP: u32 = 10_000_000;
const HOSTS_CAP: u32 = 65_535;

pub struct Migrant {
    pub epoch: u32,
    pub id: u64,
    pub energy: f32,
    pub age: u32,
    pub generation: u32,
    /// Patches this lineage has entered.
    pub hosts: u32,
    /// Edge it left by: 0 left, 1 right, 2 top, 3 bottom.
    pub side: u32,
    /// Position along that edge in [0, 1].
    pub along: f32,
    pub ancestors: [u64; ANCESTORS],
    pub genome: Genome,
}

impl Migrant {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(PACKET_BYTES);
        out.extend(MAGIC.to_le_bytes());
        out.extend(self.epoch.to_le_bytes());
        out.extend(self.id.to_le_bytes());
        out.extend(self.energy.to_le_bytes());
        for v in [self.age, self.generation, self.hosts, self.side] {
            out.extend(v.to_le_bytes());
        }
        out.extend(self.along.to_le_bytes());
        for a in self.ancestors {
            out.extend(a.to_le_bytes());
        }
        out.extend(self.genome.to_bytes());
        out
    }

    /// Treats the input as hostile: wrong size, non-finite or out of range is refused.
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != PACKET_BYTES {
            return None;
        }
        let u32_at = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
        let u64_at = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
        let mut ancestors = [0; ANCESTORS];
        for (i, a) in ancestors.iter_mut().enumerate() {
            *a = u64_at(HEADER + i * 8);
        }
        let m = Migrant {
            epoch: u32_at(4),
            id: u64_at(8),
            energy: f32::from_bits(u32_at(16)),
            age: u32_at(20),
            generation: u32_at(24),
            hosts: u32_at(28),
            side: u32_at(32),
            along: f32::from_bits(u32_at(36)),
            ancestors,
            genome: Genome::from_bytes(&bytes[HEADER + ANCESTORS * 8..])?,
        };
        let ok = u32_at(0) == MAGIC
            && m.energy > 0.0
            && m.energy <= ENERGY_CAP
            && m.age <= AGE_CAP
            && m.generation <= GENERATION_CAP
            && m.hosts <= HOSTS_CAP
            && m.side < 4
            && (0.0..=1.0).contains(&m.along);
        ok.then_some(m)
    }
}
