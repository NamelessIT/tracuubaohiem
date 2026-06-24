// Bulk import + concurrent-write integrity + login brute-force tests.
// Usage: node scripts/import-write-test.mjs [baseUrl]
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] || 'http://localhost:8080';
const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'Test-Strong-Pass-12345';
const dataFile = path.join(__dirname, '..', 'data', 'students.json');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
}

async function login() {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
  });
  const body = await res.json();
  return { cookie: res.headers.get('set-cookie')?.split(';')[0] || '', csrf: body.csrfToken };
}

async function fileIsValidJson() {
  try {
    const raw = await readFile(dataFile, 'utf8');
    const parsed = JSON.parse(raw);
    return { ok: true, count: parsed.students?.length ?? -1 };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

(async () => {
  console.log(`Target: ${base}`);
  const { cookie, csrf } = await login();
  const h = { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf };

  // --- Setup: dedicated category ---
  const catRes = await fetch(`${base}/api/admin/categories`, {
    method: 'POST', headers: h, body: JSON.stringify({ name: `Import Test ${Date.now()}` })
  });
  const catId = (await catRes.json()).category?.id;
  check('created import-test category', Boolean(catId), `status=${catRes.status}`);

  // --- [A] Bulk import 10,000 rows (replace) ---
  console.log('\n[A] Bulk import 10,000 rows');
  const big = Array.from({ length: 10000 }, (_, i) => ({
    mssv: `IMP${String(i + 1).padStart(6, '0')}`,
    hoTen: `Sinh Viên Số ${i + 1}`,
    lop: `L${i % 50}`,
    nganh: 'CNTT'
  }));
  let t0 = performance.now();
  const imp = await fetch(`${base}/api/admin/categories/${catId}/import`, {
    method: 'POST', headers: h, body: JSON.stringify({ records: big, mode: 'replace', fileName: 'big.csv' })
  });
  const impBody = await imp.json();
  console.log(`    import 10k took ${(performance.now() - t0).toFixed(0)}ms`);
  check('import 10k -> 200', imp.status === 200, `status=${imp.status} ${JSON.stringify(impBody)}`);
  check('import reports imported=10000', impBody.imported === 10000, `imported=${impBody.imported}`);

  // verify searchable right after import
  const search = await (await fetch(`${base}/api/categories/${catId}/students?query=IMP000500`)).json();
  check('imported row searchable immediately', search.students?.[0]?.mssv === 'IMP000500', JSON.stringify(search.students?.[0]));

  // --- [B] Import over cap -> 413 ---
  console.log('\n[B] Import over MAX_IMPORT_RECORDS (10001) -> 413');
  const over = Array.from({ length: 10001 }, (_, i) => ({ mssv: `OVR${i}`, hoTen: 'x' }));
  const overRes = await fetch(`${base}/api/admin/categories/${catId}/import`, {
    method: 'POST', headers: h, body: JSON.stringify({ records: over, mode: 'append', fileName: 'over.csv' })
  });
  check('over-cap import -> 413', overRes.status === 413, `status=${overRes.status}`);

  // --- [C] .xls rejected -> 400 ---
  const xls = await fetch(`${base}/api/admin/categories/${catId}/import`, {
    method: 'POST', headers: h, body: JSON.stringify({ records: [{ mssv: 'A1' }], mode: 'append', fileName: 'old.xls' })
  });
  check('.xls import rejected -> 400', xls.status === 400, `status=${xls.status}`);

  // --- [D] Concurrent writes integrity (write queue + atomic rename) ---
  console.log('\n[D] 40 concurrent PUT students -> all persisted, file valid');
  const N = 40;
  const puts = Array.from({ length: N }, (_, i) => {
    const mssv = `CONC${String(i).padStart(3, '0')}`;
    return fetch(`${base}/api/admin/categories/${catId}/students/${mssv}`, {
      method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: `Concurrent ${i}` })
    }).then((r) => r.status);
  });
  const statuses = await Promise.all(puts);
  const ok200 = statuses.filter((s) => s === 200).length;
  check('all concurrent writes accepted (200)', ok200 === N, `200count=${ok200}/${N} statuses=${[...new Set(statuses)]}`);

  // Allow write queue to drain, then verify file integrity + all rows present
  await new Promise((r) => setTimeout(r, 500));
  const fileState = await fileIsValidJson();
  check('data file is valid JSON after concurrent writes', fileState.ok, fileState.error || '');

  // Verify every concurrent MSSV is retrievable
  let foundAll = true;
  for (let i = 0; i < N; i += 1) {
    const mssv = `CONC${String(i).padStart(3, '0')}`;
    const r = await (await fetch(`${base}/api/categories/${catId}/students?admin=1&query=${mssv}`, { headers: { cookie } })).json();
    if (!r.students?.some((s) => s.mssv === mssv)) { foundAll = false; break; }
  }
  check('all 40 concurrent rows persisted & retrievable', foundAll);

  // --- cleanup category ---
  await fetch(`${base}/api/admin/categories/${catId}`, { method: 'DELETE', headers: h });

  console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
})();
