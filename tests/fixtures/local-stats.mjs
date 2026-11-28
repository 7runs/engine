import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';

if (process.env.SEVENRUNS_TEST_PROFILE) {
  os.homedir = () => process.env.SEVENRUNS_TEST_PROFILE;
  syncBuiltinESMExports();
}

globalThis.fetch = async input => {
  if (input !== 'https://7runs.dev/api/technical-stats/v1') {
    throw new Error('Unexpected network request in an offline CLI test');
  }
  return new Response(null, { status: 204 });
};
