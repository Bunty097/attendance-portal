'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 4173);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'portal.json');

// Optional free cloud database (Supabase). When these env vars are missing, data is stored in data/portal.json.
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_KEY || '').trim();
const SUPABASE_TABLE = (process.env.SUPABASE_TABLE || 'portal_state').trim();
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ------------------------------------------------------------------ */
/* Seed data                                                           */
/* ------------------------------------------------------------------ */

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

function seedDates() {
  // Last 24 weekdays (Mon-Fri) before today, plus today itself (school demo runs on Saturday too).
  const today = new Date();
  today.setUTCHours(12, 0, 0, 0);
  const dates = [];
  const cur = new Date(today);
  cur.setUTCDate(cur.getUTCDate() - 1);
  while (dates.length < 24) {
    const day = cur.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(isoDate(cur));
    cur.setUTCDate(cur.getUTCDate() - 1);
  }
  dates.reverse();
  const t = isoDate(today);
  if (!dates.includes(t)) dates.push(t);
  return dates;
}

const DEFAULT_SEMESTERS = ['1st Semester', '2nd Semester', '3rd Semester', '4th Semester', '5th Semester', '6th Semester', '7th Semester', '8th Semester'];

// Timetable subjects for 5th Semester (Minor II timetable: CS-501 .. CS-505).
const SUBJECTS = [
  { id: 'cs501', code: 'CS-501', name: 'ML', sem: '5th Semester' },
  { id: 'cs502', code: 'CS-502', name: 'IEBO', sem: '5th Semester' },
  { id: 'cs503', code: 'CS-503', name: 'OS', sem: '5th Semester' },
  { id: 'cs504', code: 'CS-504', name: 'CGM', sem: '5th Semester' },
  { id: 'cs505', code: 'CS-505', name: 'Core Elective 1', sem: '5th Semester' },
];

// Student names from the practical attendance sheet (Room 145, S.No. 68-90) — all in 5th Semester.
const STUDENTS = [
  [68, 'Priyanka Chandel'],
  [69, 'Rachna Patel'],
  [70, 'Rajeev Kumar Patel'],
  [71, 'Rajeshwar Rana'],
  [72, 'Rishabh Bakoriya'],
  [73, 'Ritik Gadge'],
  [74, 'Riyanshi Khatarkar'],
  [75, 'Rudraksh Badal'],
  [76, 'Sachin Mishra'],
  [77, 'Sagar Khandagre'],
  [78, 'Sahil Kumar Patel'],
  [79, 'Sahil Mahajan'],
  [80, 'Sakshi Rao'],
  [81, 'Sanjay Vishwakarma'],
  [82, 'Sanjeev Patel'],
  [83, 'Sapna Kumari'],
  [84, 'Sheetal Rathore'],
  [85, 'Shiv Ratan Kushwaha'],
  [86, 'Shivam Lokhande'],
  [87, 'Shreya Prasad'],
  [88, 'Shubham Dwivedi'],
  [89, 'Siddhant Karmakar'],
  [90, 'Sujata'],
];

const EXAMS = [
  { id: 'unit1', name: 'Unit Test 1', max: 25 },
  { id: 'half', name: 'Half Yearly', max: 50 },
  { id: 'final', name: 'Final Exam', max: 100 },
];

function makeSeed() {
  const rnd = mulberry32(20261219);
  const CLASS_NAME = '5th Semester';

  const students = [];
  const traits = [];
  for (const [roll, name] of STUDENTS) {
    const id = 's-5sem-' + roll;
    const attP = 0.7 + rnd() * 0.28;
    const ability = 0.42 + rnd() * 0.56;
    students.push({ id, name, cls: CLASS_NAME, roll, guardian: '', phone: '' });
    traits.push({ id, attP, ability });
  }

  const attendance = {};
  const dates = seedDates();
  for (const date of dates) {
    const records = {};
    const dayFactor = 0.94 + rnd() * 0.06; // occasional collective dips
    for (const t of traits) {
      records[t.id] = rnd() < t.attP * dayFactor ? 'P' : 'A';
    }
    attendance[CLASS_NAME + '|' + date] = records;
  }

  const marks = {};
  for (const exam of EXAMS) {
    for (const subject of SUBJECTS) {
      const records = {};
      for (const t of traits) {
        const p = Math.min(0.99, Math.max(0.3, t.ability + (rnd() - 0.5) * 0.2));
        records[t.id] = Math.round(p * exam.max);
      }
      marks[CLASS_NAME + '|' + subject.id + '|' + exam.id] = records;
    }
  }

  return {
    school: {
      name: 'Barkatullah University Institute of Technology',
      dept: 'Computer Science & Engineering',
      tagline: 'Attendance & Marks Portal',
      session: '2026–27',
      teacherName: 'Ritu Sharma',
    },
    subjects: SUBJECTS,
    semesters: DEFAULT_SEMESTERS.slice(),
    exams: EXAMS,
    students,
    attendance,
    marks,
  };
}

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

/* Local JSON file storage (used when SUPABASE_URL / SUPABASE_KEY are not set) */

function fileLoad() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.students)) {
        const schemaOk = parsed.students.every((st) => st && typeof st.cls === 'string' && st.cls);
        if (schemaOk) {
          if (!Array.isArray(parsed.semesters)) {
            const extra = new Set(DEFAULT_SEMESTERS);
            (parsed.subjects || []).forEach((sub) => sub && sub.sem && extra.add(sub.sem));
            parsed.students.forEach((st) => st && st.cls && extra.add(st.cls));
            parsed.semesters = [...extra];
            fileSave(parsed);
          }
          return parsed;
        }
      }
    }
  } catch (err) {
    console.error('Could not read data file, reseeding:', err.message);
  }
  const seeded = makeSeed();
  fileSave(seeded);
  return seeded;
}

function fileSave(stateObj) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(stateObj, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

/* Supabase free Postgres storage (used when SUPABASE_URL + SUPABASE_KEY are set).
   Table (run once in Supabase SQL editor):
     create table if not exists portal_state (
       id text primary key,
       data jsonb not null,
       updated_at timestamptz default now()
     ); */

async function supabaseRequest(pathname, options) {
  const res = await fetch(SUPABASE_URL + pathname, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json',
      ...((options && options.headers) || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error('Supabase ' + res.status + ' ' + text.slice(0, 200));
  }
  return res;
}

async function dbLoad() {
  const res = await supabaseRequest('/rest/v1/' + encodeURIComponent(SUPABASE_TABLE) + '?id=eq.main&select=data');
  const rows = await res.json();
  if (Array.isArray(rows) && rows.length && rows[0].data && Array.isArray(rows[0].data.students)) {
    const parsed = rows[0].data;
    if (parsed.students.every((st) => st && typeof st.cls === 'string' && st.cls)) return parsed;
  }
  const seeded = makeSeed();
  await dbSave(seeded);
  return seeded;
}

async function dbSave(stateObj) {
  await supabaseRequest('/rest/v1/' + encodeURIComponent(SUPABASE_TABLE), {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ id: 'main', data: stateObj, updated_at: new Date().toISOString() }),
  });
}

async function storageLoad() {
  if (USE_SUPABASE) {
    try {
      const loaded = await dbLoad();
      console.log('Storage: Supabase table ' + SUPABASE_TABLE);
      return loaded;
    } catch (err) {
      console.error('Supabase load failed — serving a fresh seed in memory:', err.message);
      return makeSeed();
    }
  }
  console.log('Storage: local file ' + DATA_FILE);
  return fileLoad();
}

async function storageSave(stateObj) {
  if (USE_SUPABASE) {
    await dbSave(stateObj);
  } else {
    fileSave(stateObj);
  }
}

function cleanStr(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max || 120) : '';
}

// Light shape validation for state writes coming from the browser.
function normalizeState(input) {
  if (!input || typeof input !== 'object') return null;
  if (!Array.isArray(input.students) || !Array.isArray(input.subjects) || !Array.isArray(input.exams)) return null;

  const school = input.school && typeof input.school === 'object' ? input.school : {};
  const out = {
    school: {
      name: cleanStr(school.name, 100) || 'Demo Institute',
      dept: cleanStr(school.dept, 100) || 'Computer Science & Engineering',
      tagline: cleanStr(school.tagline, 80) || 'Attendance & Marks Portal',
      session: cleanStr(school.session, 40) || '2026–27',
      teacherName: cleanStr(school.teacherName, 60) || 'Class Teacher',
    },
    subjects: [],
    semesters: [],
    exams: [],
    students: [],
    attendance: {},
    marks: {},
  };

  for (const s of input.subjects.slice(0, 30)) {
    if (!s || typeof s !== 'object') continue;
    const id = cleanStr(s.id, 30);
    const name = cleanStr(s.name, 60);
    const code = cleanStr(s.code, 20);
    const sem = cleanStr(s.sem, 20);
    if (id && name) out.subjects.push({ id, code, name, sem });
  }
  const semSeen = new Set();
  if (Array.isArray(input.semesters)) {
    for (const raw of input.semesters.slice(0, 30)) {
      const name = cleanStr(raw, 30);
      if (name && !semSeen.has(name.toLowerCase())) {
        semSeen.add(name.toLowerCase());
        out.semesters.push(name);
      }
    }
  }
  for (const e of input.exams.slice(0, 12)) {
    if (!e || typeof e !== 'object') continue;
    const id = cleanStr(e.id, 30);
    const name = cleanStr(e.name, 50);
    const max = Number(e.max);
    if (id && name && Number.isFinite(max) && max > 0 && max <= 1000) out.exams.push({ id, name, max });
  }
  const ids = new Set();
  for (const st of input.students.slice(0, 500)) {
    if (!st || typeof st !== 'object') continue;
    const id = cleanStr(st.id, 60);
    const name = cleanStr(st.name, 80);
    const cls = cleanStr(st.cls, 30);
    if (!id || !name || !cls || ids.has(id)) continue;
    ids.add(id);
    const rollRaw = Number(st.roll);
    out.students.push({
      id,
      name,
      cls,
      roll: Number.isFinite(rollRaw) && rollRaw > 0 ? Math.floor(rollRaw) : 0,
      guardian: cleanStr(st.guardian, 80),
      phone: cleanStr(st.phone, 30),
    });
  }

  const ensureSem = (sem) => {
    if (!sem) return;
    if (!out.semesters.some((x) => x.toLowerCase() === sem.toLowerCase())) out.semesters.push(sem);
  };
  out.subjects.forEach((sub) => ensureSem(sub.sem));
  out.students.forEach((st) => ensureSem(st.cls));

  if (input.attendance && typeof input.attendance === 'object') {
    for (const [key, rec] of Object.entries(input.attendance)) {
      const parts = key.split('|');
      if (parts.length !== 2 || !parts[0] || !/^\d{4}-\d{2}-\d{2}$/.test(parts[1])) continue;
      if (!rec || typeof rec !== 'object') continue;
      const clean = {};
      for (const [sid, val] of Object.entries(rec)) {
        if (ids.has(sid) && (val === 'P' || val === 'A')) clean[sid] = val;
      }
      if (Object.keys(clean).length) out.attendance[key] = clean;
    }
  }

  const subjectIds = new Set(out.subjects.map((s) => s.id));
  const examIds = new Set(out.exams.map((e) => e.id));
  if (input.marks && typeof input.marks === 'object') {
    for (const [key, rec] of Object.entries(input.marks)) {
      const parts = key.split('|');
      if (parts.length !== 3 || !parts[0] || !subjectIds.has(parts[1]) || !examIds.has(parts[2])) continue;
      if (!rec || typeof rec !== 'object') continue;
      const clean = {};
      for (const [sid, val] of Object.entries(rec)) {
        const num = Number(val);
        if (ids.has(sid) && Number.isFinite(num) && num >= 0 && num <= 1000) clean[sid] = num;
      }
      if (Object.keys(clean).length) out.marks[key] = clean;
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null);
      } catch (err) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  try {
    rel = decodeURIComponent(rel);
  } catch (err) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'Content-Length': stat.size,
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

let state = null;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'attendance-portal', students: state.students.length });
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      return sendJson(res, 200, state);
    }

    if (pathname === '/api/state' && req.method === 'PUT') {
      const body = await readBody(req);
      const clean = normalizeState(body);
      if (!clean) return sendJson(res, 400, { error: 'Invalid state payload' });
      await storageSave(clean);
      state = clean;
      return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString() });
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
      const fresh = makeSeed();
      await storageSave(fresh);
      state = fresh;
      return sendJson(res, 200, state);
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Unknown API route' });
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    res.writeHead(405);
    res.end('Method not allowed');
  } catch (err) {
    console.error('Request error:', err.message);
    sendJson(res, 400, { error: err.message || 'Request failed' });
  }
});

async function start() {
  state = await storageLoad();
  server.listen(PORT, '0.0.0.0', () => {
    console.log('Attendance portal listening on http://0.0.0.0:' + PORT);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
