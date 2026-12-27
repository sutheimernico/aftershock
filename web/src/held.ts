/**
 * How often the ranges of the what-if held in real standstills, on days nothing was fitted on: results/ranges_proof.json,
 * `engine_draws`. In per cent; the promise of such a range would be 80.
 */
export const HELD = {
  standstills: 128,
  /** Trains inside their own range: November, July. */
  trains: [7, 11],
  /** Standstills in which the number of trains, and the average minutes, lay inside: the better of the two proofs. */
  number: 1,
  minutes: 4,
};
