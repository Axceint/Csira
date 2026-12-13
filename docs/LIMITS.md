# What a modified client can do

The server never holds a creature, so it cannot check what a tab says about its own.

- Report living creatures that do not exist, and keep the species "alive" forever.
- Report false population and trait statistics, or invented lineage hashes, into the fossil record.
- Keep or copy genomes, and send the same creature to several peers. Receivers drop a repeated
  migrant id, not a copy under a new one.
- Skip every client-side limit: feeding, shelters, energy and population in its own patch.
- Claim the founding of an epoch and seed it with genomes of its choosing.

What still holds for honest tabs: a peer packet is checked for size, epoch, ranges and finiteness;
energy per migrant and migrants per peer per minute are capped; a genome is only ever numbers read by
the interpreter; peers connect through the relay and do not learn each other's addresses. The relay
and the server see every address.

A tab that is suspended longer than the extinction timeout sends no reports. If it held the last
living creatures, the species is declared extinct and the tab discards them when it wakes.
