import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_DATABASE_URL } from './test-db-url';

// Syncs the isolated test schema before the suite runs (created on first run).
// Data cleanup happens in each suite's beforeAll, so no destructive reset is
// needed here. If the Prisma schema ever drifts incompatibly, drop the
// mariox_test schema manually and rerun.
export default function setup() {
  execSync('npx prisma db push --skip-generate', {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: 'inherit',
  });
}
