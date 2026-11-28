// Deterministic "flaky" agent for runner integration tests. It keeps a call
// counter in the file named by COUNTER_FILE and fails on its 3rd invocation,
// producing a mixed (flaky) result across reps. Requires concurrency=1 so the
// counter is not raced. Stdin is consumed and ignored.
import { readFileSync, writeFileSync } from 'node:fs';

const counterFile = process.env.COUNTER_FILE;

// Drain stdin, then act.
let _in = '';
process.stdin.on('data', (c) => (_in += c));
process.stdin.on('end', () => {
  let count = 0;
  try {
    count = parseInt(readFileSync(counterFile, 'utf8'), 10) || 0;
  } catch {
    count = 0;
  }
  count += 1;
  writeFileSync(counterFile, String(count));
  process.stdout.write(count === 3 ? 'FAIL' : 'PASS');
});
