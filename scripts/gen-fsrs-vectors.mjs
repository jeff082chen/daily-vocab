// Generates FSRS-6 reference vectors from ts-fsrs (the open-spaced-repetition TypeScript implementation),
// used by tests/db/fsrs.test.sql to check the PL/pgSQL port. Deterministic: fixed seed.
import { FSRS6Algorithm, FSRS6_DEFAULT_WEIGHTS, FSRS6_MODEL_BOUNDS } from 'ts-fsrs/models/fsrs-6';

const algo = new FSRS6Algorithm([...FSRS6_DEFAULT_WEIGHTS], false, FSRS6_MODEL_BOUNDS);
let seed = 20261209;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (n) => Math.floor(rand() * n);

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
console.log(JSON.stringify({ weights: FSRS6_DEFAULT_WEIGHTS, sequences }));
