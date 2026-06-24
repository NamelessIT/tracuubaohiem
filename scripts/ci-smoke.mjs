// CI smoke test: seed a small dataset, boot the production server, run the
// security / public-lookup / cache / RBAC suites against it, then tear down.
// Intended for CI (writes to data/) — do not run against real data.
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = process.env.SMOKE_PORT || '8099';
const base = `http://localhost:${PORT}`;

const env = {
  ...process.env,
  NODE_ENV: 'production',
  PORT,
  ADMIN_USERNAME: 'ci-admin',
  ADMIN_PASSWORD: 'ci-strong-password-123',
  SESSION_SECRET: 'ci-only-session-secret-0123456789-abcdefghij',
  // Disable rate limiting so the suites are not throttled in CI.
  SEARCH_RATE_LIMIT_PER_MINUTE: '1000000',
  PUBLIC_RATE_LIMIT_PER_MINUTE: '1000000',
  ADMIN_RATE_LIMIT_PER_MINUTE: '1000000',
  LOGIN_RATE_LIMIT_PER_15_MINUTES: '1000000'
};

async function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  return false;
}

function runHarness(mode) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/stress-test.mjs', base, mode], { stdio: 'inherit', env });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

// Start from a clean slate so the server seeds the ci-admin from env (a stale
// users.json would block the seed and fail every login).
for (const file of ['data/users.json', 'data/audit.log']) {
  try {
    rmSync(file);
  } catch {
    // not present
  }
}

// Seed a small dataset (cat_test_0 etc.) the security/pagination suites expect.
spawnSync(process.execPath, ['scripts/gen-data.mjs', '200', '5'], { stdio: 'inherit' });

const server = spawn(process.execPath, ['server.mjs'], { stdio: 'inherit', env });
let failed = 0;

try {
  if (!(await waitForHealth())) {
    console.error('SMOKE FAIL: server did not become healthy');
    failed = 1;
  } else {
    for (const mode of ['security', 'public', 'cache', 'rbac', 'owner']) {
      const code = await runHarness(mode);
      if (code !== 0) failed = 1;
    }
  }
} finally {
  server.kill();
}

process.exit(failed);
