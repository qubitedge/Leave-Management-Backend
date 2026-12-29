// Runs the real server against a fake in-memory Supabase. Never touches live data.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { generateKeyPairSync, createVerify } = require('node:crypto');

const PORT = 5999;
const API = `http://127.0.0.1:${PORT}`;
let fake, server, db, calls, failTable, googleAssertion, speech;
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

// Supabase insists on UUIDs, so names map to fixed ones.
const NAMES = ['admin', 'fac', 'fac2', 'hodcse', 'hodece', 'principal', 'hacker', 'registrar', 'sysadmin'];
const id = Object.fromEntries(NAMES.map((n, i) => [n, `00000000-0000-4000-8000-00000000000${i}`]));
const person = (name, title, role, dept) => ({ uid: id[name], title, role, dept, name });

beforeEach(() => {
  calls = [];
  failTable = null;
  speech = { status: 200, transcript: 'my mother is not well, I need leave' };
  db = {
    users: [
      person('admin', 'Admin', 'admin', 'Administration'),
      person('fac', 'Faculty', 'faculty', 'CSE'),
      person('fac2', 'Faculty', 'faculty', 'CSE'),
      person('hodcse', 'HOD', 'authority', 'CSE'),
      person('hodece', 'HOD', 'authority', 'ECE'),
      person('principal', 'Principal', 'authority', 'Administration'),
      person('registrar', 'Registrar', 'authority', 'Administration'),
      person('sysadmin', 'System Admin', 'admin', 'ALL'), // real title in the live data
    ],
    leave_applications: [
      { id: 1, faculty_id: id.fac, current_level: 2, voice_blob_name: 'a.mp3', status: 'pending', leave_type: 'Medical' },
      { id: 2, faculty_id: id.hodcse, current_level: 3, voice_blob_name: 'b.mp3', status: 'pending', leave_type: 'Casual' },
      { id: 3, faculty_id: id.registrar, current_level: 100, voice_blob_name: 'c.mp3', status: 'pending', leave_type: 'Casual' },
      { id: 4, faculty_id: id.fac, current_level: 2, voice_blob_name: 'd.mp3', status: 'approved', leave_type: 'Casual' },
    ],
    leave_approvals: [],
    device_tokens: NAMES.map((n) => ({ token: `phone-${n}`, uid: id[n] })),
  };
});

// The bearer token is the person's name. "hacker" edited their own user_metadata.
const metadataFor = (name) => (name === 'hacker' || name === 'admin' ? { role: 'admin' } : {});

function handle(req, res, body) {
  const url = new URL(req.url, 'http://x');
  const send = (code, json) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(json === undefined ? '' : JSON.stringify(json));
  };
  calls.push({ method: req.method, path: url.pathname, type: req.headers['content-type'], body });

  if (url.pathname === '/auth/v1/user') {
    const name = req.headers.authorization.replace('Bearer ', '');
    if (!id[name]) return send(401, { message: 'invalid JWT' });
    return send(200, { id: id[name], user_metadata: metadataFor(name) });
  }
  // Sarvam: speech in, English text out
  if (url.pathname === '/speech-to-text') {
    calls.at(-1).key = req.headers['api-subscription-key'];
    return send(speech.status, speech.status === 200 ? { transcript: speech.transcript } : { error: { message: 'Quota Exceeded' } });
  }
  if (url.pathname.startsWith('/auth/v1/admin/users')) return send(200, { id: id.fac2 });
  if (url.pathname.startsWith('/storage/v1/object/sign/')) return send(200, { signedURL: '/signed' });
  if (url.pathname.startsWith('/storage/v1/object/')) return send(200, { Key: 'k', Id: 'i' });

  // Google: sign-in for the service account, then one call per phone
  if (url.pathname === '/token') {
    googleAssertion = new URLSearchParams(body).get('assertion');
    return send(200, { access_token: 'google-token', expires_in: 3600 });
  }
  if (url.pathname.endsWith('/messages:send')) {
    return JSON.parse(body).message.token === 'phone-hodcse-old' ? send(404, { error: { status: 'NOT_FOUND' } }) : send(200, {});
  }

  const table = url.pathname.replace('/rest/v1/', '');
  if (db[table]) {
    if (table === failTable) return send(500, { message: 'boom' });
    let rows = db[table];
    for (const [key, value] of url.searchParams) {
      if (value.startsWith('eq.')) rows = rows.filter((r) => String(r[key]) === value.slice(3));
      if (value.startsWith('in.')) rows = rows.filter((r) => value.slice(4, -1).split(',').includes(String(r[key])));
    }
    if (req.method === 'POST') {
      rows = [{ id: 50, ...JSON.parse(body) }];
      db[table].push(rows[0]);
    }
    if (req.method === 'PATCH') rows.forEach((r) => Object.assign(r, JSON.parse(body)));
    if (req.method === 'DELETE') db[table] = db[table].filter((r) => !rows.includes(r));
    if (table === 'leave_applications') {
      rows = rows.map((r) => ({ ...r, faculty: db.users.find((u) => u.uid === r.faculty_id) }));
    }
    const single = req.headers.accept?.includes('vnd.pgrst.object');
    if (single) return rows.length === 1 ? send(200, rows[0]) : send(406, { code: 'PGRST116', details: 'The result contains 0 rows', message: 'no rows' });
    return send(200, rows);
  }
  send(404, { message: `unhandled ${req.url}` });
}

before(async () => {
  fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handle(req, res, Buffer.concat(chunks).toString('latin1')));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${fake.address().port}`;
  // Sends anything meant for Google's push service or Sarvam to the fake instead
  const redirect = `const f=globalThis.fetch;globalThis.fetch=(u,o)=>f(String(u?.url??u).replace(/https:..(fcm.googleapis.com|api.sarvam.ai)/,'${url}'),o)`;
  server = spawn(process.execPath, [path.join(__dirname, '../src/app.js')], {
    env: {
      ...process.env,
      NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(redirect)}`,
      FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
        project_id: 'demo',
        client_email: 'server@demo',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        token_uri: `${url}/token`,
      }),
      SARVAM_API_KEY: 'sarvam-key',
      PORT, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE: 'x', SUPABASE_SERVICE_ROLE_KEY: 'x', SUPABASE_ANON_KEY: 'x',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running') && resolve());
    server.on('exit', () => reject(new Error('server failed to start')));
  });
});

after(() => {
  server.kill();
  fake.close();
});

const call = (method, url, as, body) =>
  fetch(API + url, {
    method,
    headers: { ...(as && { Authorization: `Bearer ${as}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });

const upload = (as, blob, name) => {
  const form = new FormData();
  if (blob) form.append('audio', blob, name);
  return fetch(`${API}/user/apply-leave`, { method: 'POST', headers: { Authorization: `Bearer ${as}` }, body: form });
};

const sent = (method, prefix) => calls.filter((c) => c.method === method && c.path.startsWith(prefix));

test('a user who edits their own user_metadata does not become admin', async () => {
  assert.equal((await call('GET', '/admin/users', 'hacker')).status, 403);
  assert.equal((await call('GET', '/admin/users', 'fac')).status, 403);
  assert.equal((await call('GET', '/admin/users', 'admin')).status, 200);
});

test('role and level always follow the title', async () => {
  const res = await call('PUT', `/admin/users/${id.fac}`, 'admin', { name: 'F', dept: 'CSE', title: 'HOD', phone: '9876543210' });
  assert.equal(res.status, 200);
  const auth = JSON.parse(sent('PUT', `/auth/v1/admin/users/${id.fac}`)[0].body);
  const row = JSON.parse(sent('PATCH', '/rest/v1/users')[0].body);
  assert.equal(auth.user_metadata.role, 'authority');
  assert.equal(auth.user_metadata.level, 2);
  assert.equal(auth.phone, '9876543210');
  assert.equal(auth.phone_confirm, true);
  assert.deepEqual([row.role, row.level], ['authority', 2]);
});

test('create user derives role from title and rejects unknown titles', async () => {
  const base = { name: 'N', email: 'n@x.y', password: 'secret1', phone: '+91 98765 43210', department: 'CSE' };
  assert.equal((await call('POST', '/admin/create-user', 'admin', { ...base, title: 'Registrar' })).status, 201);
  const row = JSON.parse(sent('POST', '/rest/v1/users')[0].body);
  assert.deepEqual([row.role, row.level], ['authority', 4]);
  assert.equal((await call('POST', '/admin/create-user', 'admin', { ...base, title: 'King' })).status, 400);
});

test('delete removes the profile before the login, and never yourself', async () => {
  assert.equal((await call('DELETE', `/admin/users/${id.fac}`, 'admin')).status, 200);
  const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
  assert.deepEqual(deletes, ['/rest/v1/users', `/auth/v1/admin/users/${id.fac}`]);
  assert.equal((await call('DELETE', `/admin/users/${id.admin}`, 'admin')).status, 400);
});

test('recordings are only playable by the applicant, their reviewer or an admin', async () => {
  const play = async (as, blobName = 'a.mp3') => (await call('POST', '/user/get-sas-url', as, { blobName })).status;
  assert.equal(await play('fac'), 200, 'owner');
  assert.equal(await play('hodcse'), 200, 'own HOD');
  assert.equal(await play('admin'), 200, 'admin');
  assert.equal(await play('fac2'), 404, 'colleague');
  assert.equal(await play('hodece'), 404, 'HOD of another department');
  assert.equal(await play('principal'), 404, 'not at principal level');
  assert.equal(await play('admin', 'nope.mp3'), 404, 'unknown recording');
});

test('upload validates the file and keeps its real type', async () => {
  assert.equal((await upload('fac')).status, 400, 'no file');
  assert.equal((await upload('fac', new Blob(['<html>'], { type: 'text/html' }), 'x.html')).status, 400, 'not audio');
  assert.equal((await upload('fac', new Blob([new Uint8Array(11 * 1024 * 1024)], { type: 'audio/webm' }), 'x.webm')).status, 413, 'too big');

  const ok = await upload('fac', new Blob(['abc'], { type: 'audio/webm;codecs=opus' }), 'x.webm');
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).fileName, /^[0-9a-f-]{36}\.webm$/);
  assert.match(sent('POST', '/storage/v1/object/voice-audios')[0].body + sent('POST', '/storage/v1/object/voice-audios')[0].type, /audio\/webm/);
});

test('missing or invalid tokens are rejected', async () => {
  assert.equal((await call('GET', '/admin/users')).status, 401);
  assert.equal((await call('GET', '/admin/users', 'bad')).status, 401);
  assert.equal((await call('POST', '/user/get-sas-url', 'bad', { blobName: 'a.mp3' })).status, 401);
});

// ---- Leave requests: dates, decisions with a reason, notifications ----

const apply = (as, fields, blob = new Blob(['abc'], { type: 'audio/webm' })) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (blob) form.append('audio', blob, 'x.webm');
  return fetch(`${API}/user/leaves`, { method: 'POST', headers: { Authorization: `Bearer ${as}` }, body: form });
};
const decide = (as, leaveId, body) => call('POST', `/user/leaves/${leaveId}/decision`, as, body);
const leave = (leaveId) => db.leave_applications.find((l) => l.id === leaveId);
const DATES = { leave_type: 'Medical', from_date: '2027-01-04', to_date: '2027-01-06' };

// Notifications are sent after the response, so wait for them
const pushes = async (count) => {
  for (let i = 0; i < 40; i++) {
    const found = sent('POST', '/v1/projects/demo/messages:send').map((c) => JSON.parse(c.body).message);
    if (found.length >= count) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  return sent('POST', '/v1/projects/demo/messages:send').map((c) => JSON.parse(c.body).message);
};

test('applying saves the dates, picks the reviewer and notifies only them', async () => {
  const res = await apply('fac', { ...DATES, current_level: '100', faculty_id: id.fac2, status: 'approved' });
  assert.equal(res.status, 201);
  const row = db.leave_applications.at(-1);
  assert.deepEqual(
    [row.faculty_id, row.current_level, row.status, row.leave_type, row.from_date, row.to_date],
    [id.fac, 2, 'pending', 'Medical', '2027-01-04', '2027-01-06'], 'client cannot choose owner, level or status');

  const messages = await pushes(1);
  assert.deepEqual(messages.map((m) => m.token), ['phone-hodcse']);
  assert.doesNotMatch(JSON.stringify(messages), /medical/i, 'lock screens must not reveal medical leave');
});

test('requests go one level up', async () => {
  for (const [who, level] of [['hodcse', 3], ['principal', 4], ['registrar', 100]]) {
    assert.equal((await apply(who, DATES)).status, 201);
    assert.equal(db.leave_applications.at(-1).current_level, level, who);
  }
});

test('bad requests are refused before anything is stored', async () => {
  const bad = [
    { ...DATES, to_date: '2027-01-03' }, // ends before it starts
    { ...DATES, from_date: '2027-02-30', to_date: '2027-03-02' }, // no such day
    { ...DATES, from_date: '' },
    { ...DATES, leave_type: 'Party' },
  ];
  for (const fields of bad) assert.equal((await apply('fac', fields)).status, 400, JSON.stringify(fields));
  assert.equal((await apply('fac', DATES, null)).status, 400, 'no recording');
  assert.equal(sent('POST', '/storage').length, 0);
});

test('only the assigned reviewer can decide, never the applicant', async () => {
  for (const who of ['fac', 'fac2', 'hodece', 'principal', 'admin', 'hacker']) {
    assert.equal((await decide(who, 1, { approve: true })).status, 403, who);
  }
  assert.equal((await decide('hodcse', 2, { approve: true })).status, 403, 'own request');
  assert.equal(leave(1).status, 'pending');

  assert.equal((await decide('hodcse', 1, { approve: true })).status, 200);
  assert.equal((await decide('principal', 2, { approve: true })).status, 200);
  assert.equal((await decide('sysadmin', 3, { approve: true })).status, 200, 'System Admin counts as admin');
  assert.equal((await decide('hodcse', 1, { approve: false, reason: 'x' })).status, 409, 'already decided');
  assert.equal((await decide('hodcse', 999, { approve: true })).status, 404);
  assert.equal((await decide('hodcse', 'abc', { approve: true })).status, 404);
});

test('rejecting needs a reason; it is saved, linked and kept off the lock screen', async () => {
  assert.equal((await decide('hodcse', 1, { approve: false })).status, 400);
  assert.equal((await decide('hodcse', 1, { approve: false, reason: '   ' })).status, 400);
  assert.equal((await decide('hodcse', 1, {})).status, 400);

  assert.equal((await decide('hodcse', 1, { approve: false, reason: ' Exams that week ' })).status, 200);
  assert.deepEqual([leave(1).status, leave(1).rejection_reason], ['rejected', 'Exams that week']);
  const log = db.leave_approvals[0];
  assert.deepEqual([log.application_id, log.decision_by, log.decision, log.leave_type, log.role], [1, id.hodcse, 'rejected', 'Medical', 2]);

  const messages = await pushes(1);
  assert.deepEqual(messages.map((m) => m.token), ['phone-fac']);
  assert.doesNotMatch(JSON.stringify(messages), /exams|medical/i);
});

test('a decision that cannot be recorded is undone', async () => {
  failTable = 'leave_approvals';
  assert.equal((await decide('hodcse', 1, { approve: false, reason: 'No' })).status, 500);
  assert.deepEqual([leave(1).status, leave(1).rejection_reason], ['pending', null]);
});

test('only your own pending request can be deleted', async () => {
  const remove = async (as, leaveId) => (await call('DELETE', `/user/leaves/${leaveId}`, as)).status;
  assert.equal(await remove('fac2', 1), 409);
  assert.equal(await remove('fac', 4), 409, 'already approved');
  assert.equal(await remove('fac', 1), 200);
  assert.equal(leave(1), undefined);
});

test('phones are registered, and dead ones are forgotten', async () => {
  assert.equal((await call('POST', '/user/device-token', 'hodcse', {})).status, 400);
  assert.equal((await call('POST', '/user/device-token', 'hodcse', { token: 'phone-hodcse-old' })).status, 200);
  assert.equal(db.device_tokens.at(-1).uid, id.hodcse);

  await apply('fac', DATES);
  assert.equal((await pushes(2)).length, 2);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!db.device_tokens.some((d) => d.token === 'phone-hodcse-old'));
});

test('the Google sign-in is signed with the service account key', async () => {
  // Cached between requests, so read it from the first call of the run
  const [head, claims, signature] = googleAssertion.split('.');
  assert.ok(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, signature, 'base64url'));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, 'server@demo');
});

// ---- The voice as a letter ----

const preview = (as, fields, blob = new Blob(['abc'], { type: 'audio/webm;codecs=opus' })) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (blob) form.append('audio', blob, 'x.webm');
  return fetch(`${API}/user/leaves/preview`, { method: 'POST', headers: { Authorization: `Bearer ${as}` }, body: form });
};

test('the preview is a full letter in English, and nothing is stored', async () => {
  const res = await preview('fac', { ...DATES, name: 'Somebody Else', designation: 'Registrar' });
  assert.equal(res.status, 200);
  const result = await res.json();
  assert.equal(result.speech, 'My mother is not well, I need leave.');
  assert.deepEqual(result.letter, {
    place: 'Vizianagaram',
    date: new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'long', year: 'numeric' }),
    to: ['The Head of the Department, CSE', 'JNTU-GV, Vizianagaram'],
    subject: 'Request for medical leave from 4 January 2027 to 6 January 2027',
    paragraphs: [
      'I request medical leave from 4 January 2027 to 6 January 2027 (3 days).',
      'My mother is not well, I need leave.',
      'Kindly grant me leave for this period.',
    ],
    name: 'fac',
    designation: 'Faculty, CSE',
  });

  const [asked] = sent('POST', '/speech-to-text');
  assert.equal(asked.key, 'sarvam-key');
  assert.match(asked.body, /name="mode"\r\n\r\ntranslate/);
  assert.match(asked.body, /filename="[^"]+\.webm"\r\nContent-Type: audio\/webm\r\n/);
  assert.equal(sent('POST', '/storage').length + sent('POST', '/rest').length, 0);
});

test('the letter is addressed to whoever decides', async () => {
  for (const [who, to] of [['hodcse', 'The Principal'], ['principal', 'The Registrar'], ['registrar', 'The Administrator']]) {
    assert.equal((await (await preview(who, DATES)).json()).letter.to[0], to, who);
  }
});

test('one day of leave reads naturally', async () => {
  const { letter } = await (await preview('fac', { ...DATES, to_date: DATES.from_date })).json();
  assert.equal(letter.subject, 'Request for medical leave on 4 January 2027');
  assert.equal(letter.paragraphs[0], 'I request medical leave on 4 January 2027 (1 day).');
});

test('no letter without words, and a clear answer when the speech service fails', async () => {
  for (const transcript of ['', '  ', '...']) {
    speech.transcript = transcript;
    const res = await preview('fac', DATES);
    assert.equal(res.status, 422, JSON.stringify(transcript));
    assert.match((await res.json()).error, /record again/);
  }
  speech.status = 429;
  const res = await preview('fac', DATES);
  assert.equal(res.status, 503);
  assert.doesNotMatch((await res.json()).error, /quota/i, 'staff cannot do anything about the quota');
});

test('bad previews never reach the speech service', async () => {
  assert.equal((await preview('fac', { ...DATES, to_date: '2027-01-03' })).status, 400);
  assert.equal((await preview('fac', DATES, null)).status, 400);
  assert.equal((await preview('bad', DATES)).status, 401);
  assert.equal(sent('POST', '/speech-to-text').length, 0);
});

test('sending saves the previewed letter; voice only saves none', async () => {
  const { speech: words, letter } = await (await preview('fac', DATES)).json();
  assert.equal((await apply('fac', { ...DATES, speech: words, letter: '{"name":"Somebody Else"}', name: 'Somebody Else' })).status, 201);
  assert.deepEqual(db.leave_applications.at(-1).letter, letter);
  assert.equal(sent('POST', '/speech-to-text').length, 1, 'the speech is not paid for twice');

  assert.equal((await apply('fac', DATES)).status, 201);
  assert.ok(!('letter' in db.leave_applications.at(-1)));
  assert.equal((await apply('fac', { ...DATES, speech: 'a'.repeat(2001) })).status, 400);
});
