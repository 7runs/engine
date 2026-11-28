import { spawn } from 'node:child_process';

const sentinel = process.env.SENTINEL_FILE;
const grandchild = spawn(
  process.execPath,
  ['-e', `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'x'), 800)`],
  { stdio: 'ignore' },
);
grandchild.unref();
setTimeout(() => process.stdout.write('should-have-been-killed'), 10_000);
