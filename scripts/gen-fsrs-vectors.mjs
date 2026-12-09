// Generates FSRS-6 reference vectors from ts-fsrs (the open-spaced-repetition TypeScript implementation),
// used by tests/db/fsrs.test.sql to check the PL/pgSQL port. Deterministic: fixed seed.
import { FSRS6Algorithm, FSRS6_DEFAULT_WEIGHTS, FSRS6_MODEL_BOUNDS } from 'ts-fsrs/models/fsrs-6';

// A second, non-default weight set (shaped like a fitted one, with a different decay) checks that the port
// uses every weight correctly, since personal parameters (R36) replace the defaults.
const CUSTOM = [0.35, 2.1, 3.4, 12.5, 6.9, 0.62, 2.4, 0.012, 1.55, 0.21, 0.92, 1.71, 0.083, 0.31, 1.9, 0.48,
  2.2, 0.61, 0.14, 0.09, 0.32];

let seed = 20261209;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (n) => Math.floor(rand() * n);

function vectors(weights) {
  const algo = new FSRS6Algorithm([...weights], false, FSRS6_MODEL_BOUNDS);
  const sequences = [];
  for (let i = 0; i < 300; i++) {
    const steps = [];
    let state = null;
    const len = 1 + pick(12);
    for (let k = 0; k < len; k++) {
      const grade = 1 + pick(4);
      const t = k === 0 ? 0 : [0, 1, 1, 2, 3, 5, 8, 13, 21, 40, 90, 200][pick(12)];
      const r = state ? algo.forgetting_curve(t, state.stability) : null;
      state = algo.next_state(state, t, grade);
      steps.push({ grade, t, r, s: state.stability, d: state.difficulty,
                   i90: algo.next_interval(state.stability, 0.9), i85: algo.next_interval(state.stability, 0.85) });
    }
    sequences.push(steps);
}
return { weights: [...weights], sequences };
}
console.log(JSON.stringify({ ...vectors(FSRS6_DEFAULT_WEIGHTS), custom: vectors(CUSTOM) }));
