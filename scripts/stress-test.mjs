// Stress + correctness test harness against a running server.
// Usage: node scripts/stress-test.mjs [baseUrl]
const base = process.argv[2] || 'http://localhost:8080';
const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'Test-Strong-Pass-12345';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

function pct(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function timedFetch(url, opts) {
  const t0 = performance.now();
  const res = await fetch(url, opts);
  const body = await res.text();
  return { status: res.status, ms: performance.now() - t0, body, res };
}

// ---- 1. Concurrency / event-loop blocking ----
async function concurrencyTest(concurrent, total) {
  console.log(`\n[1] Concurrency: ${total} searches, ${concurrent} in flight, over 10k-student category`);
  const queries = ['nguyen', 'tran le', 'minh', 'an', 'pham van', 'hoang', '2018000', 'thi', 'duc', 'cuong'];
  const lat = [];
  let errors = 0;
  let queued = 0;
  const t0 = performance.now();

  async function worker() {
    while (queued < total) {
      const i = queued++;
      const q = encodeURIComponent(queries[i % queries.length]);
      try {
        const r = await timedFetch(`${base}/api/categories/cat_test_0/students?query=${q}&limit=20`);
        if (r.status === 200) lat.push(r.ms);
        else errors++;
      } catch {
        errors++;
      }
    }
  }
  await Promise.all(Array.from({ length: concurrent }, worker));
  const wall = performance.now() - t0;
  lat.sort((a, b) => a - b);
  console.log(`    wall=${wall.toFixed(0)}ms  ok=${lat.length}  errors(429/other)=${errors}`);
  if (lat.length) {
    console.log(`    latency ms  p50=${pct(lat, 50).toFixed(1)}  p95=${pct(lat, 95).toFixed(1)}  p99=${pct(lat, 99).toFixed(1)}  max=${lat[lat.length - 1].toFixed(1)}`);
    console.log(`    throughput ~${(lat.length / (wall / 1000)).toFixed(0)} req/s`);
  }
  return { p95: lat.length ? pct(lat, 95) : Infinity, wall };
}

// ---- 2. Rate limit ----
async function rateLimitTest() {
  console.log(`\n[2] Search rate limit (expect 429 after ~120/min from one IP)`);
  let got429 = 0;
  let ok = 0;
  let firstAt = -1;
  const burst = Number(process.env.RATE_BURST || 200);
  for (let i = 0; i < burst; i++) {
    const r = await timedFetch(`${base}/api/categories/cat_test_0/students?query=nguyen&limit=5`);
    if (r.status === 429) {
      got429++;
      if (firstAt < 0) firstAt = i + 1;
    } else if (r.status === 200) ok++;
  }
  console.log(`    ok=${ok}  429=${got429}  first429AtRequest=${firstAt}`);
  check('search rate limit triggers 429 under spam', got429 > 0, `(429 count=${got429})`);
  // Check Retry-After / RateLimit headers present
  const probe = await fetch(`${base}/api/categories/cat_test_0/students?query=nguyen`);
  check('RateLimit headers present (standardHeaders)', probe.headers.has('ratelimit-limit') || probe.headers.has('ratelimit-policy'), `headers=${[...probe.headers.keys()].join(',')}`);
}

// ---- 3. Auth + CSRF ----
async function authTest() {
  console.log(`\n[3] Auth + CSRF`);
  // unauth mutation -> 401
  const noauth = await timedFetch(`${base}/api/admin/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'hack' })
  });
  check('unauth admin mutation -> 401', noauth.status === 401, `got ${noauth.status}`);

  // login
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
  });
  const loginBody = await login.json();
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  const csrf = loginBody.csrfToken;
  check('login returns cookie + csrf', Boolean(cookie && csrf), `cookie=${Boolean(cookie)} csrf=${Boolean(csrf)}`);

  // wrong password -> 401
  const badLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: 'wrong' })
  });
  check('wrong password -> 401', badLogin.status === 401, `got ${badLogin.status}`);

  // mutation with cookie but NO csrf -> 403
  const noCsrf = await fetch(`${base}/api/admin/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ name: 'NoCsrfCat' })
  });
  check('mutation without CSRF -> 403', noCsrf.status === 403, `got ${noCsrf.status}`);

  // mutation with cookie + csrf -> 201
  const withCsrf = await fetch(`${base}/api/admin/categories`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ name: 'ScopeTestCat' })
  });
  const withCsrfBody = await withCsrf.json().catch(() => ({}));
  check('mutation with CSRF -> 201', withCsrf.status === 201, `got ${withCsrf.status}`);
  return { cookie, csrf, newCatId: withCsrfBody.category?.id };
}

// ---- 4. Category scoping: same MSSV in two categories ----
async function scopingTest(auth) {
  console.log(`\n[4] Category scoping (same MSSV in two categories must not collide)`);
  const { cookie, csrf, newCatId } = auth;
  if (!newCatId) {
    check('scoping setup', false, 'no new category id');
    return;
  }
  const h = { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf };
  // Put MSSV SHARED1 into the new cat, and it already exists shape-wise in cat_test_0? Use a unique mssv in both.
  const mssv = 'SHARED-DUP-1';
  await fetch(`${base}/api/admin/categories/${newCatId}/students/${mssv}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: 'Người Mục Mới' })
  });
  await fetch(`${base}/api/admin/categories/cat_test_0/students/${mssv}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: 'Người Mục Cũ' })
  });
  // Read both back via admin list query
  const inNew = await (await fetch(`${base}/api/categories/${newCatId}/students?admin=1&query=${mssv}`, { headers: { cookie } })).json();
  const inOld = await (await fetch(`${base}/api/categories/cat_test_0/students?admin=1&query=${mssv}`, { headers: { cookie } })).json();
  const nameNew = inNew.students?.find((s) => s.mssv === mssv)?.hoTen;
  const nameOld = inOld.students?.find((s) => s.mssv === mssv)?.hoTen;
  check('same MSSV isolated per category', nameNew === 'Người Mục Mới' && nameOld === 'Người Mục Cũ', `new=${nameNew} old=${nameOld}`);
  // cleanup
  await fetch(`${base}/api/admin/categories/${newCatId}/students/${mssv}`, { method: 'DELETE', headers: h });
  await fetch(`${base}/api/admin/categories/cat_test_0/students/${mssv}`, { method: 'DELETE', headers: h });
  await fetch(`${base}/api/admin/categories/${newCatId}`, { method: 'DELETE', headers: h });
}

// ---- 5. Pagination ----
async function paginationTest(auth) {
  console.log(`\n[5] Admin pagination (cursor) over 10k students`);
  const { cookie } = auth;
  let cursor = '';
  let pages = 0;
  let totalSeen = 0;
  const seen = new Set();
  while (pages < 6) {
    const url = `${base}/api/categories/cat_test_0/students?admin=1&limit=50${cursor ? `&cursor=${cursor}` : ''}`;
    const r = await (await fetch(url, { headers: { cookie } })).json();
    (r.students || []).forEach((s) => seen.add(s.mssv));
    totalSeen += (r.students || []).length;
    pages++;
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  check('pagination returns distinct rows across pages', seen.size === totalSeen, `seen=${seen.size} total=${totalSeen}`);
  check('admin list returns up to limit (50) per page', totalSeen >= 50, `totalSeen=${totalSeen}`);
}

// ---- 6. Server search-cache correctness / invalidation ----
async function cacheTest() {
  console.log(`\n[6] Server search cache: hit serves same data, mutation invalidates`);
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
  });
  const csrf = (await login.json()).csrfToken;
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  const h = { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf };

  const catRes = await fetch(`${base}/api/admin/categories`, {
    method: 'POST', headers: h, body: JSON.stringify({ name: `Cache Test ${Date.now()}` })
  });
  const catId = (await catRes.json()).category?.id;
  const mssv = 'CACHEKEY1';
  await fetch(`${base}/api/admin/categories/${catId}/students/${mssv}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: 'Cache Người Một' })
  });

  // First search -> populates cache; second -> should be a cache hit (same data)
  const url = `${base}/api/categories/${catId}/students?query=${mssv}`;
  const r1 = await (await fetch(url)).json();
  const r2 = await (await fetch(url)).json();
  check('cache hit returns identical result', JSON.stringify(r1) === JSON.stringify(r2) && r1.total === 1, `t1=${r1.total} t2=${r2.total}`);

  // Mutate (edit name) -> next search must reflect new data, not stale cache
  await fetch(`${base}/api/admin/categories/${catId}/students/${mssv}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: 'Cache Người Đã Sửa' })
  });
  const r3 = await (await fetch(url)).json();
  check('mutation invalidates cache (fresh name)', r3.students?.[0]?.hoTen === 'Cache Người Đã Sửa', `got=${r3.students?.[0]?.hoTen}`);

  // Delete -> search must now be empty, not the cached single row
  await fetch(`${base}/api/admin/categories/${catId}/students/${mssv}`, { method: 'DELETE', headers: h });
  const r4 = await (await fetch(url)).json();
  check('delete invalidates cache (now empty)', r4.total === 0, `total=${r4.total}`);

  await fetch(`${base}/api/admin/categories/${catId}`, { method: 'DELETE', headers: h });
}

// ---- 7. Public lookup = exact full MSSV only (no name/partial/enumeration) ----
async function publicLookupTest() {
  console.log(`\n[7] Public lookup: exact full MSSV only`);
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS })
  });
  const csrf = (await login.json()).csrfToken;
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  const h = { 'Content-Type': 'application/json', cookie, 'x-csrf-token': csrf };

  const catId = (await (await fetch(`${base}/api/admin/categories`, {
    method: 'POST', headers: h, body: JSON.stringify({ name: `Lookup Test ${Date.now()}` })
  })).json()).category?.id;
  const mssv = 'LOOKUP12345';
  await fetch(`${base}/api/admin/categories/${catId}/students/${mssv}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ mssv, hoTen: 'Nguyễn Tra Cứu', lop: '22XYZ' })
  });

  const pub = async (q) => (await (await fetch(`${base}/api/categories/${catId}/students?query=${encodeURIComponent(q)}`)).json());

  const exact = await pub(mssv);
  check('exact full MSSV -> 1 result', exact.total === 1 && exact.students?.[0]?.mssv === mssv, JSON.stringify(exact));

  const lower = await pub(mssv.toLowerCase());
  check('MSSV case-insensitive -> 1 result', lower.total === 1, `total=${lower.total}`);

  const partial = await pub('LOOKUP123');
  check('partial MSSV -> 0 results (no enumeration)', partial.total === 0, `total=${partial.total}`);

  const byName = await pub('Nguyễn');
  check('public search by NAME -> 0 results', byName.total === 0, `total=${byName.total}`);

  const byNameWord = await pub('Tra C');
  check('public search by name fragment -> 0 results', byNameWord.total === 0, `total=${byNameWord.total}`);

  // Admin still searches by name within the category
  const adminByName = await (await fetch(`${base}/api/categories/${catId}/students?admin=1&query=${encodeURIComponent('Nguyễn')}`, { headers: { cookie } })).json();
  check('admin search by name still works', adminByName.total >= 1, `total=${adminByName.total}`);

  await fetch(`${base}/api/admin/categories/${catId}`, { method: 'DELETE', headers: h });
}

// ---- 8. Multi-user + RBAC + audit ----
async function loginAs(username, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const body = await res.json().catch(() => ({}));
  return {
    status: res.status,
    role: body.role,
    csrf: body.csrfToken,
    cookie: res.headers.get('set-cookie')?.split(';')[0] || ''
  };
}

async function rbacTest() {
  console.log(`\n[8] Multi-user + RBAC + audit`);
  const admin = await loginAs(ADMIN_USER, ADMIN_PASS);
  check('seed admin logs in with role=admin', admin.status === 200 && admin.role === 'admin', `status=${admin.status} role=${admin.role}`);
  const ah = { 'Content-Type': 'application/json', cookie: admin.cookie, 'x-csrf-token': admin.csrf };

  // create a staff user
  const staffName = `staff_${Date.now()}`;
  const created = await fetch(`${base}/api/admin/users`, {
    method: 'POST', headers: ah, body: JSON.stringify({ username: staffName, password: 'staffpass1', role: 'staff' })
  });
  check('admin creates staff user -> 201', created.status === 201, `status=${created.status}`);

  // weak password rejected
  const weak = await fetch(`${base}/api/admin/users`, {
    method: 'POST', headers: ah, body: JSON.stringify({ username: 'weakuser', password: '123', role: 'staff' })
  });
  check('weak password rejected -> 400', weak.status === 400, `status=${weak.status}`);

  // staff logs in
  const staff = await loginAs(staffName, 'staffpass1');
  check('staff logs in with role=staff', staff.status === 200 && staff.role === 'staff', `status=${staff.status} role=${staff.role}`);
  const sh = { 'Content-Type': 'application/json', cookie: staff.cookie, 'x-csrf-token': staff.csrf };

  // staff CANNOT manage users
  const staffListUsers = await fetch(`${base}/api/admin/users`, { headers: { cookie: staff.cookie } });
  check('staff GET /admin/users -> 403', staffListUsers.status === 403, `status=${staffListUsers.status}`);
  const staffCreate = await fetch(`${base}/api/admin/users`, {
    method: 'POST', headers: sh, body: JSON.stringify({ username: 'x', password: 'yyyyyy', role: 'admin' })
  });
  check('staff POST /admin/users -> 403', staffCreate.status === 403, `status=${staffCreate.status}`);
  const staffAudit = await fetch(`${base}/api/admin/audit`, { headers: { cookie: staff.cookie } });
  check('staff GET /admin/audit -> 403', staffAudit.status === 403, `status=${staffAudit.status}`);

  // staff CAN do data ops
  const staffCat = await fetch(`${base}/api/admin/categories`, {
    method: 'POST', headers: sh, body: JSON.stringify({ name: `Staff Cat ${Date.now()}` })
  });
  const staffCatId = (await staffCat.json().catch(() => ({})))?.category?.id;
  check('staff CAN create category -> 201', staffCat.status === 201, `status=${staffCat.status}`);

  // admin can list users + read audit
  const users = await (await fetch(`${base}/api/admin/users`, { headers: { cookie: admin.cookie } })).json();
  check('admin lists users (no passwordHash leaked)', Array.isArray(users.users) && users.users.every((u) => !('passwordHash' in u)), JSON.stringify(users.users?.[0] || {}));
  const audit = await (await fetch(`${base}/api/admin/audit?limit=100`, { headers: { cookie: admin.cookie } })).json();
  const actions = (audit.entries || []).map((e) => e.action);
  check('audit recorded user.create', actions.includes('user.create'), `actions=${[...new Set(actions)].join(',')}`);
  check('audit recorded staff category.create with actor', (audit.entries || []).some((e) => e.action === 'category.create' && e.actor === staffName), `byStaff=${(audit.entries || []).filter((e) => e.action === 'category.create').map((e) => e.actor).join(',')}`);

  // admin cannot delete self
  const me = await (await fetch(`${base}/api/auth/me`, { headers: { cookie: admin.cookie } })).json();
  // find admin id via users list
  const adminId = users.users.find((u) => u.username === ADMIN_USER)?.id;
  const delSelf = await fetch(`${base}/api/admin/users/${adminId}`, { method: 'DELETE', headers: ah });
  check('admin cannot delete self -> 409', delSelf.status === 409, `status=${delSelf.status}`);

  // delete staff user
  const staffId = users.users.find((u) => u.username === staffName)?.id;
  const delStaff = await fetch(`${base}/api/admin/users/${staffId}`, { method: 'DELETE', headers: ah });
  check('admin deletes staff -> 200', delStaff.status === 200, `status=${delStaff.status}`);
  const staffRelogin = await loginAs(staffName, 'staffpass1');
  check('deleted staff cannot log in -> 401', staffRelogin.status === 401, `status=${staffRelogin.status}`);

  // cleanup category created by staff
  if (staffCatId) await fetch(`${base}/api/admin/categories/${staffCatId}`, { method: 'DELETE', headers: ah });
  void me;
}

// ---- 9. Category ownership: staff manage only their own categories ----
async function ownershipTest() {
  console.log(`\n[9] Category ownership (staff scoped to own categories)`);
  const admin = await loginAs(ADMIN_USER, ADMIN_PASS);
  const ah = { 'Content-Type': 'application/json', cookie: admin.cookie, 'x-csrf-token': admin.csrf };

  const s1Name = `owner1_${Date.now()}`;
  const s2Name = `owner2_${Date.now()}`;
  await fetch(`${base}/api/admin/users`, { method: 'POST', headers: ah, body: JSON.stringify({ username: s1Name, password: 'ownerpass1', role: 'staff' }) });
  await fetch(`${base}/api/admin/users`, { method: 'POST', headers: ah, body: JSON.stringify({ username: s2Name, password: 'ownerpass2', role: 'staff' }) });

  const s1 = await loginAs(s1Name, 'ownerpass1');
  const s2 = await loginAs(s2Name, 'ownerpass2');
  const s1h = { 'Content-Type': 'application/json', cookie: s1.cookie, 'x-csrf-token': s1.csrf };
  const s2h = { 'Content-Type': 'application/json', cookie: s2.cookie, 'x-csrf-token': s2.csrf };

  // staff1 creates category A, staff2 creates category B
  const catA = (await (await fetch(`${base}/api/admin/categories`, { method: 'POST', headers: s1h, body: JSON.stringify({ name: `Cat A ${Date.now()}` }) })).json()).category?.id;
  const catB = (await (await fetch(`${base}/api/admin/categories`, { method: 'POST', headers: s2h, body: JSON.stringify({ name: `Cat B ${Date.now()}` }) })).json()).category?.id;
  check('staff create own categories', Boolean(catA && catB), `A=${catA} B=${catB}`);

  // staff1 admin list shows A but not B
  const s1List = await (await fetch(`${base}/api/admin/categories`, { headers: { cookie: s1.cookie } })).json();
  const s1Ids = (s1List.categories || []).map((c) => c.id);
  check('staff1 sees own category only', s1Ids.includes(catA) && !s1Ids.includes(catB), `ids=${s1Ids.join(',')}`);

  // staff1 CAN manage A
  const s1Upsert = await fetch(`${base}/api/admin/categories/${catA}/students/SVA1`, { method: 'PUT', headers: s1h, body: JSON.stringify({ mssv: 'SVA1', hoTen: 'A One' }) });
  check('staff1 upsert in own category -> 200', s1Upsert.status === 200, `status=${s1Upsert.status}`);

  // staff1 CANNOT touch B (owned by staff2)
  const s1OnB = await fetch(`${base}/api/admin/categories/${catB}/students/SVB1`, { method: 'PUT', headers: s1h, body: JSON.stringify({ mssv: 'SVB1', hoTen: 'hack' }) });
  check('staff1 upsert in foreign category -> 403', s1OnB.status === 403, `status=${s1OnB.status}`);
  const s1DelB = await fetch(`${base}/api/admin/categories/${catB}`, { method: 'DELETE', headers: s1h });
  check('staff1 delete foreign category -> 403', s1DelB.status === 403, `status=${s1DelB.status}`);
  const s1ImportB = await fetch(`${base}/api/admin/categories/${catB}/import`, { method: 'POST', headers: s1h, body: JSON.stringify({ records: [{ mssv: 'X' }], mode: 'append', fileName: 'x.csv' }) });
  check('staff1 import to foreign category -> 403', s1ImportB.status === 403, `status=${s1ImportB.status}`);
  const s1ListB = await fetch(`${base}/api/categories/${catB}/students?admin=1&query=`, { headers: { cookie: s1.cookie } });
  check('staff1 admin-list foreign roster -> 403', s1ListB.status === 403, `status=${s1ListB.status}`);

  // admin can manage both
  const adminOnA = await fetch(`${base}/api/admin/categories/${catA}/students/SVA2`, { method: 'PUT', headers: ah, body: JSON.stringify({ mssv: 'SVA2', hoTen: 'admin add' }) });
  const adminOnB = await fetch(`${base}/api/admin/categories/${catB}/students/SVB2`, { method: 'PUT', headers: ah, body: JSON.stringify({ mssv: 'SVB2', hoTen: 'admin add' }) });
  check('admin manages any category -> 200/200', adminOnA.status === 200 && adminOnB.status === 200, `A=${adminOnA.status} B=${adminOnB.status}`);

  // admin list shows both
  const adminList = await (await fetch(`${base}/api/admin/categories`, { headers: { cookie: admin.cookie } })).json();
  const adminIds = (adminList.categories || []).map((c) => c.id);
  check('admin sees all categories', adminIds.includes(catA) && adminIds.includes(catB), `count=${adminIds.length}`);

  // public list still shows both (client lookup unaffected)
  const pub = await (await fetch(`${base}/api/categories`)).json();
  const pubIds = (pub.categories || []).map((c) => c.id);
  check('public list still shows all categories', pubIds.includes(catA) && pubIds.includes(catB), '');
  check('public list never exposes ownerId', (pub.categories || []).every((c) => !('ownerId' in c)), JSON.stringify(pub.categories?.[0] || {}));

  // --- reassign owner (admin gives staff1's category to staff2) ---
  const users = (await (await fetch(`${base}/api/admin/users`, { headers: { cookie: admin.cookie } })).json()).users;
  const s2Id = users.find((u) => u.username === s2Name)?.id;
  const reassign = await fetch(`${base}/api/admin/categories/${catA}/owner`, { method: 'PUT', headers: ah, body: JSON.stringify({ ownerId: s2Id }) });
  check('admin reassigns category owner -> 200', reassign.status === 200, `status=${reassign.status}`);
  // staff2 now manages catA; staff1 no longer can
  const s2NowA = await fetch(`${base}/api/admin/categories/${catA}/students/SVA9`, { method: 'PUT', headers: s2h, body: JSON.stringify({ mssv: 'SVA9', hoTen: 'now mine' }) });
  check('new owner can manage reassigned category', s2NowA.status === 200, `status=${s2NowA.status}`);
  const s1LostA = await fetch(`${base}/api/admin/categories/${catA}/students/SVA8`, { method: 'PUT', headers: s1h, body: JSON.stringify({ mssv: 'SVA8', hoTen: 'no' }) });
  check('old owner loses access after reassign -> 403', s1LostA.status === 403, `status=${s1LostA.status}`);
  // staff (non-admin) cannot reassign
  const s2Reassign = await fetch(`${base}/api/admin/categories/${catA}/owner`, { method: 'PUT', headers: s2h, body: JSON.stringify({ ownerId: '' }) });
  check('staff cannot reassign owner -> 403', s2Reassign.status === 403, `status=${s2Reassign.status}`);

  // cleanup
  await fetch(`${base}/api/admin/categories/${catA}`, { method: 'DELETE', headers: ah });
  await fetch(`${base}/api/admin/categories/${catB}`, { method: 'DELETE', headers: ah });
  for (const name of [s1Name, s2Name]) {
    const id = users.find((x) => x.username === name)?.id;
    if (id) await fetch(`${base}/api/admin/users/${id}`, { method: 'DELETE', headers: ah });
  }
}

const mode = process.argv[3] || 'full'; // 'perf'|'security'|'rate'|'cache'|'public'|'rbac'|'owner'|'full'

(async () => {
  console.log(`Target: ${base}  mode=${mode}`);
  if (mode === 'perf') {
    await concurrencyTest(100, 2000);
  } else if (mode === 'security') {
    const auth = await authTest();
    await scopingTest(auth);
    await paginationTest(auth);
  } else if (mode === 'rate') {
    await rateLimitTest();
  } else if (mode === 'cache') {
    await cacheTest();
  } else if (mode === 'public') {
    await publicLookupTest();
  } else if (mode === 'rbac') {
    await rbacTest();
  } else if (mode === 'owner') {
    await ownershipTest();
  } else {
    await concurrencyTest(50, 300);
    const auth = await authTest();
    await scopingTest(auth);
    await paginationTest(auth);
    await publicLookupTest();
    await cacheTest();
    await rbacTest();
    await ownershipTest();
    await rateLimitTest();
  }
  console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
  process.exit(fail ? 1 : 0);
})();
