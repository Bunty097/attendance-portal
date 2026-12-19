'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 4173);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'portal.json');

// Optional free cloud database (Supabase). When these env vars are missing, data is stored in data/portal.json.
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_KEY || '').trim();
const SUPABASE_TABLE = (process.env.SUPABASE_TABLE || 'portal_state').trim();
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

// Authentication
const AUTH_SECRET = process.env.AUTH_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const DEFAULT_TEACHER_LOGIN = 'teacher@buit.ac.in';
const DEFAULT_TEACHER_PASSWORD = 'Teacher@123';
const DEFAULT_STUDENT_PASSWORD = 'Student@123';
const resetCodes = new Map(); // userId -> { code, expiresAt }

/* ------------------------------------------------------------------ */
/* Authentication helpers                                              */
/* ------------------------------------------------------------------ */

function hashPassword(password, salt) {
  const useSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), useSalt, 32, { N: 8192, r: 8, p: 1 }).toString('hex');
  return { salt: useSalt, passwordHash: hash };
}

function verifyPassword(password, user) {
  if (!user || !user.salt || !user.passwordHash) return false;
  try {
    const hash = crypto.scryptSync(String(password), user.salt, 32, { N: 8192, r: 8, p: 1 });
    const stored = Buffer.from(user.passwordHash, 'hex');
    return stored.length === hash.length && crypto.timingSafeEqual(stored, hash);
  } catch (err) {
    return false;
  }
}

function signToken(user) {
  const payload = { uid: user.id, role: user.role, pwv: user.pwVersion || 1, exp: Date.now() + TOKEN_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || typeof payload.uid !== 'string' || typeof payload.exp !== 'number') return null;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch (err) {
    return null;
  }
}

function authenticate(req) {
  const header = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m) return null;
  const payload = verifyToken(m[1].trim());
  if (!payload) return null;
  if (!state || !Array.isArray(state.users)) return null;
  const user = state.users.find((u) => u.id === payload.uid);
  if (!user) return null;
  if ((user.pwVersion || 1) !== (payload.pwv || 1)) return null;
  return user;
}

function publicUser(user) {
  return { id: user.id, role: user.role, name: user.name, loginId: user.loginId, studentId: user.studentId || null };
}

function publicState(st) {
  const copy = { ...st };
  delete copy.users;
  return copy;
}

function maskEmail(email) {
  const parts = String(email || '').split('@');
  if (parts.length !== 2) return 'registered contact';
  const name = parts[0];
  const masked = name.length <= 2 ? name.charAt(0) + '*' : name.charAt(0) + '***' + name.charAt(name.length - 1);
  return masked + '@' + parts[1];
}

function makeStudentLoginId(roll, cls, used) {
  const base = String(roll);
  if (!used.has(base.toLowerCase())) return base;
  const alt = base + '-' + String(cls || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!used.has(alt)) return alt;
  let n = 2;
  while (used.has((alt + '-' + n).toLowerCase())) n++;
  return alt + '-' + n;
}

// Makes sure every student has a login account and no orphan student accounts remain.
function ensureUsers(st) {
  if (!Array.isArray(st.users)) st.users = [];
  let changed = false;
  const users = st.users.filter((u) => u && typeof u === 'object' && u.id && u.loginId);

  let teacher = users.find((u) => u.role === 'teacher');
  if (!teacher) {
    const pw = hashPassword(DEFAULT_TEACHER_PASSWORD);
    teacher = {
      id: 'u-teacher',
      role: 'teacher',
      name: (st.school && st.school.teacherName) || 'Teacher',
      loginId: DEFAULT_TEACHER_LOGIN,
      passwordHash: pw.passwordHash,
      salt: pw.salt,
      pwVersion: 1,
    };
    users.push(teacher);
    changed = true;
  }

  const used = new Set(users.map((u) => String(u.loginId).toLowerCase()));
  const studentIds = new Set((st.students || []).map((s) => s.id));

  for (let i = users.length - 1; i >= 0; i--) {
    const u = users[i];
    if (u.role === 'student' && !studentIds.has(u.studentId)) {
      users.splice(i, 1);
      changed = true;
    }
  }

  for (const s of st.students || []) {
    let acc = users.find((u) => u.role === 'student' && u.studentId === s.id);
    if (!acc) {
      const loginId = makeStudentLoginId(s.roll, s.cls, used);
      used.add(loginId.toLowerCase());
      const pw = hashPassword(DEFAULT_STUDENT_PASSWORD);
      acc = {
        id: 'u-' + s.id,
        role: 'student',
        name: s.name,
        loginId,
        studentId: s.id,
        passwordHash: pw.passwordHash,
        salt: pw.salt,
        pwVersion: 1,
      };
      users.push(acc);
      changed = true;
    } else {
      if (acc.name !== s.name) {
        acc.name = s.name;
        changed = true;
      }
      if (/^\d+$/.test(acc.loginId) && acc.loginId !== String(s.roll)) {
        const newId = String(s.roll);
        if (!used.has(newId.toLowerCase())) {
          used.delete(acc.loginId.toLowerCase());
          used.add(newId.toLowerCase());
          acc.loginId = newId;
          changed = true;
        }
      }
    }
  }

  st.users = users;
  return changed;
}

// Safe summary for the login page (no personal data).
function publicInfo(st) {
  const today = new Date().toISOString().slice(0, 10);
  const classList = Array.isArray(st.semesters) ? st.semesters.slice() : [];
  const byClass = classList.map((cls) => {
    const sts = (st.students || []).filter((x) => x.cls === cls);
    const rec = (st.attendance || {})[cls + '|' + today] || {};
    let present = 0;
    let absent = 0;
    for (const x of sts) {
      const v = rec[x.id];
      if (v === 'P') present++;
      else if (v === 'A') absent++;
    }
    const marked = present + absent;
    return { cls, present, absent, marked, total: sts.length, pct: marked ? (present / marked) * 100 : null };
  });
  let present = 0;
  let absent = 0;
  byClass.forEach((c) => {
    present += c.present;
    absent += c.absent;
  });
  const marked = present + absent;
  return {
    school: st.school,
    studentsCount: (st.students || []).length,
    classCount: classList.length,
    subjectCount: (st.subjects || []).length,
    date: today,
    today: { present, absent, marked, pct: marked ? (present / marked) * 100 : null, byClass },
  };
}

// Student requests receive only their own record (plus class rank numbers).
function studentScopedState(st, user) {
  const base = {
    school: st.school,
    subjects: st.subjects,
    semesters: st.semesters,
    exams: st.exams,
    students: [],
    attendance: {},
    marks: {},
    studentRank: {},
  };
  const me = (st.students || []).find((s) => s.id === user.studentId);
  if (!me) return base;
  base.students = [me];
  for (const [key, rec] of Object.entries(st.attendance || {})) {
    if (rec && rec[me.id] != null) base.attendance[key] = { [me.id]: rec[me.id] };
  }
  for (const [key, rec] of Object.entries(st.marks || {})) {
    if (rec && rec[me.id] != null) base.marks[key] = { [me.id]: rec[me.id] };
  }
  const classSubjects = (st.subjects || []).filter((sub) => sub.sem === me.cls);
  for (const exam of st.exams || []) {
    const rows = [];
    for (const s of st.students || []) {
      if (s.cls !== me.cls) continue;
      let total = 0;
      let maxTotal = 0;
      for (const sub of classSubjects) {
        const rec = (st.marks || {})[me.cls + '|' + sub.id + '|' + exam.id] || {};
        const v = rec[s.id];
        if (v == null || !Number.isFinite(Number(v))) continue;
        total += Number(v);
        maxTotal += exam.max;
      }
      if (maxTotal > 0) rows.push({ id: s.id, pct: (total / maxTotal) * 100 });
    }
    rows.sort((a, b) => b.pct - a.pct);
    let lastPct = null;
    let lastRank = 0;
    let myRank = null;
    rows.forEach((row, idx) => {
      let rank;
      if (lastPct !== null && Math.abs(row.pct - lastPct) < 0.005) rank = lastRank;
      else {
        rank = idx + 1;
        lastRank = rank;
        lastPct = row.pct;
      }
      if (row.id === me.id) myRank = rank;
    });
    if (myRank != null) base.studentRank[exam.id] = { rank: myRank, total: rows.length };
  }
  return base;
}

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

  const seeded = {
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
    users: [],
  };
  ensureUsers(seeded);
  return seeded;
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
  let loaded;
  if (USE_SUPABASE) {
    try {
      loaded = await dbLoad();
      console.log('Storage: Supabase table ' + SUPABASE_TABLE);
    } catch (err) {
      console.error('Supabase load failed — serving a fresh seed in memory:', err.message);
      return makeSeed();
    }
  } else {
    console.log('Storage: local file ' + DATA_FILE);
    loaded = fileLoad();
  }
  if (ensureUsers(loaded)) {
    try {
      await storageSave(loaded);
    } catch (err) {
      console.error('Could not save login accounts:', err.message);
    }
  }
  return loaded;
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

    if (pathname === '/api/public' && req.method === 'GET') {
      return sendJson(res, 200, publicInfo(state));
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readBody(req);
      const loginId = String((body && body.loginId) || '').trim();
      const password = String((body && body.password) || '');
      if (!loginId || !password) return sendJson(res, 400, { error: 'Enter both ID and password.' });
      const user = (state.users || []).find((u) => String(u.loginId).toLowerCase() === loginId.toLowerCase());
      const ok = Boolean(user && verifyPassword(password, user));
      if (!ok) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return sendJson(res, 401, { error: 'Invalid ID or password.' });
      }
      return sendJson(res, 200, { token: signToken(user), user: publicUser(user) });
    }

    if (pathname === '/api/auth/forgot' && req.method === 'POST') {
      const body = await readBody(req);
      const loginId = String((body && body.loginId) || '').trim();
      if (!loginId) return sendJson(res, 400, { error: 'Enter your login ID.' });
      const user = (state.users || []).find((u) => String(u.loginId).toLowerCase() === loginId.toLowerCase());
      if (!user) return sendJson(res, 404, { error: 'No account found with this ID.' });
      const code = String(Math.floor(100000 + Math.random() * 900000));
      resetCodes.set(user.id, { code, expiresAt: Date.now() + 10 * 60 * 1000 });
      return sendJson(res, 200, {
        ok: true,
        name: user.name,
        role: user.role,
        loginId: user.loginId,
        hint: user.role === 'teacher' ? maskEmail(user.loginId) : 'Student account',
        demoCode: code,
      });
    }

    if (pathname === '/api/auth/reset' && req.method === 'POST') {
      const body = await readBody(req);
      const loginId = String((body && body.loginId) || '').trim();
      const code = String((body && body.code) || '').trim();
      const newPassword = String((body && body.newPassword) || '');
      if (!loginId || !code || !newPassword) return sendJson(res, 400, { error: 'Fill in all fields.' });
      if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
        return sendJson(res, 400, { error: 'Password must be at least 8 characters and include letters and numbers.' });
      }
      const user = (state.users || []).find((u) => String(u.loginId).toLowerCase() === loginId.toLowerCase());
      if (!user) return sendJson(res, 404, { error: 'No account found with this ID.' });
      const entry = resetCodes.get(user.id);
      if (!entry || entry.expiresAt < Date.now() || entry.code !== code) {
        return sendJson(res, 400, { error: 'Invalid or expired reset code.' });
      }
      const pw = hashPassword(newPassword);
      user.salt = pw.salt;
      user.passwordHash = pw.passwordHash;
      user.pwVersion = (user.pwVersion || 1) + 1;
      resetCodes.delete(user.id);
      await storageSave(state);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      const user = authenticate(req);
      if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });
      if (user.role === 'student') return sendJson(res, 200, studentScopedState(state, user));
      return sendJson(res, 200, publicState(state));
    }

    if (pathname === '/api/state' && req.method === 'PUT') {
      const user = authenticate(req);
      if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });
      if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Only teachers can make changes.' });
      const body = await readBody(req);
      const clean = normalizeState(body);
      if (!clean) return sendJson(res, 400, { error: 'Invalid state payload' });
      clean.users = state.users;
      ensureUsers(clean);
      await storageSave(clean);
      state = clean;
      return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString() });
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
      const user = authenticate(req);
      if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });
      if (user.role !== 'teacher') return sendJson(res, 403, { error: 'Only teachers can reset data.' });
      const fresh = makeSeed();
      await storageSave(fresh);
      state = fresh;
      return sendJson(res, 200, publicState(fresh));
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
});```

---

## 3. Frontend skeleton — `public/index.html`

Create `public/index.html` (inside the `public` folder) and paste:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#14261f" />
  <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate" />
  <meta http-equiv="Pragma" content="no-cache" />
  <meta http-equiv="Expires" content="0" />
  <title>BUIT, CSE — Attendance &amp; Marks Portal</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link
    href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
    rel="stylesheet"
  />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 32 32%27%3E%3Crect width=%2732%27 height=%2732%27 rx=%278%27 fill=%27%23d9822b%27/%3E%3Cpath d=%27M9 8h12a2 2 0 0 1 2 2v14H11a2 2 0 0 1-2-2V8z%27 fill=%27none%27 stroke=%27%2314261f%27 stroke-width=%272%27/%3E%3Cpath d=%27m13 14 2 2 4-4%27 fill=%27none%27 stroke=%27%2314261f%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E" />
  <link rel="stylesheet" href="styles.css?v=20261219d" />
</head>
<body>
  <div id="app">
    <div class="boot">Loading portal…</div>
  </div>
  <div id="modal-root"></div>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <script src="app.js?v=20261219d"></script>
</body>
</html>```

> Note: `styles.css` and `app.js` are loaded with a version query (`?v=20261219d`) to avoid browser cache problems. That's normal.

---

## 4. Frontend styling — `public/styles.css`

Create `public/styles.css` and paste:

```css
/* Saraswati Public School — Attendance & Marks Portal
   Design plan: notes/design-attendance-portal.md */

:root {
  --chalk: #f2f5f1;
  --sheet: #fcfdfb;
  --line: #d9e2dc;
  --line-strong: #c3d0c8;
  --pine: #14261f;
  --pine-2: #1e3a2f;
  --moss: #51655d;
  --moss-soft: #7a8c85;
  --marigold: #d9822b;
  --marigold-deep: #b5661a;
  --marigold-soft: #f7e7d2;
  --present: #1e7b55;
  --present-soft: #e1f0e8;
  --absent: #b3422f;
  --absent-soft: #f7e3df;
  --slate: #3d5a73;
  --slate-soft: #e3eaf1;

  --display: "Bricolage Grotesque", "Trebuchet MS", "Segoe UI", sans-serif;
  --body: "IBM Plex Sans", "Segoe UI", system-ui, -apple-system, sans-serif;

  --step--1: 0.875rem;
  --step-0: 1rem;
  --step-1: 1.125rem;
  --step-2: clamp(1.3rem, 1.18rem + 0.5vw, 1.6rem);
  --step-3: clamp(1.85rem, 1.5rem + 1.6vw, 2.6rem);
  --step-hero: clamp(3.2rem, 2.4rem + 3.6vw, 5rem);

  --radius: 14px;
  --radius-sm: 10px;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  background: var(--chalk);
  color: var(--pine);
  font: 400 var(--step-0) / 1.55 var(--body);
  min-height: 100vh;
}

h1,
h2,
h3 {
  font-family: var(--display);
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.08;
  margin: 0;
  text-wrap: balance;
}

p {
  margin: 0;
  max-width: 65ch;
  text-wrap: pretty;
}

button,
input,
select {
  font: inherit;
  color: inherit;
}

button {
  cursor: pointer;
}

a {
  color: var(--marigold-deep);
}

:focus-visible {
  outline: 3px solid var(--marigold);
  outline-offset: 2px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.num {
  font-variant-numeric: tabular-nums;
}

/* ---------- boot ---------- */

.boot {
  min-height: 100vh;
  display: grid;
  place-items: center;
  font-family: var(--display);
  font-size: var(--step-1);
  color: var(--moss);
}

/* ---------- buttons ---------- */

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  font-weight: 600;
  font-size: 0.95rem;
  line-height: 1;
  transition: background-color 0.15s ease, transform 0.15s var(--ease-out), border-color 0.15s ease;
  white-space: nowrap;
}

.btn:active:not(:disabled) {
  transform: translateY(1px);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--marigold);
  color: var(--pine);
}

.btn-primary:hover:not(:disabled) {
  background: #e28f3a;
}

.btn-dark {
  background: var(--pine);
  color: #f6f8f4;
}

.btn-dark:hover:not(:disabled) {
  background: var(--pine-2);
}

.btn-ghost {
  background: transparent;
  border-color: var(--line-strong);
  color: var(--pine);
}

.btn-ghost:hover:not(:disabled) {
  background: #e8eee9;
}

.btn-danger {
  background: transparent;
  border-color: #deb2a8;
  color: var(--absent);
}

.btn-danger:hover:not(:disabled) {
  background: var(--absent-soft);
}

.btn-sm {
  min-height: 36px;
  padding: 0 12px;
  font-size: 0.875rem;
}

.btn-block {
  width: 100%;
}

.icon-btn {
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--moss);
}

.icon-btn:hover {
  background: #e8eee9;
  color: var(--pine);
}

.icon-btn.danger:hover {
  background: var(--absent-soft);
  color: var(--absent);
}

.icon-btn svg {
  pointer-events: none;
}

.icon-btn:disabled {
  opacity: 0.32;
  cursor: not-allowed;
}

.icon-btn:disabled:hover {
  background: transparent;
  color: var(--moss);
}

/* ---------- fields ---------- */

.field {
  display: grid;
  gap: 6px;
}

.field > label {
  font-size: var(--step--1);
  font-weight: 600;
  color: var(--moss);
}

.field input,
.field select,
.select {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
  transition: border-color 0.15s ease;
}

.field input:focus,
.field select:focus,
.select:focus {
  border-color: var(--marigold);
  outline: none;
  box-shadow: 0 0 0 3px rgba(217, 130, 43, 0.22);
}

.hint {
  font-size: var(--step--1);
  color: var(--moss);
}

.form-error {
  font-size: var(--step--1);
  color: var(--absent);
  font-weight: 500;
  min-height: 1.2em;
}

/* ---------- login ---------- */

.login {
  min-height: 100vh;
  display: grid;
  grid-template-columns: 1.05fr 1fr;
}

.login-brand {
  background: var(--pine);
  color: #f4f7f2;
  padding: clamp(28px, 4vw, 56px);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 32px;
  position: relative;
  overflow: hidden;
}

.login-brand::after {
  content: "";
  position: absolute;
  inset: auto -20% -35% -10%;
  height: 60%;
  background: radial-gradient(closest-side, rgba(217, 130, 43, 0.16), transparent 70%);
  pointer-events: none;
}

.brand-top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.brand-mark {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--marigold);
  color: var(--pine);
  flex: none;
}

.brand-name {
  font-family: var(--display);
  font-weight: 700;
  font-size: 1.05rem;
  line-height: 1.2;
}

.brand-tag {
  font-size: 0.85rem;
  color: rgba(244, 247, 242, 0.66);
}

.brand-title {
  font-size: var(--step-3);
  color: #f7f9f5;
  max-width: 15ch;
}

.brand-sub {
  margin-top: 14px;
  color: rgba(244, 247, 242, 0.74);
  max-width: 44ch;
  font-size: 1.02rem;
}

.brand-live {
  position: relative;
  z-index: 1;
  border: 1px solid rgba(244, 247, 242, 0.18);
  border-radius: var(--radius);
  padding: 18px 20px;
  background: rgba(255, 255, 255, 0.04);
  display: grid;
  gap: 14px;
  max-width: 460px;
}

.brand-live h2 {
  font-size: 0.95rem;
  font-weight: 600;
  letter-spacing: 0;
  font-family: var(--body);
  color: rgba(244, 247, 242, 0.7);
}

.live-row {
  display: grid;
  grid-template-columns: 132px 1fr auto;
  align-items: center;
  gap: 12px;
  font-size: 0.9rem;
}

.live-row strong {
  font-variant-numeric: tabular-nums;
}

.live-track {
  height: 6px;
  border-radius: 99px;
  background: rgba(244, 247, 242, 0.16);
  overflow: hidden;
}

.live-fill {
  height: 100%;
  border-radius: 99px;
  background: var(--marigold);
}

.login-panel {
  display: grid;
  place-items: center;
  padding: clamp(24px, 4vw, 56px);
}

.login-card {
  width: 100%;
  max-width: 420px;
  display: grid;
  gap: 20px;
}

.login-card h1 {
  font-size: var(--step-2);
}

.login-card .lede {
  color: var(--moss);
  font-size: 0.98rem;
}

.login-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 4px;
  background: #e6ece8;
  border-radius: 12px;
  gap: 4px;
}

.login-tab {
  min-height: 44px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font-weight: 600;
  color: var(--moss);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.login-tab.is-active {
  background: var(--sheet);
  color: var(--pine);
  box-shadow: 0 1px 2px rgba(20, 38, 31, 0.12);
}

.login-form {
  display: grid;
  gap: 14px;
}

.login-foot {
  border-top: 1px solid var(--line);
  padding-top: 16px;
  font-size: var(--step--1);
  color: var(--moss);
  display: grid;
  gap: 6px;
}

/* ---------- auth extras ---------- */

.brand-points {
  list-style: none;
  padding: 0;
  margin: 20px 0 0;
  display: grid;
  gap: 10px;
  color: rgba(244, 247, 242, 0.8);
  font-size: 0.95rem;
}

.brand-points li {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-points svg {
  color: var(--marigold);
  flex: none;
}

.pw-wrap {
  position: relative;
}

.pw-wrap input {
  padding-right: 52px;
}

.pw-eye {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--moss);
}

.pw-eye:hover {
  background: #e8eee9;
  color: var(--pine);
}

.auth-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: -2px;
}

.checkbox {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.9rem;
  color: var(--moss);
  cursor: pointer;
  min-height: 36px;
}

.checkbox input {
  width: 16px;
  height: 16px;
  accent-color: var(--marigold);
}

.link-btn {
  border: 0;
  background: transparent;
  color: var(--marigold-deep);
  font-weight: 600;
  font-size: 0.9rem;
  padding: 6px 2px;
  min-height: 36px;
}

.link-btn:hover {
  text-decoration: underline;
}

.link-btn.back-btn {
  justify-self: start;
  color: var(--moss);
  font-weight: 500;
}

.auth-alert {
  display: none;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 0.88rem;
  font-weight: 500;
  line-height: 1.4;
}

.auth-alert:empty {
  display: none;
}

.auth-alert.is-error {
  display: block;
  background: var(--absent-soft);
  color: var(--absent);
}

.auth-alert.is-ok {
  display: block;
  background: var(--present-soft);
  color: var(--present);
}

.login-card-narrow {
  max-width: 400px;
}

.reset-info {
  border: 1px solid var(--line);
  background: #edf2ee;
  border-radius: 12px;
  padding: 14px 16px;
  display: grid;
  gap: 4px;
}

.reset-info-title {
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--moss);
}

.reset-code {
  font-family: var(--display);
  font-size: 2rem;
  font-weight: 700;
  letter-spacing: 0.28em;
  color: var(--pine);
  font-variant-numeric: tabular-nums;
}

.auth-success {
  display: grid;
  gap: 10px;
  justify-items: start;
}

.success-mark {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--present-soft);
  color: var(--present);
}

.login-foot span {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.login-foot svg {
  flex: none;
  margin-top: 3px;
}

.login-card.shake {
  animation: auth-shake 0.4s ease;
}

@keyframes auth-shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-6px); }
  40% { transform: translateX(6px); }
  60% { transform: translateX(-4px); }
  80% { transform: translateX(4px); }
}

@media (prefers-reduced-motion: reduce) {
  .login-card.shake {
    animation: none;
  }
}

@media (max-width: 900px) {
  .brand-points {
    display: none;
  }
}

/* ---------- app shell ---------- */

.app-shell {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  min-height: 100vh;
}

.sidebar {
  background: var(--pine);
  color: #f4f7f2;
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  gap: 26px;
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
}

.side-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 6px;
}

.side-mark {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 11px;
  background: var(--marigold);
  color: var(--pine);
  flex: none;
}

.side-name {
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.95rem;
  line-height: 1.18;
  overflow-wrap: anywhere;
}

.side-tag {
  font-size: 0.78rem;
  color: rgba(244, 247, 242, 0.62);
  margin-top: 2px;
}

.session-pill {
  margin: 0 6px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 99px;
  border: 1px solid rgba(244, 247, 242, 0.2);
  font-size: 0.78rem;
  color: rgba(244, 247, 242, 0.78);
  width: fit-content;
}

.side-nav {
  display: grid;
  gap: 4px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: rgba(244, 247, 242, 0.74);
  font-weight: 500;
  font-size: 0.95rem;
  text-align: left;
  width: 100%;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.nav-item:hover {
  background: rgba(244, 247, 242, 0.08);
  color: #fff;
}

.nav-item.is-active {
  background: var(--marigold);
  color: var(--pine);
  font-weight: 600;
}

.nav-item svg {
  flex: none;
}

.side-foot {
  margin-top: auto;
  display: grid;
  gap: 10px;
  border-top: 1px solid rgba(244, 247, 242, 0.14);
  padding-top: 16px;
}

.user-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 6px;
}

.user-chip .who {
  min-width: 0;
}

.user-chip .who strong {
  display: block;
  font-size: 0.9rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-chip .who span {
  font-size: 0.78rem;
  color: rgba(244, 247, 242, 0.62);
}

.side-link {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: rgba(244, 247, 242, 0.7);
  font-size: 0.86rem;
  text-align: left;
}

.side-link:hover {
  background: rgba(244, 247, 242, 0.08);
  color: #fff;
}

.avatar {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.82rem;
  flex: none;
  background: var(--slate-soft);
  color: var(--slate);
}

.avatar-a { background: #f7e7d2; color: #8a5212; }
.avatar-b { background: #e1f0e8; color: #1b6a49; }
.avatar-c { background: #e3eaf1; color: #34536c; }
.avatar-d { background: #f7e3df; color: #94392a; }
.avatar-e { background: #ece7f5; color: #5a4680; }
.avatar-f { background: #e9efe0; color: #4c6330; }

.avatar-sm {
  width: 32px;
  height: 32px;
  font-size: 0.72rem;
}

.mobile-top {
  display: none;
}

.tabbar {
  display: none;
}

.main {
  min-width: 0;
  padding: clamp(20px, 3vw, 40px);
}

.main-inner {
  max-width: 1180px;
  margin: 0 auto;
  display: grid;
  gap: 20px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.page-head h1 {
  font-size: var(--step-3);
}

.page-sub {
  color: var(--moss);
  margin-top: 6px;
  font-size: 0.98rem;
}

.page-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

/* ---------- sheets ---------- */

.sheet {
  background: var(--sheet);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: clamp(16px, 2vw, 24px);
  min-width: 0;
}

.sheet-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.sheet-head h2 {
  font-size: var(--step-2);
}

.sheet-head .sheet-note {
  font-size: var(--step--1);
  color: var(--moss);
}

/* ---------- dashboard hero ---------- */

.hero-register {
  background: var(--pine);
  color: #f4f7f2;
  border-radius: 18px;
  padding: clamp(20px, 2.6vw, 30px);
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 24px;
  align-items: center;
}

.hero-label {
  font-size: 0.9rem;
  color: rgba(244, 247, 242, 0.7);
  font-weight: 500;
}

.hero-figure {
  font-family: var(--display);
  font-weight: 700;
  font-size: var(--step-hero);
  line-height: 0.95;
  letter-spacing: -0.03em;
  color: #f7f9f5;
  margin: 6px 0 8px;
  font-variant-numeric: tabular-nums;
}

.hero-figure small {
  font-size: 0.32em;
  font-weight: 600;
  letter-spacing: 0;
  color: rgba(244, 247, 242, 0.7);
  margin-left: 4px;
}

.hero-sub {
  color: rgba(244, 247, 242, 0.72);
  font-size: 0.93rem;
}

.hero-cta {
  margin-top: 16px;
}

.hero-classes {
  display: grid;
  gap: 12px;
}

.hero-class {
  display: grid;
  grid-template-columns: minmax(98px, auto) 1fr auto;
  align-items: center;
  gap: 12px;
  width: 100%;
  border: 1px solid rgba(244, 247, 242, 0.16);
  background: rgba(255, 255, 255, 0.04);
  border-radius: 12px;
  padding: 10px 12px;
  color: inherit;
  text-align: left;
  min-height: 44px;
}

.hero-class:hover {
  background: rgba(255, 255, 255, 0.09);
}

.hero-class strong {
  font-size: 0.92rem;
  font-variant-numeric: tabular-nums;
}

.hero-class .hc-name {
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.88rem;
  white-space: nowrap;
}

.hero-class .hc-sub {
  display: block;
  font-size: 0.78rem;
  color: rgba(244, 247, 242, 0.62);
}

.hero-track {
  height: 6px;
  border-radius: 99px;
  background: rgba(244, 247, 242, 0.16);
  overflow: hidden;
  margin-top: 5px;
}

.hero-fill {
  height: 100%;
  background: var(--marigold);
  border-radius: 99px;
}

/* ---------- stat strip ---------- */

.stat-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  background: var(--sheet);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
}

.stat {
  padding: 18px 20px;
  display: grid;
  gap: 4px;
  align-content: start;
  min-width: 0;
}

.stat + .stat {
  border-left: 1px solid var(--line);
}

.stat-label {
  font-size: 0.85rem;
  color: var(--moss);
  font-weight: 500;
}

.stat-value {
  font-family: var(--display);
  font-weight: 700;
  font-size: clamp(1.5rem, 1.2rem + 1vw, 2.1rem);
  line-height: 1.1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.stat-sub {
  font-size: 0.82rem;
  color: var(--moss);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- grid & bars ---------- */

.two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  align-items: start;
}

.bars {
  display: grid;
  gap: 12px;
}

.bar-row {
  display: grid;
  grid-template-columns: minmax(96px, 152px) 1fr 52px;
  align-items: center;
  gap: 12px;
  font-size: 0.9rem;
}

.bar-label {
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-track {
  height: 9px;
  background: #e6ece8;
  border-radius: 99px;
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 99px;
  background: var(--slate);
}

.bar-fill.accent {
  background: var(--marigold);
}

.bar-fill.low {
  background: var(--absent);
}

.bar-val {
  text-align: right;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.list-rows {
  display: grid;
}

.list-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--line);
}

.list-row:first-child {
  border-top: 0;
  padding-top: 2px;
}

.list-main {
  min-width: 0;
  flex: 1;
}

.list-title {
  font-weight: 600;
  font-size: 0.95rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.list-sub {
  font-size: 0.82rem;
  color: var(--moss);
}

.rank-no {
  width: 26px;
  text-align: center;
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.9rem;
  color: var(--moss);
  flex: none;
}

/* ---------- badges ---------- */

.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 99px;
  font-size: 0.78rem;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.badge-present,
.badge-good {
  background: var(--present-soft);
  color: var(--present);
}

.badge-absent,
.badge-low {
  background: var(--absent-soft);
  color: var(--absent);
}

.badge-warn {
  background: var(--marigold-soft);
  color: var(--marigold-deep);
}

.badge-neutral {
  background: #e6ece8;
  color: var(--moss);
}

/* ---------- toolbar & tables ---------- */

.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.search-wrap {
  position: relative;
  flex: 1 1 220px;
  min-width: 200px;
}

.search-wrap svg {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--moss-soft);
  pointer-events: none;
}

.search-input {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px 8px 40px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
}

.search-input:focus {
  border-color: var(--marigold);
  outline: none;
  box-shadow: 0 0 0 3px rgba(217, 130, 43, 0.22);
}

.toolbar .select {
  width: auto;
  min-width: 150px;
  flex: 0 1 auto;
}

.count-note {
  font-size: var(--step--1);
  color: var(--moss);
  margin-left: auto;
  white-space: nowrap;
}

.table-wrap {
  overflow-x: auto;
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.94rem;
}

.table th {
  text-align: left;
  font-weight: 600;
  font-size: 0.82rem;
  color: var(--moss);
  padding: 8px 10px;
  border-bottom: 1px solid var(--line-strong);
  white-space: nowrap;
}

.table td {
  padding: 10px;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}

.table tbody tr:last-child td {
  border-bottom: 0;
}

.table .num,
.table th.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.cell-student {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.cell-student strong {
  display: block;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cell-student small {
  display: block;
  color: var(--moss);
  font-size: 0.8rem;
}

.row-actions {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
}

.cell-mobile {
  display: none;
}

.mobile-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 0.82rem;
  color: var(--moss);
}

.mobile-chips b {
  color: var(--pine);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* ---------- controls row ---------- */

.controls-row {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  flex-wrap: wrap;
}

.controls-row .field {
  flex: 0 1 250px;
  min-width: 150px;
}

.controls-row .field.field-narrow {
  flex: 0 1 170px;
}

.controls-row .field.field-wide {
  flex: 1 1 300px;
}

.controls-row .field.field-date {
  flex: 0 1 190px;
}

/* ---------- attendance roll call ---------- */

.att-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.att-top h2 {
  font-size: var(--step-2);
}

.att-sub {
  color: var(--moss);
  font-size: 0.9rem;
  margin-top: 4px;
}

.att-stamp {
  text-align: right;
  display: grid;
  gap: 2px;
}

.att-stamp .stamp-figure {
  font-family: var(--display);
  font-weight: 700;
  font-size: clamp(2rem, 1.6rem + 2vw, 2.8rem);
  line-height: 1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.att-stamp .stamp-sub {
  font-size: 0.85rem;
  color: var(--moss);
}

.att-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.att-actions .spacer {
  flex: 1;
}

.roll-list {
  display: grid;
  gap: 8px;
}

.roll-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #fff;
  transition: background-color 0.2s ease, border-color 0.2s ease;
}

.roll-row.is-present {
  background: #f1f8f4;
  border-color: #c4e0d2;
}

.roll-row.is-absent {
  background: #fbf1ee;
  border-color: #ecc9c1;
}

.roll-no {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: #eef2ee;
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.9rem;
  font-variant-numeric: tabular-nums;
}

.roll-name {
  font-weight: 600;
  font-size: 0.97rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.roll-sub {
  font-size: 0.8rem;
  color: var(--moss);
}

.pa-toggle {
  display: inline-grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 12px;
  background: #e9eeea;
}

.pa-btn {
  min-width: 58px;
  height: 40px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font-weight: 700;
  font-size: 0.9rem;
  color: var(--moss);
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.15s var(--ease-out);
}

.pa-btn:active {
  transform: scale(0.96);
}

.pa-btn.is-p {
  background: var(--present);
  color: #fff;
}

.pa-btn.is-a {
  background: var(--absent);
  color: #fff;
}

.save-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.save-note {
  font-size: 0.88rem;
  color: var(--moss);
  flex: 1;
  min-width: 160px;
}

.save-note.is-warn {
  color: var(--absent);
}

.inline-form {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.inline-form input {
  flex: 1 1 200px;
  min-width: 160px;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
}

.inline-form input:focus {
  border-color: var(--marigold);
  outline: none;
  box-shadow: 0 0 0 3px rgba(217, 130, 43, 0.22);
}

.sem-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 24px;
}

.sem-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-top: 1px solid var(--line);
  min-height: 52px;
}

.sem-name {
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.95rem;
  min-width: 104px;
  white-space: nowrap;
}

.sem-meta {
  flex: 1;
  min-width: 0;
  font-size: 0.82rem;
  color: var(--moss);
}

@media (max-width: 640px) {
  .sem-list {
    grid-template-columns: 1fr;
  }
}

/* ---------- marks ---------- */

.marks-input {
  width: 92px;
  min-height: 40px;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: #fff;
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

.marks-input:focus {
  border-color: var(--marigold);
  outline: none;
  box-shadow: 0 0 0 3px rgba(217, 130, 43, 0.22);
}

.marks-input.is-invalid {
  border-color: var(--absent);
  background: var(--absent-soft);
}

.marks-max {
  color: var(--moss);
  font-size: 0.85rem;
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

.summary-strip {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  align-items: center;
  padding: 12px 16px;
  border-radius: 12px;
  background: #edf2ee;
  font-size: 0.9rem;
  margin-bottom: 14px;
}

.summary-strip b {
  font-family: var(--display);
  font-size: 1.15rem;
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

.summary-strip span {
  color: var(--moss);
}

/* ---------- results ---------- */

.result-rank {
  display: inline-grid;
  place-items: center;
  min-width: 28px;
  height: 28px;
  padding: 0 6px;
  border-radius: 8px;
  background: #eef2ee;
  font-family: var(--display);
  font-weight: 700;
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
}

.result-rank.is-top {
  background: var(--marigold-soft);
  color: var(--marigold-deep);
}

/* ---------- student view ---------- */

.student-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.student-top {
  background: var(--pine);
  color: #f4f7f2;
  padding: 14px clamp(16px, 3vw, 32px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.student-top .brand-top {
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.student-top .brand-text {
  min-width: 0;
}

.student-top .brand-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.student-top .brand-tag {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.student-top .brand-mark {
  width: 36px;
  height: 36px;
  border-radius: 10px;
}

.student-top .brand-tag {
  color: rgba(244, 247, 242, 0.62);
}

.student-user {
  display: flex;
  align-items: center;
  gap: 10px;
}

.student-user .who {
  text-align: right;
  line-height: 1.25;
}

.student-user .who strong {
  display: block;
  font-size: 0.9rem;
}

.student-user .who span {
  font-size: 0.78rem;
  color: rgba(244, 247, 242, 0.64);
}

.student-top .icon-btn,
.student-top .btn-ghost {
  color: rgba(244, 247, 242, 0.85);
  border-color: rgba(244, 247, 242, 0.25);
}

.student-top .icon-btn:hover {
  background: rgba(244, 247, 242, 0.12);
  color: #fff;
}

.student-main {
  flex: 1;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  padding: clamp(20px, 3vw, 36px);
  display: grid;
  gap: 20px;
  align-content: start;
}

.att-sheet {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 24px;
  align-items: center;
}

.donut-wrap {
  position: relative;
  width: 140px;
  height: 140px;
  flex: none;
}

.donut {
  width: 140px;
  height: 140px;
  transform: rotate(-90deg);
}

.donut-bg {
  fill: none;
  stroke: #e6ece8;
  stroke-width: 12;
}

.donut-fill {
  fill: none;
  stroke: var(--present);
  stroke-width: 12;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.6s var(--ease-out);
}

.donut-fill.is-low {
  stroke: var(--absent);
}

.donut-fill.is-warn {
  stroke: var(--marigold);
}

.donut-center {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 2px;
}

.donut-center strong {
  font-family: var(--display);
  font-size: 1.9rem;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.donut-center span {
  font-size: 0.75rem;
  color: var(--moss);
}

.att-facts {
  display: grid;
  gap: 10px;
}

.att-facts .pills {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.att-note {
  font-size: 0.9rem;
  color: var(--moss);
}

.att-log {
  display: grid;
  gap: 4px;
  max-height: 320px;
  overflow-y: auto;
}

.att-log-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 4px;
  border-top: 1px solid var(--line);
  font-size: 0.9rem;
}

.att-log-row:first-child {
  border-top: 0;
}

.result-total {
  display: flex;
  gap: 28px;
  flex-wrap: wrap;
  padding: 14px 16px;
  border-radius: 12px;
  background: #edf2ee;
  margin-top: 14px;
  font-size: 0.9rem;
}

.result-total span {
  color: var(--moss);
}

.result-total b {
  font-family: var(--display);
  font-size: 1.2rem;
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

/* ---------- empty ---------- */

.empty {
  padding: 28px 16px;
  text-align: center;
  display: grid;
  gap: 8px;
  justify-items: center;
}

.empty h3 {
  font-size: 1.1rem;
}

.empty p {
  color: var(--moss);
  font-size: 0.92rem;
  max-width: 40ch;
}

/* ---------- modal ---------- */

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(20, 38, 31, 0.5);
  display: grid;
  place-items: center;
  padding: 16px;
  z-index: 50;
  animation: fade-in 0.18s ease;
}

.modal {
  background: var(--sheet);
  border-radius: 16px;
  width: 100%;
  max-width: 460px;
  padding: 22px;
  display: grid;
  gap: 16px;
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  animation: pop-in 0.24s var(--ease-out);
}

.modal h2 {
  font-size: 1.35rem;
}

.modal p {
  color: var(--moss);
  font-size: 0.94rem;
}

.modal-form {
  display: grid;
  gap: 12px;
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  flex-wrap: wrap;
}

@keyframes fade-in {
  from { opacity: 0; }
}

@keyframes pop-in {
  from { opacity: 0; transform: scale(0.96) translateY(8px); }
}

/* ---------- toast ---------- */

.toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translate(-50%, 16px);
  background: var(--pine);
  color: #f4f7f2;
  padding: 11px 18px;
  border-radius: 99px;
  font-size: 0.9rem;
  font-weight: 500;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease, transform 0.2s var(--ease-out);
  z-index: 80;
  max-width: calc(100vw - 32px);
  text-align: center;
}

.toast.is-show {
  opacity: 1;
  transform: translate(-50%, 0);
}

.toast.is-error {
  background: var(--absent);
}

/* ---------- reveal motion ---------- */

.reveal {
  animation: reveal 0.65s var(--ease-out) backwards;
  animation-delay: calc(var(--i, 0) * 60ms);
}

@keyframes reveal {
  from {
    opacity: 0;
    transform: translateY(14px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reveal,
  .modal,
  .modal-backdrop {
    animation: none;
  }
  .donut-fill,
  .btn,
  .pa-btn {
    transition: none;
  }
}

/* ---------- responsive ---------- */

@media (max-width: 1024px) {
  .stat-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .stat:nth-child(3) {
    border-left: 0;
  }
  .stat:nth-child(n + 3) {
    border-top: 1px solid var(--line);
  }
}

@media (max-width: 900px) {
  .login {
    grid-template-columns: 1fr;
  }
  .login-brand {
    padding: 24px 20px;
    gap: 18px;
  }
  .brand-title {
    font-size: clamp(1.6rem, 1.3rem + 2vw, 2.2rem);
    max-width: 22ch;
  }
  .brand-live {
    display: none;
  }
  .login-panel {
    padding: 24px 20px 40px;
    place-items: start center;
  }

  .app-shell {
    grid-template-columns: 1fr;
  }
  .sidebar {
    display: none;
  }
  .mobile-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: var(--pine);
    color: #f4f7f2;
    position: sticky;
    top: 0;
    z-index: 30;
    min-width: 0;
    max-width: 100vw;
    overflow: hidden;
  }
  .mobile-top .brand-top {
    gap: 10px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }
  .mobile-top .brand-top > div {
    flex: 1 1 auto;
    min-width: 0;
  }

  .mobile-top .brand-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mobile-top .brand-mark {
    width: 34px;
    height: 34px;
    border-radius: 9px;
  }
  .mobile-top .brand-name {
    font-size: 0.95rem;
    white-space: nowrap;
  }
  .mobile-top .icon-btn {
    color: rgba(244, 247, 242, 0.85);
  }
  .mobile-top .icon-btn:hover {
    background: rgba(244, 247, 242, 0.12);
    color: #fff;
  }
  .main {
    padding: 18px 14px 96px;
  }
  .tabbar {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    background: var(--sheet);
    border-top: 1px solid var(--line);
    z-index: 40;
    padding: 6px 2px calc(6px + env(safe-area-inset-bottom, 0px));
  }
  .tab-item {
    display: grid;
    justify-items: center;
    align-content: center;
    gap: 2px;
    border: 0;
    background: transparent;
    color: var(--moss);
    font-size: 0.6rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    padding: 6px 1px;
    min-height: 52px;
    border-radius: 10px;
    min-width: 0;
  }
  .tab-item.is-active {
    color: var(--marigold-deep);
    background: var(--marigold-soft);
  }

  .hero-register {
    grid-template-columns: 1fr;
    gap: 18px;
  }
  .two-col {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 768px) {
  .table--cards thead {
    display: none;
  }
  .table--cards,
  .table--cards tbody,
  .table--cards tr,
  .table--cards td {
    display: block;
    width: 100%;
  }
  .table--cards tr {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 6px 12px;
    margin-bottom: 10px;
    background: #fff;
  }
  .table--cards td {
    border-bottom: 0;
    padding: 6px 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    text-align: right;
  }
  .table--cards td::before {
    content: attr(data-label);
    flex: none;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--moss);
    text-align: left;
  }
  .table--cards td.cell-student {
    justify-content: flex-start;
    text-align: left;
    gap: 10px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 4px;
  }
  .table--cards td.cell-student::before {
    display: none;
  }
  .table--cards td.row-actions-cell {
    justify-content: flex-end;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    margin-top: 4px;
  }
  .table--cards td.row-actions-cell::before {
    display: none;
  }
  .table--cards td.cell-mobile {
    display: block;
    text-align: left;
  }
  .table--cards td.cell-mobile::before {
    display: none;
  }
  .table--cards td.subj-desktop,
  .table--cards th.subj-desktop {
    display: none;
  }
  .table .num {
    text-align: right;
  }
  .result-rank.is-top {
    background: var(--marigold-soft);
  }
}

@media (max-width: 560px) {
  .form-row {
    grid-template-columns: 1fr;
  }
  .att-sheet {
    grid-template-columns: 1fr;
    justify-items: start;
  }
  .hero-figure {
    font-size: clamp(2.8rem, 2rem + 8vw, 4rem);
  }
  .att-stamp {
    text-align: left;
  }
  .controls-row .field,
  .controls-row .field.field-narrow,
  .controls-row .field.field-date {
    flex: 1 1 100%;
  }
  .roll-row {
    grid-template-columns: 34px minmax(0, 1fr) auto;
    gap: 8px;
    padding: 8px;
  }
  .pa-btn {
    min-width: 46px;
    height: 40px;
  }
  .cell-mobile-hide {
    display: none !important;
  }
  .student-top .brand-text {
    display: none;
  }
  .page-head {
    align-items: flex-start;
  }
}```

---

## 5. Frontend logic — `public/app.js`

Create `public/app.js` and paste:

```js
'use strict';

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

const $ = (sel, root = document) => root.querySelector(sel);

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

const ICON_PATHS = {
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/><path d="m9 9.5 2 2 4-4"/>',
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  students: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  attendance: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
  marks: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  results: '<circle cx="12" cy="8" r="6"/><path d="M15.5 13 17 22l-5-3-5 3 1.5-9"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  setup: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
};

function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}

function avatarClass(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 'avatar-' + ['a', 'b', 'c', 'd', 'e', 'f'][h % 6];
}

function uid(prefix) {
  return prefix + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
}

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

function fmtDate(iso, withWeekday = true) {
  const d = new Date(iso + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', {
    weekday: withWeekday ? 'short' : undefined,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function fmtDateShort(iso) {
  const d = new Date(iso + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function pctText(p) {
  if (p == null || !Number.isFinite(p)) return '—';
  return (Math.round(p * 10) / 10).toFixed(1).replace(/\.0$/, '') + '%';
}

function fmtMarks(v) {
  const n = Math.round(Number(v) * 100) / 100;
  return String(n);
}

function clampPct(p) {
  return Math.max(0, Math.min(100, p));
}

const DEFAULT_SEMESTERS = ['1st Semester', '2nd Semester', '3rd Semester', '4th Semester', '5th Semester', '6th Semester', '7th Semester', '8th Semester'];

/* ------------------------------------------------------------------ */
/* API                                                                 */
/* ------------------------------------------------------------------ */

const API = {
  async request(path, options) {
    const res = await fetch(path, options);
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (!res.ok) {
      const error = new Error((data && data.error) || 'Request failed. Please try again.');
      error.status = res.status;
      throw error;
    }
    return data;
  },
  async getPublic() {
    return API.request('api/public', { cache: 'no-store' });
  },
  async getState() {
    return API.request('api/state', { cache: 'no-store', headers: authHeaders() });
  },
  async saveState(st) {
    return API.request('api/state', {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(st),
    });
  },
  async reset() {
    return API.request('api/reset', { method: 'POST', headers: authHeaders() });
  },
  async login(loginId, password) {
    return API.request('api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId, password }),
    });
  },
  async forgot(loginId) {
    return API.request('api/auth/forgot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId }),
    });
  },
  async resetPassword(loginId, code, newPassword) {
    return API.request('api/auth/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId, code, newPassword }),
    });
  },
};

/* ------------------------------------------------------------------ */
/* App state                                                           */
/* ------------------------------------------------------------------ */

const SESSION_KEY = 'sap_session_v5';
let memorySession = null;

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : memorySession;
  } catch (err) {
    return memorySession;
  }
}

function writeSession(s, remember) {
  memorySession = s;
  try {
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    if (s) {
      const store = remember === false ? sessionStorage : localStorage;
      store.setItem(SESSION_KEY, JSON.stringify(s));
    }
  } catch (err) {
    /* storage blocked (e.g. sandboxed preview) — memory session still works */
  }
}

function authHeaders(extra) {
  const headers = Object.assign({}, extra || {});
  if (session && session.token) headers.Authorization = 'Bearer ' + session.token;
  return headers;
}

let state = null;
let session = null;
let publicInfo = null;
let view = 'dashboard';
let modal = null;
let toastTimer = null;

const viewState = {
  auth: { screen: 'login', loginId: '', resetInfo: null, notice: '' },
  students: { search: '', cls: 'all' },
  att: { cls: null, date: null },
  marks: { cls: null, subjectId: null, examId: null },
  results: { cls: null, examId: null },
  manage: { sem: 'all' },
  studentView: { examId: null },
};

let attCtx = { key: null, saved: {}, draft: {} };
let marksCtx = { key: null, saved: {}, draft: {} };

const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'students', label: 'Students', icon: 'students' },
  { id: 'attendance', label: 'Attendance', icon: 'attendance' },
  { id: 'marks', label: 'Marks', icon: 'marks' },
  { id: 'results', label: 'Results', icon: 'results' },
  { id: 'manage', label: 'Setup', icon: 'setup' },
];

/* ------------------------------------------------------------------ */
/* Data helpers                                                        */
/* ------------------------------------------------------------------ */

function semesterOptions() {
  const list = Array.isArray(state.semesters) && state.semesters.length ? state.semesters.slice() : DEFAULT_SEMESTERS.slice();
  return list.sort((a, b) => {
    const ia = DEFAULT_SEMESTERS.indexOf(a);
    const ib = DEFAULT_SEMESTERS.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
}

function classes() {
  return semesterOptions();
}

function defaultClass() {
  const list = classes();
  return list.find((c) => studentsOf(c).length > 0) || list.find((c) => subjectsOf(c).length > 0) || list[0];
}

function studentsOf(cls) {
  return state.students
    .filter((s) => s.cls === cls)
    .sort((a, b) => a.roll - b.roll || a.name.localeCompare(b.name));
}

function studentById(id) {
  return state.students.find((s) => s.id === id);
}

function subjectsOf(cls) {
  return state.subjects.filter((s) => s.sem === cls);
}

function attKey(cls, date) {
  return cls + '|' + date;
}

function marksKey(cls, subjectId, examId) {
  return cls + '|' + subjectId + '|' + examId;
}

function examById(id) {
  return state.exams.find((e) => e.id === id) || null;
}

function subjectById(id) {
  return state.subjects.find((s) => s.id === id) || null;
}

function marksFor(cls, subjectId, examId) {
  return state.marks[marksKey(cls, subjectId, examId)] || {};
}

function studentAttendance(studentId) {
  let present = 0;
  let absent = 0;
  for (const rec of Object.values(state.attendance)) {
    const v = rec[studentId];
    if (v === 'P') present++;
    else if (v === 'A') absent++;
  }
  const total = present + absent;
  return { present, absent, total, pct: total ? (present / total) * 100 : null };
}

function attendanceLog(studentId) {
  const rows = [];
  for (const [key, rec] of Object.entries(state.attendance)) {
    const v = rec[studentId];
    if (v === 'P' || v === 'A') {
      const parts = key.split('|');
      rows.push({ date: parts[1], status: v });
    }
  }
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return rows;
}

function classAttendance(cls) {
  let present = 0;
  let absent = 0;
  const prefix = cls + '|';
  for (const [key, rec] of Object.entries(state.attendance)) {
    if (!key.startsWith(prefix)) continue;
    for (const v of Object.values(rec)) {
      if (v === 'P') present++;
      else if (v === 'A') absent++;
    }
  }
  const total = present + absent;
  return { present, absent, total, pct: total ? (present / total) * 100 : null };
}

function schoolAttendance() {
  let present = 0;
  let absent = 0;
  for (const rec of Object.values(state.attendance)) {
    for (const v of Object.values(rec)) {
      if (v === 'P') present++;
      else if (v === 'A') absent++;
    }
  }
  const total = present + absent;
  return { present, absent, total, pct: total ? (present / total) * 100 : null };
}

function todaySummary() {
  const t = todayISO();
  const byClass = classes().map((cls) => {
    const sts = studentsOf(cls);
    const rec = state.attendance[attKey(cls, t)] || {};
    let present = 0;
    let absent = 0;
    for (const s of sts) {
      const v = rec[s.id];
      if (v === 'P') present++;
      else if (v === 'A') absent++;
    }
    const marked = present + absent;
    return { cls, present, absent, marked, total: sts.length, pct: marked ? (present / marked) * 100 : null };
  });
  let present = 0;
  let absent = 0;
  byClass.forEach((c) => {
    present += c.present;
    absent += c.absent;
  });
  const marked = present + absent;
  return { present, absent, marked, pct: marked ? (present / marked) * 100 : null, byClass };
}

function defaulters() {
  return state.students
    .map((s) => ({ student: s, att: studentAttendance(s.id) }))
    .filter((x) => x.att.total > 0 && x.att.pct < 75)
    .sort((a, b) => a.att.pct - b.att.pct);
}

function examHasData(examId) {
  for (const [key, rec] of Object.entries(state.marks)) {
    if (key.split('|')[2] === examId && Object.keys(rec).length) return true;
  }
  return false;
}

function latestExamWithData() {
  const preferred = state.exams.find((e) => e.id === 'half' && examHasData('half'));
  if (preferred) return preferred.id;
  const last = [...state.exams].reverse().find((e) => examHasData(e.id));
  if (last) return last.id;
  return (state.exams[state.exams.length - 1] || { id: '' }).id;
}

function gradeFor(pct) {
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B';
  if (pct >= 60) return 'C';
  if (pct >= 50) return 'D';
  if (pct >= 33) return 'E';
  return 'F';
}

function studentResult(student, exam) {
  if (!exam) return null;
  let total = 0;
  let maxTotal = 0;
  let failed = 0;
  const rows = [];
  for (const sub of subjectsOf(student.cls)) {
    const v = marksFor(student.cls, sub.id, exam.id)[student.id];
    if (v == null || !Number.isFinite(Number(v))) continue;
    const marks = Number(v);
    const pct = (marks / exam.max) * 100;
    rows.push({ subject: sub, marks, pct });
    total += marks;
    maxTotal += exam.max;
    if (pct < 33) failed++;
  }
  if (!rows.length) return null;
  const pct = (total / maxTotal) * 100;
  return { rows, total, maxTotal, pct, grade: gradeFor(pct), failed, pass: failed === 0 };
}

function classResultRows(cls, exam) {
  if (!exam) return { rows: [], summary: { count: 0, avg: null, top: null, passCount: 0 } };
  const list = [];
  for (const st of studentsOf(cls)) {
    const r = studentResult(st, exam);
    if (r) list.push({ student: st, result: r, rank: 0 });
  }
  list.sort((a, b) => b.result.pct - a.result.pct || a.student.roll - b.student.roll);
  let lastPct = null;
  let lastRank = 0;
  list.forEach((item, idx) => {
    const pct = item.result.pct;
    if (lastPct !== null && Math.abs(pct - lastPct) < 0.005) {
      item.rank = lastRank;
    } else {
      item.rank = idx + 1;
      lastRank = item.rank;
      lastPct = pct;
    }
  });
  const avg = list.length ? list.reduce((a, x) => a + x.result.pct, 0) / list.length : null;
  return {
    rows: list,
    summary: {
      count: list.length,
      avg,
      top: list[0] || null,
      passCount: list.filter((x) => x.result.pass).length,
    },
  };
}

function subjectAverages(exam) {
  if (!exam) return [];
  return state.subjects.map((sub) => {
    let sum = 0;
    let count = 0;
    for (const [key, rec] of Object.entries(state.marks)) {
      const parts = key.split('|');
      if (parts[1] !== sub.id || parts[2] !== exam.id) continue;
      for (const v of Object.values(rec)) {
        const num = Number(v);
        if (Number.isFinite(num)) {
          sum += (num / exam.max) * 100;
          count++;
        }
      }
    }
    return { subject: sub, pct: count ? sum / count : null };
  });
}

function shortSubject(name) {
  const map = {
    'Core Elective 1': 'Core Elect. 1',
  };
  return map[name] || name;
}

function barRow(label, pct, valueText, fillClass) {
  const w = pct == null ? 0 : clampPct(pct);
  return `<div class="bar-row"><span class="bar-label">${esc(label)}</span><span class="bar-track"><span class="bar-fill ${fillClass || ''}" style="display:block;width:${w.toFixed(1)}%"></span></span><span class="bar-val">${esc(valueText != null ? valueText : pctText(pct))}</span></div>`;
}

function emptyBlock(title, text, extraHtml) {
  return `<div class="empty"><h3>${esc(title)}</h3><p>${esc(text)}</p>${extraHtml || ''}</div>`;
}

function toast(msg, kind) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('is-error', kind === 'error');
  el.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-show'), 2600);
}

/* ------------------------------------------------------------------ */
/* Login & authentication                                              */
/* ------------------------------------------------------------------ */

function authState() {
  const a = viewState.auth || {};
  return {
    screen: a.screen || 'login',
    loginId: a.loginId || '',
    resetInfo: a.resetInfo || null,
    notice: a.notice || '',
  };
}

function passwordField(id, label, opts) {
  const o = opts || {};
  return `<div class="field">
    <label for="${id}">${esc(label)}</label>
    <div class="pw-wrap">
      <input id="${id}" name="${id}" type="password" value="${esc(o.value || '')}" placeholder="${esc(o.placeholder || '')}" autocomplete="${esc(o.autocomplete || 'current-password')}" ${o.inputmode ? `inputmode="${esc(o.inputmode)}"` : ''} ${o.maxlength ? `maxlength="${esc(o.maxlength)}"` : ''} required />
      <button type="button" class="pw-eye" data-action="toggle-pw" data-target="${id}" aria-label="Show password" title="Show password">${icon('eye', 20)}</button>
    </div>
  </div>`;
}

function renderLogin() {
  const auth = authState();
  const info =
    publicInfo ||
    (state
      ? {
          school: state.school,
          studentsCount: state.students.length,
          classCount: classes().length,
          subjectCount: state.subjects.length,
          today: todaySummary(),
          date: todayISO(),
        }
      : null);

  if (!info) {
    return `<div class="login"><section class="login-brand"><div class="brand-top"><span class="brand-mark">${icon('book', 24)}</span><div><div class="brand-name">Attendance &amp; Marks Portal</div><div class="brand-tag">Loading…</div></div></div></section><section class="login-panel"><div class="login-card"><p class="lede">Loading portal…</p></div></section></div>`;
  }

  const withStudents = info.today.byClass.filter((c) => c.total > 0);
  const liveRows = withStudents
    .map(
      (c) => `<div class="live-row"><span>${esc(c.cls)}</span><div class="live-track"><div class="live-fill" style="width:${c.pct == null ? 0 : Math.round(c.pct)}%"></div></div><strong>${c.pct == null ? '—' : Math.round(c.pct) + '%'}</strong></div>`
    )
    .join('');

  let panel = '';
  if (auth.screen === 'forgot') {
    panel = `
        <div>
          <h1>Forgot password?</h1>
          <p class="lede" style="margin-top:6px">Enter your login ID and we will generate a 6-digit reset code for your account.</p>
        </div>
        <form class="login-form" data-form="forgot" novalidate>
          <div class="field">
            <label for="forgot-id">Login ID</label>
            <input id="forgot-id" type="text" value="${esc(auth.loginId)}" placeholder="Email or roll number" autocomplete="username" autocapitalize="none" spellcheck="false" required />
          </div>
          <div class="auth-alert" id="forgot-error" role="alert"></div>
          <button class="btn btn-primary btn-block" id="forgot-submit" type="submit">Send reset code</button>
          <button class="link-btn back-btn" type="button" data-action="auth-back">&larr; Back to sign in</button>
        </form>`;
  } else if (auth.screen === 'reset' && auth.resetInfo) {
    const r = auth.resetInfo;
    panel = `
        <div>
          <h1>Reset your password</h1>
          <p class="lede" style="margin-top:6px">Account verified: <strong>${esc(r.name)}</strong> (${esc(r.role === 'teacher' ? 'Teacher / Admin' : 'Student')} · ${esc(r.loginId)}).</p>
        </div>
        <div class="reset-info">
          <div class="reset-info-title">Reset code generated</div>
          <div class="reset-code">${esc(r.demoCode || '')}</div>
          <p class="hint">Demo mode: no email is sent — use the 6-digit code shown above. It expires in 10 minutes.</p>
        </div>
        <form class="login-form" data-form="reset" novalidate>
          <div class="field">
            <label for="reset-code">Reset code</label>
            <input id="reset-code" type="text" inputmode="numeric" maxlength="6" placeholder="6-digit code" autocomplete="one-time-code" required />
          </div>
          ${passwordField('reset-password', 'New password', { autocomplete: 'new-password', placeholder: 'At least 8 characters' })}
          ${passwordField('reset-password2', 'Confirm new password', { autocomplete: 'new-password', placeholder: 'Type it again' })}
          <div class="hint">Use at least 8 characters, including letters and numbers.</div>
          <div class="auth-alert" id="reset-error" role="alert"></div>
          <button class="btn btn-primary btn-block" id="reset-submit" type="submit">Update password</button>
          <button class="link-btn back-btn" type="button" data-action="auth-back">&larr; Back to sign in</button>
        </form>`;
  } else if (auth.screen === 'done') {
    panel = `
        <div class="auth-success">
          <span class="success-mark">${icon('check', 26)}</span>
          <h1>Password updated</h1>
          <p class="lede">Your password has been changed successfully. Sign in with your new password.</p>
        </div>
        <button class="btn btn-primary btn-block" type="button" data-action="auth-back">Back to sign in</button>`;
  } else {
    panel = `
        <div>
          <h1>Sign in to your account</h1>
          <p class="lede" style="margin-top:6px">One login for teachers and students — your ID tells the portal your role.</p>
        </div>
        ${auth.notice ? `<div class="auth-alert is-ok">${esc(auth.notice)}</div>` : ''}
        <form class="login-form" data-form="login" novalidate id="login-form">
          <div class="field">
            <label for="login-id">Login ID</label>
            <input id="login-id" name="login-id" type="text" value="${esc(auth.loginId)}" placeholder="Email or roll number" autocomplete="username" autocapitalize="none" spellcheck="false" required />
          </div>
          ${passwordField('login-password', 'Password', { autocomplete: 'current-password', placeholder: 'Enter your password' })}
          <div class="auth-row">
            <label class="checkbox"><input id="login-remember" type="checkbox" checked /> <span>Remember me</span></label>
            <button type="button" class="link-btn" data-action="auth-forgot">Forgot password?</button>
          </div>
          <div class="auth-alert" id="login-error" role="alert"></div>
          <button class="btn btn-primary btn-block" id="login-submit" type="submit">Sign in</button>
        </form>
`;
  }

  return `
  <div class="login">
    <section class="login-brand">
      <div class="brand-top">
        <span class="brand-mark">${icon('book', 24)}</span>
        <div>
          <div class="brand-name">${esc(info.school.name)}</div>
          <div class="brand-tag">${esc(info.school.dept)} · Session ${esc(info.school.session)}</div>
        </div>
      </div>
      <div>
        <h1 class="brand-title">From roll call to results, one portal.</h1>
        <p class="brand-sub">Take today's attendance, enter subject-wise marks, and follow every student's progress at a glance.</p>
        <ul class="brand-points">
          <li>${icon('attendance', 18)} Daily attendance with live class percentage</li>
          <li>${icon('marks', 18)} Subject-wise marks and one-click result sheets</li>
          <li>${icon('results', 18)} Personal student dashboard with rank and attendance</li>
        </ul>
      </div>
      <div class="brand-live">
        <h2>Today's register · ${esc(fmtDate(info.date || todayISO(), false))}</h2>
        ${liveRows || '<p class="brand-sub">No classes with students yet.</p>'}
        <div class="brand-tag">${info.studentsCount} students · ${info.classCount} classes · ${info.subjectCount} subjects · sample data loaded</div>
      </div>
    </section>
    <section class="login-panel">
      <div class="login-card ${auth.screen === 'login' ? '' : 'login-card-narrow'}">
        ${panel}
        <div class="login-foot">
          <span>${icon('lock', 14)} Secure sign-in — credentials are verified on the server. Sessions expire after 12 hours.</span>
        </div>
      </div>
    </section>
  </div>`;
}

function setAuthAlert(el, msg, ok) {
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('is-ok', Boolean(ok));
  el.classList.toggle('is-error', Boolean(msg) && !ok);
}

function resetAuthState(screen, loginId, notice) {
  viewState.auth = { screen: screen || 'login', loginId: loginId || '', resetInfo: null, notice: notice || '' };
}

async function doLoginSubmit(form) {
  const loginId = form.querySelector('#login-id').value.trim();
  const password = form.querySelector('#login-password').value;
  const remember = form.querySelector('#login-remember').checked;
  const errEl = form.querySelector('#login-error');
  const btn = form.querySelector('#login-submit');
  if (!loginId || !password) {
    setAuthAlert(errEl, 'Enter both ID and password.');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Signing in…';
  try {
    const res = await API.login(loginId, password);
    session = { token: res.token, user: res.user };
    state = await API.getState();
    writeSession(session, remember);
    resetAuthState('login', '');
    view = 'dashboard';
    render();
  } catch (err) {
    session = null;
    btn.disabled = false;
    btn.textContent = 'Sign in';
    const msg = err && err.status === 401 ? 'Invalid ID or password. Please try again.' : (err && err.message) || 'Could not sign in. Please try again.';
    setAuthAlert(errEl, msg);
    const card = form.closest('.login-card');
    if (card) {
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    }
    const pw = form.querySelector('#login-password');
    if (pw) {
      pw.value = '';
      pw.focus();
    }
  }
}

async function doForgotSubmit(form) {
  const loginId = form.querySelector('#forgot-id').value.trim();
  const errEl = form.querySelector('#forgot-error');
  const btn = form.querySelector('#forgot-submit');
  if (!loginId) {
    setAuthAlert(errEl, 'Enter your login ID.');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Sending code…';
  try {
    const info = await API.forgot(loginId);
    viewState.auth = { screen: 'reset', loginId: info.loginId || loginId, resetInfo: info, notice: '' };
    render();
    const codeInput = $('#reset-code');
    if (codeInput) codeInput.focus();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Send reset code';
    setAuthAlert(errEl, (err && err.message) || 'Could not send reset code.');
  }
}

async function doResetSubmit(form) {
  const auth = authState();
  const code = form.querySelector('#reset-code').value.trim();
  const pw = form.querySelector('#reset-password').value;
  const pw2 = form.querySelector('#reset-password2').value;
  const errEl = form.querySelector('#reset-error');
  const btn = form.querySelector('#reset-submit');
  if (!code || !pw || !pw2) {
    setAuthAlert(errEl, 'Fill in all fields.');
    return;
  }
  if (pw !== pw2) {
    setAuthAlert(errEl, 'Passwords do not match.');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Updating…';
  try {
    await API.resetPassword(auth.loginId, code, pw);
    viewState.auth = { screen: 'done', loginId: auth.loginId, resetInfo: null, notice: '' };
    render();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Update password';
    setAuthAlert(errEl, (err && err.message) || 'Could not reset password.');
  }
}

async function loadPublicInfo() {
  try {
    publicInfo = await API.getPublic();
  } catch (err) {
    publicInfo = null;
  }
}

async function logout() {
  session = null;
  writeSession(null);
  state = null;
  modal = null;
  renderModal();
  view = 'dashboard';
  attCtx = { key: null, saved: {}, draft: {} };
  marksCtx = { key: null, saved: {}, draft: {} };
  viewState.studentView.examId = null;
  resetAuthState('login', '');
  await loadPublicInfo();
  render();
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

function renderShell() {
  if (!NAV.some((n) => n.id === view)) view = 'dashboard';
  const t = state.school.teacherName || 'Class Teacher';
  return `
  <div class="app-shell">
    <aside class="sidebar">
      <div class="side-brand">
        <span class="side-mark">${icon('book', 22)}</span>
        <div>
          <div class="side-name">${esc(state.school.name)}</div>
          <div class="side-tag">${esc(state.school.dept)}</div>
        </div>
      </div>
      <span class="session-pill">${icon('calendar', 14)} Session ${esc(state.school.session)}</span>
      <nav class="side-nav" aria-label="Main">
        ${NAV.map(
          (n) =>
            `<button type="button" class="nav-item ${view === n.id ? 'is-active' : ''}" data-action="nav" data-view="${n.id}" ${view === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)}<span>${n.label}</span></button>`
        ).join('')}
      </nav>
      <div class="side-foot">
        <div class="user-chip">
          <span class="avatar avatar-a">${initials(t)}</span>
          <div class="who"><strong>${esc(t)}</strong><span>Teacher / Admin</span></div>
        </div>
        <button type="button" class="side-link" data-action="reset-open">${icon('reset', 16)} Reset demo data</button>
        <button type="button" class="side-link" data-action="logout">${icon('logout', 16)} Log out</button>
      </div>
    </aside>

    <header class="mobile-top">
      <div class="brand-top">
        <span class="brand-mark">${icon('book', 20)}</span>
        <div class="brand-name" title="${esc(state.school.name)}">${esc(state.school.name)}</div>
      </div>
      <button type="button" class="icon-btn" data-action="logout" aria-label="Log out">${icon('logout', 20)}</button>
    </header>

    <main class="main">
      <div class="main-inner">
        ${renderView()}
      </div>
    </main>

    <nav class="tabbar" aria-label="Main">
      ${NAV.map(
        (n) =>
          `<button type="button" class="tab-item ${view === n.id ? 'is-active' : ''}" data-action="nav" data-view="${n.id}">${icon(n.icon, 20)}<span>${n.label}</span></button>`
      ).join('')}
    </nav>
  </div>`;
}

function renderView() {
  if (view === 'students') return renderStudents();
  if (view === 'attendance') return renderAttendance();
  if (view === 'marks') return renderMarks();
  if (view === 'results') return renderResults();
  if (view === 'manage') return renderManage();
  return renderDashboard();
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

function renderDashboard() {
  const today = todaySummary();
  const overall = schoolAttendance();
  const exam = examById(latestExamWithData());
  const defList = defaulters();
  const classList = classes();
  const activeClasses = today.byClass.filter((c) => c.total > 0);
  const subjAvg = subjectAverages(exam);
  const topRowsData = schoolResultRows(exam).slice(0, 5);

  const firstName = (state.school.teacherName || 'Teacher').split(' ')[0];

  const heroClasses = today.byClass.length
    ? today.byClass
        .map(
          (c) => `
        <button type="button" class="hero-class" data-action="nav-att" data-cls="${esc(c.cls)}" aria-label="Open attendance for ${esc(c.cls)}">
          <span class="hc-name">${esc(c.cls)}</span>
          <span>
            <span class="hc-sub">${c.total === 0 ? 'No students yet' : c.marked ? `${c.present} present · ${c.absent} absent` : `${c.total} students · not marked`}</span>
            <span class="hero-track"><span class="hero-fill" style="display:block;width:${c.pct == null ? 0 : Math.round(c.pct)}%"></span></span>
          </span>
          <strong>${c.pct == null ? '—' : Math.round(c.pct) + '%'}</strong>
        </button>`
        )
        .join('')
    : '<p class="hero-sub">No classes yet.</p>';

  const defShown = defList.slice(0, 6);
  const defRows = defShown.length
    ? `<div class="list-rows">${defShown
        .map(
          (x) => `
        <div class="list-row">
          <span class="avatar avatar-sm ${avatarClass(x.student.name)}">${initials(x.student.name)}</span>
          <div class="list-main">
            <div class="list-title">${esc(x.student.name)}</div>
            <div class="list-sub">${esc(x.student.cls)} · Roll ${x.student.roll}${x.student.guardian ? ' · Guardian ' + esc(x.student.guardian) : ''}</div>
          </div>
          <span class="badge badge-low">${pctText(x.att.pct)}</span>
        </div>`
        )
        .join('')}</div>`
    : emptyBlock('All good', 'No student is below 75% attendance.');

  const topRows = topRowsData.length
    ? `<div class="list-rows">${topRowsData
        .map(
          (item) => `
        <div class="list-row">
          <span class="rank-no">${item.rank}</span>
          <span class="avatar avatar-sm ${avatarClass(item.student.name)}">${initials(item.student.name)}</span>
          <div class="list-main">
            <div class="list-title">${esc(item.student.name)}</div>
            <div class="list-sub">${esc(item.student.cls)} · Roll ${item.student.roll}</div>
          </div>
          <span class="badge badge-warn">${pctText(item.result.pct)}</span>
        </div>`
        )
        .join('')}</div>`
    : emptyBlock('No marks yet', 'Enter marks from the Marks page — top performers will appear here.');

  const groupBars = classList.length
    ? classList
        .map((cls) => {
          const a = classAttendance(cls);
          return barRow(cls, a.pct, pctText(a.pct), a.pct != null && a.pct < 75 ? 'low' : '');
        })
        .join('')
    : '<p class="hint">No classes yet.</p>';

  const subjectBars = subjAvg.every((x) => x.pct == null)
    ? '<p class="hint">No marks have been entered yet.</p>'
    : subjAvg.map((x) => barRow(x.subject.name, x.pct, pctText(x.pct), 'accent')).join('');

  const markedClasses = activeClasses.filter((c) => c.marked).length;

  return `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Dashboard</h1>
      <p class="page-sub">Hello, ${esc(firstName)}. Snapshot for ${esc(fmtDate(todayISO()))}.</p>
    </div>
    <div class="page-actions">
      <button type="button" class="btn btn-ghost" data-action="go-marks">Enter marks</button>
      <button type="button" class="btn btn-primary" data-action="go-attendance">Mark attendance</button>
    </div>
  </div>

  <section class="hero-register reveal" style="--i:1">
    <div class="hero-left">
      <div class="hero-label">Today's attendance · ${esc(fmtDateShort(todayISO()))}</div>
      <div class="hero-figure">${today.pct == null ? '—' : Math.round(today.pct) + '<small>%</small>'}</div>
      <p class="hero-sub">${
        today.marked
          ? `${today.present} present · ${today.absent} absent · ${markedClasses}/${activeClasses.length} classes marked`
          : "Today's attendance has not been marked yet."
      }</p>
      <div class="hero-cta">
        <button type="button" class="btn btn-primary" data-action="go-attendance">${today.marked ? "Edit today's register" : "Mark today's attendance"}</button>
      </div>
    </div>
    <div class="hero-classes">${heroClasses}</div>
  </section>

  <section class="stat-strip reveal" style="--i:2">
    <div class="stat">
      <span class="stat-label">Total students</span>
      <span class="stat-value">${state.students.length}</span>
      <span class="stat-sub">${classList.length} classes · ${state.subjects.length} subjects</span>
    </div>
    <div class="stat">
      <span class="stat-label">Overall attendance</span>
      <span class="stat-value">${pctText(overall.pct)}</span>
      <span class="stat-sub">${overall.present} present of ${overall.total} entries</span>
    </div>
    <div class="stat">
      <span class="stat-label">Low attendance</span>
      <span class="stat-value">${defList.length}</span>
      <span class="stat-sub">below 75% — follow up</span>
    </div>
    <div class="stat">
      <span class="stat-label">Top performer</span>
      <span class="stat-value">${topRowsData[0] ? pctText(topRowsData[0].result.pct) : '—'}</span>
      <span class="stat-sub">${topRowsData[0] ? esc(topRowsData[0].student.name) + ' · ' + esc(exam ? exam.name : '') : 'enter marks'}</span>
    </div>
  </section>

  <div class="two-col">
    <section class="sheet reveal" style="--i:3">
      <div class="sheet-head">
        <h2>Class-wise attendance</h2>
        <span class="sheet-note">All recorded days</span>
      </div>
      <div class="bars">${groupBars}</div>
    </section>
    <section class="sheet reveal" style="--i:4">
      <div class="sheet-head">
        <h2>Subject-wise average</h2>
        <span class="sheet-note">${exam ? esc(exam.name) : 'No exam'}</span>
      </div>
      <div class="bars">${subjectBars}</div>
    </section>
  </div>

  <div class="two-col">
    <section class="sheet reveal" style="--i:5">
      <div class="sheet-head">
        <h2>Low attendance</h2>
        <span class="sheet-note">${defList.length > defShown.length ? `Showing ${defShown.length} of ${defList.length} — below 75%` : 'Below 75% — follow up'}</span>
      </div>
      ${defRows}
    </section>
    <section class="sheet reveal" style="--i:6">
      <div class="sheet-head">
        <h2>Top performers</h2>
        <span class="sheet-note">${exam ? esc(exam.name) : 'No exam'}</span>
      </div>
      ${topRows}
    </section>
  </div>`;
}

// Institute-wide result list (all classes) for the dashboard top performers.
function schoolResultRows(exam) {
  if (!exam) return [];
  const list = [];
  for (const st of state.students) {
    const r = studentResult(st, exam);
    if (r) list.push({ student: st, result: r, rank: 0 });
  }
  list.sort((a, b) => b.result.pct - a.result.pct || a.student.roll - b.student.roll);
  let lastPct = null;
  let lastRank = 0;
  list.forEach((item, idx) => {
    if (lastPct !== null && Math.abs(item.result.pct - lastPct) < 0.005) item.rank = lastRank;
    else {
      item.rank = idx + 1;
      lastRank = item.rank;
      lastPct = item.result.pct;
    }
  });
  return list;
}

/* ------------------------------------------------------------------ */
/* Students                                                            */
/* ------------------------------------------------------------------ */

function renderStudents() {
  const classList = classes();
  const q = (viewState.students.search || '').trim().toLowerCase();
  const clsFilter = viewState.students.cls;

  let list = [...state.students].sort(
    (a, b) => classList.indexOf(a.cls) - classList.indexOf(b.cls) || a.roll - b.roll || a.name.localeCompare(b.name)
  );
  if (clsFilter !== 'all') list = list.filter((s) => s.cls === clsFilter);
  if (q) {
    list = list.filter((s) => [s.name, s.cls, String(s.roll), s.guardian, s.phone].join(' ').toLowerCase().includes(q));
  }

  const rows = list
    .map((s) => {
      const a = studentAttendance(s.id);
      const badge =
        a.pct == null
          ? '<span class="badge badge-neutral">No data</span>'
          : `<span class="badge ${a.pct < 75 ? 'badge-low' : 'badge-good'}">${pctText(a.pct)}</span>`;
      return `<tr>
        <td class="cell-student" data-label="Student">
          <span class="avatar avatar-sm ${avatarClass(s.name)}">${initials(s.name)}</span>
          <div><strong>${esc(s.name)}</strong><small>Roll ${s.roll}</small></div>
        </td>
        <td data-label="Class">${esc(s.cls)}</td>
        <td data-label="Guardian">${esc(s.guardian || '—')}</td>
        <td class="cell-mobile-hide" data-label="Phone">${esc(s.phone || '—')}</td>
        <td class="num" data-label="Attendance">${badge}</td>
        <td class="row-actions-cell" data-label="Actions">
          <div class="row-actions">
            <button type="button" class="icon-btn" data-action="student-edit" data-id="${esc(s.id)}" aria-label="Edit ${esc(s.name)}">${icon('edit', 18)}</button>
            <button type="button" class="icon-btn danger" data-action="student-delete" data-id="${esc(s.id)}" aria-label="Delete ${esc(s.name)}">${icon('trash', 18)}</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  return `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Students</h1>
      <p class="page-sub">All enrolled students — add, edit, or delete.</p>
    </div>
    <div class="page-actions">
      <button type="button" class="btn btn-primary" data-action="student-add">${icon('plus', 18)} Add student</button>
    </div>
  </div>

  <section class="sheet reveal" style="--i:1">
    <div class="toolbar" style="margin-bottom:14px">
      <div class="search-wrap">
        ${icon('search', 18)}
        <input id="student-search" class="search-input" type="search" placeholder="Search by name, roll, class, or guardian" value="${esc(viewState.students.search)}" data-input="student-search" aria-label="Search students" />
      </div>
      <select class="select" data-change="students-cls" aria-label="Filter by class">
        <option value="all" ${clsFilter === 'all' ? 'selected' : ''}>All classes</option>
        ${classList.map((c) => `<option value="${esc(c)}" ${clsFilter === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <span class="count-note">${list.length} of ${state.students.length} students</span>
    </div>
    ${
      list.length
        ? `<div class="table-wrap"><table class="table table--cards">
      <thead><tr><th>Student</th><th>Class</th><th>Guardian</th><th class="cell-mobile-hide">Phone</th><th class="num">Attendance</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`
        : emptyBlock(
            'No students found',
            q ? 'Try a different search or class filter.' : clsFilter !== 'all' ? `No students in ${clsFilter} yet.` : 'No students have been added yet.',
            '<button type="button" class="btn btn-primary" data-action="student-add">Add student</button>'
          )
    }
  </section>`;
}

/* ------------------------------------------------------------------ */
/* Attendance                                                          */
/* ------------------------------------------------------------------ */

function attCounts(roster, draft) {
  let present = 0;
  let absent = 0;
  let unmarked = 0;
  for (const s of roster) {
    const v = draft[s.id];
    if (v === 'P') present++;
    else if (v === 'A') absent++;
    else unmarked++;
  }
  return { present, absent, unmarked, marked: present + absent };
}

function attIsDirty(roster) {
  return roster.some((s) => (attCtx.draft[s.id] || '') !== (attCtx.saved[s.id] || ''));
}

function renderAttendance() {
  const classList = classes();
  if (!classList.length) {
    return `<div class="page-head"><div><h1>Attendance</h1><p class="page-sub">Add students first to mark attendance.</p></div></div>
    <section class="sheet">${emptyBlock('No classes yet', 'Add a semester from the Setup page first.', '<button type="button" class="btn btn-primary" data-action="nav" data-view="manage">Go to Setup</button>')}</section>`;
  }
  if (!viewState.att.cls || !classList.includes(viewState.att.cls)) viewState.att.cls = defaultClass();
  if (!viewState.att.date) viewState.att.date = todayISO();

  const cls = viewState.att.cls;
  const date = viewState.att.date;
  const today = todayISO();
  const roster = studentsOf(cls);

  const controls = `
  <section class="sheet reveal" style="--i:1">
    <div class="controls-row">
      <div class="field">
        <label for="att-cls">Class</label>
        <select id="att-cls" class="select" data-change="att-cls">
          ${classList.map((c) => `<option value="${esc(c)}" ${c === cls ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field field-date">
        <label for="att-date">Date</label>
        <input id="att-date" type="date" value="${esc(date)}" data-change="att-date" />
      </div>
      <button type="button" class="btn btn-ghost" data-action="att-today" ${date === today ? 'disabled' : ''}>Today</button>
    </div>
  </section>`;

  if (!roster.length) {
    return `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Attendance</h1>
      <p class="page-sub">Choose a class and date, then mark each student Present or Absent.</p>
    </div>
  </div>
  ${controls}
  <section class="sheet reveal" style="--i:2">
    ${emptyBlock('No students in this class yet', `Add students to ${cls} from the Students page, then attendance can be marked here.`, '<button type="button" class="btn btn-primary" data-action="nav" data-view="students">Go to Students</button>')}
  </section>`;
  }

  const key = attKey(cls, date);
  if (attCtx.key !== key) {
    const saved = state.attendance[key] || {};
    attCtx = { key, saved: { ...saved }, draft: { ...saved } };
  }

  const c = attCounts(roster, attCtx.draft);
  const pct = c.marked ? (c.present / c.marked) * 100 : null;
  const isSaved = Boolean(state.attendance[key]);
  const dirty = attIsDirty(roster);

  const rollRows = roster
    .map((s) => {
      const v = attCtx.draft[s.id] || '';
      return `<div class="roll-row ${v === 'P' ? 'is-present' : v === 'A' ? 'is-absent' : ''}" data-row-sid="${esc(s.id)}">
        <span class="roll-no">${s.roll}</span>
        <div>
          <div class="roll-name">${esc(s.name)}</div>
          <div class="roll-sub">Roll ${s.roll}${s.guardian ? ' · ' + esc(s.guardian) : ''}</div>
        </div>
        <div class="pa-toggle" role="group" aria-label="Attendance for ${esc(s.name)}">
          <button type="button" class="pa-btn ${v === 'P' ? 'is-p' : ''}" data-action="att-mark" data-sid="${esc(s.id)}" data-val="P" aria-pressed="${v === 'P'}">P</button>
          <button type="button" class="pa-btn ${v === 'A' ? 'is-a' : ''}" data-action="att-mark" data-sid="${esc(s.id)}" data-val="A" aria-pressed="${v === 'A'}">A</button>
        </div>
      </div>`;
    })
    .join('');

  const allHistory = Object.entries(state.attendance)
    .map(([k, rec]) => {
      const parts = k.split('|');
      if (parts[0] !== cls) return null;
      let present = 0;
      let absent = 0;
      roster.forEach((s) => {
        if (rec[s.id] === 'P') present++;
        else if (rec[s.id] === 'A') absent++;
      });
      const total = present + absent;
      return { date: parts[1], present, absent, pct: total ? (present / total) * 100 : null };
    })
    .filter(Boolean)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const history = allHistory.slice(0, 12);

  const historyRows = history
    .map(
      (h) => `<tr>
        <td data-label="Date">${esc(fmtDate(h.date))}</td>
        <td class="num" data-label="Present">${h.present}</td>
        <td class="num" data-label="Absent">${h.absent}</td>
        <td class="num" data-label="Attendance"><span class="badge ${h.pct != null && h.pct < 75 ? 'badge-low' : 'badge-good'}">${pctText(h.pct)}</span></td>
        <td data-label="Open"><button type="button" class="btn btn-ghost btn-sm" data-action="att-open" data-date="${esc(h.date)}">Open</button></td>
      </tr>`
    )
    .join('');

  const saveNote = c.unmarked
    ? `${c.unmarked} student${c.unmarked > 1 ? 's are' : ' is'} unmarked — mark everyone P or A.`
    : dirty
    ? 'Everyone is marked — click Save attendance.'
    : isSaved
    ? 'Everyone is marked — attendance is saved.'
    : 'Everyone is marked — click Save attendance.';

  return `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Attendance</h1>
      <p class="page-sub">Choose a class and date, then mark each student Present or Absent.</p>
    </div>
  </div>
  ${controls}

  <section class="sheet reveal" style="--i:2">
    <div class="att-top">
      <div>
        <h2>${esc(cls)} roll call</h2>
        <p class="att-sub">${esc(fmtDate(date))} — ${isSaved ? 'attendance saved' : 'not marked yet'}</p>
      </div>
      <div class="att-stamp">
        <span class="stamp-figure" id="att-stamp-figure">${pct == null ? '—' : Math.round(pct) + '%'}</span>
        <span class="stamp-sub" id="att-stamp-sub">${c.present} present · ${c.absent} absent</span>
      </div>
    </div>
    <div class="att-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-action="att-all" data-val="P">All present</button>
      <button type="button" class="btn btn-ghost btn-sm" data-action="att-all" data-val="A">All absent</button>
      <span class="spacer"></span>
      <span class="hint">${roster.length} students</span>
    </div>
    <div class="roll-list">${rollRows}</div>
    <div class="save-bar">
      <span class="save-note ${c.unmarked ? 'is-warn' : ''}" id="att-save-note">${esc(saveNote)}</span>
      <button type="button" class="btn btn-primary" id="att-save-btn" data-action="att-save" ${c.unmarked || !dirty ? 'disabled' : ''}>Save attendance</button>
    </div>
  </section>

  <section class="sheet reveal" style="--i:3">
    <div class="sheet-head">
      <h2>Attendance history — ${esc(cls)}</h2>
      <span class="sheet-note">${allHistory.length > history.length ? `Last ${history.length} of ${allHistory.length} saved days` : `${history.length} saved ${history.length === 1 ? 'day' : 'days'}`}</span>
    </div>
    ${
      history.length
        ? `<div class="table-wrap"><table class="table table--cards">
        <thead><tr><th>Date</th><th class="num">Present</th><th class="num">Absent</th><th class="num">Attendance</th><th><span class="sr-only">Open</span></th></tr></thead>
        <tbody>${historyRows}</tbody>
      </table></div>`
        : emptyBlock('No history yet', 'History will appear here once attendance is saved for this class.')
    }
  </section>`;
}

function attMark(sid, val) {
  attCtx.draft[sid] = val;
  syncAttendanceDom();
}

function attMarkAll(val) {
  const roster = studentsOf(viewState.att.cls);
  roster.forEach((s) => {
    attCtx.draft[s.id] = val;
  });
  syncAttendanceDom();
}

function syncAttendanceDom() {
  const roster = studentsOf(viewState.att.cls);
  const c = attCounts(roster, attCtx.draft);
  const pct = c.marked ? (c.present / c.marked) * 100 : null;
  const figure = $('#att-stamp-figure');
  if (figure) figure.textContent = pct == null ? '—' : Math.round(pct) + '%';
  const sub = $('#att-stamp-sub');
  if (sub) sub.textContent = `${c.present} present · ${c.absent} absent`;

  document.querySelectorAll('.roll-row').forEach((row) => {
    const sid = row.dataset.rowSid;
    const v = attCtx.draft[sid] || '';
    row.classList.toggle('is-present', v === 'P');
    row.classList.toggle('is-absent', v === 'A');
    row.querySelectorAll('.pa-btn').forEach((btn) => {
      const isP = btn.dataset.val === 'P';
      const on = (isP && v === 'P') || (!isP && v === 'A');
      btn.classList.toggle('is-p', isP && on);
      btn.classList.toggle('is-a', !isP && on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  });

  const dirty = attIsDirty(roster);
  const key = attCtx.key;
  const isSaved = Boolean(state.attendance[key]);
  const note = $('#att-save-note');
  if (note) {
    note.textContent = c.unmarked
      ? `${c.unmarked} student${c.unmarked > 1 ? 's are' : ' is'} unmarked — mark everyone P or A.`
      : dirty
      ? 'Everyone is marked — click Save attendance.'
      : isSaved
      ? 'Everyone is marked — attendance is saved.'
      : 'Everyone is marked — click Save attendance.';
    note.classList.toggle('is-warn', c.unmarked > 0);
  }
  const btn = $('#att-save-btn');
  if (btn) btn.disabled = c.unmarked > 0 || !dirty;
}

async function saveAttendance() {
  const cls = viewState.att.cls;
  const date = viewState.att.date;
  const key = attKey(cls, date);
  const roster = studentsOf(cls);
  if (!roster.length) return;
  const c = attCounts(roster, attCtx.draft);
  if (c.unmarked > 0) {
    toast(`${c.unmarked} students are still unmarked`, 'error');
    return;
  }
  const records = {};
  roster.forEach((s) => {
    records[s.id] = attCtx.draft[s.id];
  });
  const before = JSON.parse(JSON.stringify(state));
  state.attendance[key] = records;
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    toast('Could not save — please try again', 'error');
    return;
  }
  attCtx.saved = { ...records };
  toast('Attendance saved');
  render();
}

/* ------------------------------------------------------------------ */
/* Marks                                                               */
/* ------------------------------------------------------------------ */

function marksStats(roster, draft, max) {
  let filled = 0;
  let invalid = 0;
  let sumPct = 0;
  for (const s of roster) {
    const raw = (draft[s.id] || '').trim();
    if (raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0 || num > max) {
      invalid++;
      continue;
    }
    filled++;
    sumPct += (num / max) * 100;
  }
  return { filled, invalid, avg: filled ? sumPct / filled : null };
}

function marksIsDirty(roster) {
  return roster.some((s) => ((marksCtx.draft[s.id] || '').trim() !== (marksCtx.saved[s.id] || '').trim()));
}

function renderMarks() {
  const classList = classes();
  if (!classList.length) {
    return `<div class="page-head"><div><h1>Marks</h1><p class="page-sub">Add students first to enter marks.</p></div></div>
    <section class="sheet">${emptyBlock('No classes yet', 'Add a semester from the Setup page first.', '<button type="button" class="btn btn-primary" data-action="nav" data-view="manage">Go to Setup</button>')}</section>`;
  }
  if (!state.exams.length) {
    return `<div class="page-head"><div><h1>Marks</h1></div></div><section class="sheet">${emptyBlock('No exams found', 'Reset the demo data to load the sample exams.', '<button type="button" class="btn btn-primary" data-action="reset-open">Reset demo data</button>')}</section>`;
  }
  const ms = viewState.marks;
  if (!ms.cls || !classList.includes(ms.cls)) ms.cls = defaultClass();
  const subjects = subjectsOf(ms.cls);
  if (!subjects.some((s) => s.id === ms.subjectId)) ms.subjectId = subjects[0] ? subjects[0].id : null;
  if (!state.exams.some((e) => e.id === ms.examId)) ms.examId = latestExamWithData();

  const cls = ms.cls;
  const subject = subjectById(ms.subjectId);
  const exam = examById(ms.examId);

  const controls = `
  <section class="sheet reveal" style="--i:1">
    <div class="controls-row">
      <div class="field">
        <label for="marks-cls">Class</label>
        <select id="marks-cls" class="select" data-change="marks-cls">
          ${classList.map((c) => `<option value="${esc(c)}" ${c === cls ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field field-wide">
        <label for="marks-subject">Subject</label>
        <select id="marks-subject" class="select" data-change="marks-subject" ${subjects.length ? '' : 'disabled'}>
          ${subjects.length ? subjects.map((s) => `<option value="${esc(s.id)}" ${s.id === ms.subjectId ? 'selected' : ''}>${esc(s.code ? s.code + ' · ' : '')}${esc(s.name)}</option>`).join('') : '<option value="">No subjects</option>'}
        </select>
      </div>
      <div class="field">
        <label for="marks-exam">Exam</label>
        <select id="marks-exam" class="select" data-change="marks-exam">
          ${state.exams.map((e) => `<option value="${esc(e.id)}" ${e.id === exam.id ? 'selected' : ''}>${esc(e.name)} (out of ${e.max})</option>`).join('')}
        </select>
      </div>
    </div>
  </section>`;

  const head = `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Marks</h1>
      <p class="page-sub">Enter subject-wise marks — choose class, subject, and exam.</p>
    </div>
  </div>`;

  if (!subjects.length || !subject) {
    return `${head}${controls}
  <section class="sheet reveal" style="--i:2">
    ${emptyBlock('No subjects for this class yet', `Add subjects for ${cls} from the Setup page, then marks can be entered here.`, '<button type="button" class="btn btn-primary" data-action="nav" data-view="manage">Go to Setup</button>')}
  </section>`;
  }

  const roster = studentsOf(cls);
  if (!roster.length) {
    return `${head}${controls}
  <section class="sheet reveal" style="--i:2">
    ${emptyBlock('No students in this class yet', `Add students to ${cls} from the Students page, then marks can be entered here.`, '<button type="button" class="btn btn-primary" data-action="nav" data-view="students">Go to Students</button>')}
  </section>`;
  }

  const key = marksKey(cls, subject.id, exam.id);
  if (marksCtx.key !== key) {
    const rec = state.marks[key] || {};
    const saved = {};
    const draft = {};
    for (const [sid, v] of Object.entries(rec)) {
      saved[sid] = String(v);
      draft[sid] = String(v);
    }
    marksCtx = { key, saved, draft };
  }

  const stats = marksStats(roster, marksCtx.draft, exam.max);
  const dirty = marksIsDirty(roster);

  const rows = roster
    .map((s) => {
      const raw = marksCtx.draft[s.id] || '';
      const num = Number(raw);
      const bad = raw.trim() !== '' && (!Number.isFinite(num) || num < 0 || num > exam.max);
      return `<tr>
        <td class="num" data-label="Roll">${s.roll}</td>
        <td class="cell-student" data-label="Student">
          <span class="avatar avatar-sm ${avatarClass(s.name)}">${initials(s.name)}</span>
          <div><strong>${esc(s.name)}</strong><small>Roll ${s.roll}</small></div>
        </td>
        <td class="num" data-label="Marks">
          <input class="marks-input ${bad ? 'is-invalid' : ''}" type="number" inputmode="decimal" min="0" max="${exam.max}" step="any" placeholder="—" value="${esc(raw)}" data-input="marks-input" data-sid="${esc(s.id)}" aria-label="Marks for ${esc(s.name)} out of ${exam.max}" />
          <span class="marks-max">/ ${exam.max}</span>
        </td>
      </tr>`;
    })
    .join('');

  const saveNote = stats.invalid
    ? `${stats.invalid} ${stats.invalid === 1 ? 'entry is' : 'entries are'} invalid — marks must be between 0 and ${exam.max}.`
    : dirty
    ? 'You have unsaved changes.'
    : stats.filled
    ? 'Marks are saved.'
    : 'No marks entered for this subject and exam yet.';

  return `${head}${controls}

  <section class="sheet reveal" style="--i:2">
    <div class="sheet-head">
      <h2>Marks entry</h2>
      <span class="sheet-note">${subject.code ? esc(subject.code) + ' · ' : ''}${esc(subject.name)} · ${esc(exam.name)} · max ${exam.max} marks</span>
    </div>
    <div class="summary-strip">
      <span>Filled <b id="marks-filled">${stats.filled}/${roster.length}</b></span>
      <span>Average <b id="marks-avg">${pctText(stats.avg)}</b></span>
      <span>Invalid <b id="marks-invalid">${stats.invalid}</b></span>
    </div>
    <div class="table-wrap"><table class="table table--cards">
      <thead><tr><th class="num">Roll</th><th>Student</th><th class="num">Marks</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="save-bar">
      <span class="save-note ${stats.invalid ? 'is-warn' : ''}" id="marks-save-note">${esc(saveNote)}</span>
      <button type="button" class="btn btn-ghost" data-action="go-results" data-cls="${esc(cls)}" data-exam="${esc(exam.id)}">View result sheet</button>
      <button type="button" class="btn btn-primary" id="marks-save-btn" data-action="marks-save" ${stats.invalid || !dirty ? 'disabled' : ''}>Save marks</button>
    </div>
  </section>`;
}

function syncMarksDom() {
  const cls = viewState.marks.cls;
  const exam = examById(viewState.marks.examId);
  const roster = studentsOf(cls);
  const stats = marksStats(roster, marksCtx.draft, exam.max);
  const dirty = marksIsDirty(roster);

  const filledEl = $('#marks-filled');
  if (filledEl) filledEl.textContent = `${stats.filled}/${roster.length}`;
  const avgEl = $('#marks-avg');
  if (avgEl) avgEl.textContent = pctText(stats.avg);
  const invalidEl = $('#marks-invalid');
  if (invalidEl) invalidEl.textContent = String(stats.invalid);
  const note = $('#marks-save-note');
  if (note) {
    note.textContent = stats.invalid
      ? `${stats.invalid} ${stats.invalid === 1 ? 'entry is' : 'entries are'} invalid — marks must be between 0 and ${exam.max}.`
      : dirty
      ? 'You have unsaved changes.'
      : 'Marks are saved.';
    note.classList.toggle('is-warn', stats.invalid > 0);
  }
  const btn = $('#marks-save-btn');
  if (btn) btn.disabled = stats.invalid > 0 || !dirty;
}

function marksInputChanged(sid, value, inputEl) {
  marksCtx.draft[sid] = value;
  const exam = examById(viewState.marks.examId);
  const raw = String(value || '').trim();
  const num = Number(raw);
  const bad = raw !== '' && (!Number.isFinite(num) || num < 0 || num > exam.max);
  if (inputEl) inputEl.classList.toggle('is-invalid', bad);
  syncMarksDom();
}

async function saveMarks() {
  const cls = viewState.marks.cls;
  const subjectId = viewState.marks.subjectId;
  const examId = viewState.marks.examId;
  const key = marksKey(cls, subjectId, examId);
  const exam = examById(examId);
  const roster = studentsOf(cls);

  const records = {};
  const errors = [];
  for (const s of roster) {
    const raw = (marksCtx.draft[s.id] || '').trim();
    if (raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0 || num > exam.max) {
      errors.push(s.name);
      continue;
    }
    records[s.id] = Math.round(num * 100) / 100;
  }
  if (errors.length) {
    toast(`${errors.length} ${errors.length === 1 ? 'entry is' : 'entries are'} invalid — marks must be between 0 and ${exam.max}`, 'error');
    return;
  }

  const before = JSON.parse(JSON.stringify(state));
  if (Object.keys(records).length) state.marks[key] = records;
  else delete state.marks[key];
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    toast('Could not save — please try again', 'error');
    return;
  }
  marksCtx.saved = { ...marksCtx.draft };
  Object.keys(marksCtx.saved).forEach((sid) => {
    marksCtx.saved[sid] = String(marksCtx.saved[sid] || '').trim();
  });
  toast('Marks saved');
  render();
}

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

function renderResults() {
  const classList = classes();
  if (!classList.length) {
    return `<div class="page-head"><div><h1>Results</h1><p class="page-sub">Add students first to view results.</p></div></div>
    <section class="sheet">${emptyBlock('No classes yet', 'Add a semester from the Setup page first.', '<button type="button" class="btn btn-primary" data-action="nav" data-view="manage">Go to Setup</button>')}</section>`;
  }
  const rs = viewState.results;
  if (!rs.cls || !classList.includes(rs.cls)) rs.cls = defaultClass();
  if (!state.exams.some((e) => e.id === rs.examId)) rs.examId = latestExamWithData();

  const cls = rs.cls;
  const exam = examById(rs.examId);
  const subjects = subjectsOf(cls);
  const { rows, summary } = classResultRows(cls, exam);

  const head = `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Results</h1>
      <p class="page-sub">Student-wise result, percentage, and class rank by exam.</p>
    </div>
  </div>`;

  const controls = `
  <section class="sheet reveal" style="--i:1">
    <div class="controls-row">
      <div class="field">
        <label for="results-cls">Class</label>
        <select id="results-cls" class="select" data-change="results-cls">
          ${classList.map((c) => `<option value="${esc(c)}" ${c === cls ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="results-exam">Exam</label>
        <select id="results-exam" class="select" data-change="results-exam">
          ${state.exams.map((e) => `<option value="${esc(e.id)}" ${e.id === (exam ? exam.id : '') ? 'selected' : ''}>${esc(e.name)} (out of ${e.max})</option>`).join('')}
        </select>
      </div>
    </div>
  </section>`;

  let body;
  if (!subjects.length) {
    body = emptyBlock('No subjects for this class yet', `Add subjects for ${cls} from the Setup page, then enter marks to see results here.`, '<button type="button" class="btn btn-primary" data-action="nav" data-view="manage">Go to Setup</button>');
  } else if (!rows.length) {
    body = emptyBlock(
      'No marks for this exam yet',
      `${cls} has no ${exam ? exam.name : ''} marks yet. Enter marks on the Marks page and the result will appear here.`,
      `<button type="button" class="btn btn-primary" data-action="go-marks-with" data-cls="${esc(cls)}" data-exam="${esc(exam ? exam.id : '')}">Enter marks</button>`
    );
  } else {
    body = `<div class="summary-strip">
        <span>Class average <b>${pctText(summary.avg)}</b></span>
        <span>Highest <b>${pctText(summary.top ? summary.top.result.pct : null)}</b></span>
        <span>Pass <b>${summary.passCount}/${summary.count}</b></span>
        <span>Topper <b style="font-family:var(--body);font-size:0.95rem">${esc(summary.top ? summary.top.student.name : '—')}</b></span>
      </div>
      <div class="table-wrap"><table class="table table--cards result-table">
        <thead><tr>
          <th class="num">Rank</th>
          <th>Student</th>
          ${subjects.map((s) => `<th class="num subj-desktop" title="${esc(s.code ? s.code + ' · ' : '')}${esc(s.name)}">${esc(shortSubject(s.name))}</th>`).join('')}
          <th class="num">Total</th>
          <th class="num">%</th>
          <th>Grade</th>
          <th>Result</th>
        </tr></thead>
        <tbody>
          ${rows
            .map((item) => {
              const r = item.result;
              const mobileChips = r.rows
                .map((x) => `<span>${esc(shortSubject(x.subject.name))} <b>${fmtMarks(x.marks)}/${exam.max}</b></span>`)
                .join('');
              const subjCells = subjects
                .map((sub) => {
                  const row = r.rows.find((x) => x.subject.id === sub.id);
                  return `<td class="num subj-desktop" data-label="${esc(sub.name)}">${row ? fmtMarks(row.marks) : '—'}</td>`;
                })
                .join('');
              return `<tr>
                <td class="num" data-label="Rank"><span class="result-rank ${item.rank === 1 ? 'is-top' : ''}">${item.rank}</span></td>
                <td class="cell-student" data-label="Student">
                  <span class="avatar avatar-sm ${avatarClass(item.student.name)}">${initials(item.student.name)}</span>
                  <div><strong>${esc(item.student.name)}</strong><small>Roll ${item.student.roll}</small></div>
                </td>
                <td class="cell-mobile" data-label="Subjects"><div class="mobile-chips">${mobileChips}</div></td>
                ${subjCells}
                <td class="num" data-label="Total">${fmtMarks(r.total)} / ${fmtMarks(r.maxTotal)}</td>
                <td class="num" data-label="Percentage">${pctText(r.pct)}</td>
                <td data-label="Grade">${r.grade}</td>
                <td data-label="Result"><span class="badge ${r.pass ? 'badge-good' : 'badge-low'}">${r.pass ? 'Pass' : 'Needs work'}</span></td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table></div>`;
  }

  return `${head}${controls}

  <section class="sheet reveal" style="--i:2">
    <div class="sheet-head">
      <h2>Result sheet — ${esc(cls)}</h2>
      <span class="sheet-note">${exam ? esc(exam.name) + ' · max ' + exam.max + ' per subject' : ''}</span>
    </div>
    ${body}
  </section>`;
}

/* ------------------------------------------------------------------ */
/* Student view                                                        */
/* ------------------------------------------------------------------ */

function renderStudentShell(st) {
  const att = studentAttendance(st.id);
  const log = attendanceLog(st.id);
  const semSubjects = subjectsOf(st.cls);
  const examsWithData = state.exams.filter((ex) => {
    for (const sub of semSubjects) {
      const rec = state.marks[marksKey(st.cls, sub.id, ex.id)];
      if (rec && rec[st.id] != null) return true;
    }
    return false;
  });
  let examId = viewState.studentView.examId;
  if (!examsWithData.some((e) => e.id === examId)) {
    const half = examsWithData.find((e) => e.id === 'half');
    examId = half ? half.id : examsWithData.length ? examsWithData[examsWithData.length - 1].id : state.exams[state.exams.length - 1].id;
    viewState.studentView.examId = examId;
  }
  const exam = examById(examId);
  const res = exam ? studentResult(st, exam) : null;
  const rankInfo = state.studentRank && exam ? state.studentRank[exam.id] || null : null;
  let myRank = rankInfo;
  if (!myRank && exam) {
    const rows = classResultRows(st.cls, exam).rows;
    const found = rows.find((x) => x.student.id === st.id);
    if (found) myRank = { rank: found.rank, total: rows.length };
  }

  const pctForDonut = att.pct == null ? 0 : clampPct(att.pct);
  const C = 2 * Math.PI * 58;
  const dashOffset = C * (1 - pctForDonut / 100);
  const ringClass = att.pct == null ? '' : att.pct >= 85 ? '' : att.pct >= 75 ? 'is-warn' : 'is-low';
  const note =
    att.pct == null
      ? 'No attendance record yet.'
      : att.pct >= 85
      ? 'Great attendance — keep it up.'
      : att.pct >= 75
      ? 'Good — keeping it above 85% is even better.'
      : 'Attendance is below 75% — please talk to your class teacher.';
  const attBadge =
    att.pct == null
      ? ''
      : att.pct >= 75
      ? '<span class="badge badge-good">On track</span>'
      : '<span class="badge badge-low">Low attendance</span>';

  const recentHtml = log.length
    ? `<div class="att-log">${log
        .slice(0, 14)
        .map(
          (x) => `<div class="att-log-row"><span>${esc(fmtDate(x.date))}</span><span class="badge ${x.status === 'P' ? 'badge-present' : 'badge-absent'}">${x.status === 'P' ? 'Present' : 'Absent'}</span></div>`
        )
        .join('')}</div>`
    : emptyBlock('No records yet', 'Attendance has not been marked yet.');

  const marksHtml = res
    ? `<div class="table-wrap"><table class="table table--cards">
        <thead><tr><th>Subject</th><th class="num">Marks</th><th class="num">%</th><th>Grade</th></tr></thead>
        <tbody>
          ${res.rows
            .map(
              (r) => `<tr>
              <td data-label="Subject"><strong>${esc(r.subject.code ? r.subject.code + ' · ' : '')}${esc(r.subject.name)}</strong></td>
              <td class="num" data-label="Marks">${fmtMarks(r.marks)} / ${exam.max}</td>
              <td class="num" data-label="Percentage">${pctText(r.pct)}</td>
              <td data-label="Grade">${gradeFor(r.pct)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table></div>
      <div class="result-total">
        <div><span>Total</span><b>${fmtMarks(res.total)} / ${fmtMarks(res.maxTotal)}</b></div>
        <div><span>Percentage</span><b>${pctText(res.pct)}</b></div>
        ${myRank ? `<div><span>Class rank</span><b>#${myRank.rank} / ${myRank.total}</b></div>` : ''}
        <div><span>Result</span><b>${res.pass ? 'Pass' : 'Needs improvement'}</b></div>
      </div>
      ${res.failed ? `<p class="att-note" style="margin-top:10px">${res.failed} subject${res.failed > 1 ? 's are' : ' is'} below 33% — please talk to your teacher.</p>` : ''}`
    : emptyBlock('No marks yet', 'Your result will appear here once your teacher enters marks.');

  const firstName = st.name.split(' ')[0];

  return `
  <div class="student-shell">
    <header class="student-top">
      <div class="brand-top">
        <span class="brand-mark">${icon('book', 20)}</span>
        <div class="brand-text">
          <div class="brand-name" title="${esc(state.school.name)}">${esc(state.school.name)}</div>
          <div class="brand-tag">${esc(state.school.dept)} · ${esc(state.school.tagline)}</div>
        </div>
      </div>
      <div class="student-user">
        <div class="who"><strong>${esc(st.name)}</strong><span>${esc(st.cls)} · Roll ${st.roll}</span></div>
        <span class="avatar avatar-b">${initials(st.name)}</span>
        <button type="button" class="icon-btn" data-action="logout" aria-label="Log out">${icon('logout', 20)}</button>
      </div>
    </header>

    <main class="student-main">
      <div class="page-head reveal" style="--i:0">
        <div>
          <h1>Hello, ${esc(firstName)}</h1>
          <p class="page-sub">${esc(st.cls)} · Roll ${st.roll} — your attendance and marks in one place.</p>
        </div>
      </div>

      <div class="two-col">
        <section class="sheet reveal" style="--i:1">
          <div class="sheet-head">
            <h2>Attendance</h2>
            ${attBadge}
          </div>
          <div class="att-sheet">
            <div class="donut-wrap" role="img" aria-label="Attendance ${pctText(att.pct)}">
              <svg class="donut" viewBox="0 0 140 140" aria-hidden="true">
                <circle class="donut-bg" cx="70" cy="70" r="58"></circle>
                <circle class="donut-fill ${ringClass}" cx="70" cy="70" r="58" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"></circle>
              </svg>
              <div class="donut-center">
                <strong>${att.pct == null ? '—' : Math.round(att.pct) + '%'}</strong>
                <span>attendance</span>
              </div>
            </div>
            <div class="att-facts">
              <div class="pills">
                <span class="badge badge-present">Present ${att.present}</span>
                <span class="badge badge-absent">Absent ${att.absent}</span>
                <span class="badge badge-neutral">${att.total} days</span>
              </div>
              <p class="att-note">${esc(note)}</p>
            </div>
          </div>
        </section>

        <section class="sheet reveal" style="--i:2">
          <div class="sheet-head">
            <h2>Recent attendance</h2>
            <span class="sheet-note">Last ${Math.min(log.length, 14)} days</span>
          </div>
          ${recentHtml}
        </section>
      </div>

      <section class="sheet reveal" style="--i:3">
        <div class="sheet-head">
          <h2>Marks &amp; result</h2>
          ${
            examsWithData.length
              ? `<select class="select" style="width:auto;min-width:170px" data-change="student-exam" aria-label="Select exam">
              ${examsWithData.map((e) => `<option value="${esc(e.id)}" ${e.id === examId ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}
            </select>`
              : ''
          }
        </div>
        ${marksHtml}
      </section>
    </main>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Setup — subjects & semesters manager                                */
/* ------------------------------------------------------------------ */

function renderManage() {
  const semList = semesterOptions();
  const filterSem = viewState.manage.sem;
  const subjects = state.subjects
    .filter((s) => filterSem === 'all' || s.sem === filterSem)
    .slice()
    .sort((a, b) => {
      const sa = semList.indexOf(a.sem);
      const sb = semList.indexOf(b.sem);
      if (sa !== sb) return (sa < 0 ? 99 : sa) - (sb < 0 ? 99 : sb);
      return String(a.code || '').localeCompare(String(b.code || ''), 'en', { numeric: true }) || a.name.localeCompare(b.name);
    });

  const semRows = semList
    .map((sem) => {
      const subCount = state.subjects.filter((s) => s.sem === sem).length;
      const stuCount = state.students.filter((s) => s.cls === sem).length;
      const inUse = subCount + stuCount > 0;
      return `<div class="sem-row">
        <span class="sem-name">${esc(sem)}</span>
        <span class="sem-meta">${subCount} subject${subCount === 1 ? '' : 's'} · ${stuCount} student${stuCount === 1 ? '' : 's'}</span>
        <button type="button" class="icon-btn danger" data-action="semester-delete" data-sem="${esc(sem)}" aria-label="Delete ${esc(sem)}" title="${inUse ? 'Remove this semester\'s subjects and students first' : 'Delete ' + esc(sem)}" ${inUse ? 'disabled' : ''}>${icon('trash', 18)}</button>
      </div>`;
    })
    .join('');

  const subjectRows = subjects
    .map(
      (sub) => `<tr>
        <td data-label="Code"><strong>${esc(sub.code || '—')}</strong></td>
        <td data-label="Subject">${esc(sub.name)}</td>
        <td data-label="Semester">${esc(sub.sem)}</td>
        <td class="row-actions-cell" data-label="Actions">
          <div class="row-actions">
            <button type="button" class="icon-btn" data-action="subject-edit" data-id="${esc(sub.id)}" aria-label="Edit ${esc(sub.name)}">${icon('edit', 18)}</button>
            <button type="button" class="icon-btn danger" data-action="subject-delete" data-id="${esc(sub.id)}" aria-label="Delete ${esc(sub.name)}">${icon('trash', 18)}</button>
          </div>
        </td>
      </tr>`
    )
    .join('');

  return `
  <div class="page-head reveal" style="--i:0">
    <div>
      <h1>Setup</h1>
      <p class="page-sub">Manage subjects and semesters here — changes apply to attendance, marks, and results immediately.</p>
    </div>
    <div class="page-actions">
      <button type="button" class="btn btn-primary" data-action="subject-add">${icon('plus', 18)} Add subject</button>
    </div>
  </div>

  <section class="sheet reveal" style="--i:1">
    <div class="sheet-head">
      <h2>Semesters</h2>
      <span class="sheet-note">Add a new semester; only an empty semester can be deleted</span>
    </div>
    <form class="inline-form" data-form="semester-add" novalidate>
      <input id="new-sem-input" type="text" placeholder="e.g. 9th Semester" maxlength="20" autocomplete="off" aria-label="New semester name" />
      <button type="submit" class="btn btn-ghost">${icon('plus', 18)} Add semester</button>
    </form>
    <div class="sem-list">${semRows}</div>
  </section>

  <section class="sheet reveal" style="--i:2">
    <div class="sheet-head">
      <h2>Subjects</h2>
      <span class="sheet-note">${subjects.length} of ${state.subjects.length} subjects</span>
    </div>
    <div class="toolbar" style="margin-bottom:14px">
      <select class="select" data-change="manage-sem-filter" aria-label="Filter subjects by semester">
        <option value="all" ${filterSem === 'all' ? 'selected' : ''}>All semesters</option>
        ${semList.map((sem) => `<option value="${esc(sem)}" ${filterSem === sem ? 'selected' : ''}>${esc(sem)}</option>`).join('')}
      </select>
      <span class="count-note">${filterSem === 'all' ? 'All subjects' : esc(filterSem)}</span>
    </div>
    ${
      subjects.length
        ? `<div class="table-wrap"><table class="table table--cards">
        <thead><tr><th>Code</th><th>Subject</th><th>Semester</th><th><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${subjectRows}</tbody>
      </table></div>`
        : emptyBlock(
            'No subjects found',
            filterSem === 'all' ? 'No subjects have been added yet.' : `No subjects in ${filterSem} yet — use Add subject.`,
            '<button type="button" class="btn btn-primary" data-action="subject-add">Add subject</button>'
          )
    }
  </section>`;
}

async function addSemester(form) {
  const input = form.querySelector('#new-sem-input');
  const raw = input ? input.value.trim().replace(/\s+/g, ' ').slice(0, 30) : '';
  if (!raw) {
    toast('Enter a semester name', 'error');
    if (input) input.focus();
    return;
  }
  if (semesterOptions().some((s) => s.toLowerCase() === raw.toLowerCase())) {
    toast('This semester already exists', 'error');
    if (input) input.focus();
    return;
  }
  const before = JSON.parse(JSON.stringify(state));
  state.semesters = [...semesterOptions(), raw];
  state.semesters = semesterOptions();
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    toast('Could not save — please try again', 'error');
    return;
  }
  toast(`${raw} added`);
  render();
}

async function deleteSemester(name) {
  const subCount = state.subjects.filter((s) => s.sem === name).length;
  const stuCount = state.students.filter((s) => s.cls === name).length;
  if (subCount || stuCount) {
    toast(`Remove this semester's ${subCount} subject${subCount === 1 ? '' : 's'} and ${stuCount} student${stuCount === 1 ? '' : 's'} first`, 'error');
    return;
  }
  const before = JSON.parse(JSON.stringify(state));
  state.semesters = semesterOptions().filter((s) => s !== name);
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    toast('Could not delete — please try again', 'error');
    return;
  }
  if (viewState.manage.sem === name) viewState.manage.sem = 'all';
  toast(`${name} deleted`);
  render();
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

function closeModal() {
  modal = null;
  renderModal();
}

function renderModal() {
  const root = $('#modal-root');
  if (!root) return;
  if (!modal) {
    root.innerHTML = '';
    return;
  }
  if (modal.type === 'student') {
    const editing = modal.id ? studentById(modal.id) : null;
    if (modal.id && !editing) {
      closeModal();
      return;
    }
    const classList = classes();
    const prefillCls = editing ? editing.cls : viewState.students.cls !== 'all' && classList.includes(viewState.students.cls) ? viewState.students.cls : defaultClass() || '';
    root.innerHTML = `
    <div class="modal-backdrop" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <h2 id="modal-title">${editing ? 'Edit student' : 'Add student'}</h2>
        <form class="modal-form" data-form="student-save" novalidate>
          <div class="field"><label for="modal-name">Full name</label><input id="modal-name" type="text" value="${esc(editing ? editing.name : '')}" autocomplete="off" required /></div>
          <div class="form-row">
            <div class="field">
              <label for="modal-cls">Class</label>
              <select id="modal-cls">${classList.map((c) => `<option value="${esc(c)}" ${c === prefillCls ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
            </div>
            <div class="field"><label for="modal-roll">Roll number</label><input id="modal-roll" type="number" min="1" step="1" inputmode="numeric" value="${editing ? editing.roll : ''}" required /></div>
          </div>
          <div class="form-row">
            <div class="field"><label for="modal-guardian">Guardian name (optional)</label><input id="modal-guardian" type="text" value="${esc(editing ? editing.guardian : '')}" /></div>
            <div class="field"><label for="modal-phone">Phone (optional)</label><input id="modal-phone" type="text" inputmode="tel" value="${esc(editing ? editing.phone : '')}" /></div>
          </div>
          <div class="form-error" id="modal-error" role="alert"></div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-action="modal-close">Cancel</button>
            <button type="submit" class="btn btn-primary">${editing ? 'Save changes' : 'Add student'}</button>
          </div>
        </form>
      </div>
    </div>`;
    const first = root.querySelector('#modal-name');
    if (first) first.focus();
    return;
  }

  if (modal.type === 'subject') {
    const editing = modal.id ? subjectById(modal.id) : null;
    if (modal.id && !editing) {
      closeModal();
      return;
    }
    const semOpts = semesterOptions();
    const prefillSem = editing ? editing.sem : viewState.manage.sem !== 'all' && semOpts.includes(viewState.manage.sem) ? viewState.manage.sem : semOpts[0] || '';
    root.innerHTML = `
    <div class="modal-backdrop" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <h2 id="modal-title">${editing ? 'Edit subject' : 'Add subject'}</h2>
        <form class="modal-form" data-form="subject-save" novalidate>
          <div class="field"><label for="modal-sub-name">Subject name</label><input id="modal-sub-name" type="text" value="${esc(editing ? editing.name : '')}" placeholder="e.g. Computer Networks" maxlength="60" autocomplete="off" required /></div>
          <div class="form-row">
            <div class="field"><label for="modal-sub-code">Subject code (optional)</label><input id="modal-sub-code" type="text" value="${esc(editing ? editing.code : '')}" placeholder="e.g. CS-506" maxlength="20" autocomplete="off" /></div>
            <div class="field"><label for="modal-sub-sem">Semester</label><select id="modal-sub-sem" ${editing ? 'disabled' : ''}>${semOpts.map((s) => `<option value="${esc(s)}" ${s === prefillSem ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
          </div>
          ${editing ? '<p class="hint">To change the semester, delete this subject and add it again.</p>' : ''}
          <div class="form-error" id="modal-error" role="alert"></div>
          <div class="modal-foot">
            <button type="button" class="btn btn-ghost" data-action="modal-close">Cancel</button>
            <button type="submit" class="btn btn-primary">${editing ? 'Save changes' : 'Add subject'}</button>
          </div>
        </form>
      </div>
    </div>`;
    const first = root.querySelector('#modal-sub-name');
    if (first) first.focus();
    return;
  }

  if (modal.type === 'confirm') {
    let title = '';
    let text = '';
    let confirmLabel = 'Confirm';
    let action = '';
    let danger = true;
    if (modal.kind === 'delete-student') {
      const st = studentById(modal.id);
      if (!st) {
        closeModal();
        return;
      }
      title = `Delete ${st.name}?`;
      text = `${st.cls}, Roll ${st.roll}. All of this student's attendance and marks entries will also be deleted.`;
      confirmLabel = 'Delete student';
      action = 'confirm-delete-student';
    } else if (modal.kind === 'delete-subject') {
      const sub = subjectById(modal.id);
      if (!sub) {
        closeModal();
        return;
      }
      title = `Delete ${sub.name}?`;
      text = `${sub.code ? sub.code + ' · ' : ''}${sub.sem}. All marks entries for this subject will also be deleted.`;
      confirmLabel = 'Delete subject';
      action = 'confirm-delete-subject';
    } else if (modal.kind === 'reset') {
      title = 'Reset demo data?';
      text = 'All students, attendance, and marks will be reset to sample data. This cannot be undone.';
      confirmLabel = 'Reset demo data';
      action = 'confirm-reset';
    }
    root.innerHTML = `
    <div class="modal-backdrop" data-action="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <h2 id="modal-title">${esc(title)}</h2>
        <p>${esc(text)}</p>
        <div class="modal-foot">
          <button type="button" class="btn btn-ghost" data-action="modal-close">Cancel</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="${action}" ${modal.id ? `data-id="${esc(modal.id)}"` : ''}>${esc(confirmLabel)}</button>
        </div>
      </div>
    </div>`;
    const lastBtn = root.querySelector('.modal-foot .btn:last-child');
    if (lastBtn) lastBtn.focus();
  }
}

async function saveStudentForm(form) {
  const errEl = form.querySelector('#modal-error');
  const name = form.querySelector('#modal-name').value.trim();
  const cls = form.querySelector('#modal-cls').value;
  const rollRaw = form.querySelector('#modal-roll').value.trim();
  const roll = Number(rollRaw);
  const guardian = form.querySelector('#modal-guardian').value.trim();
  const phone = form.querySelector('#modal-phone').value.trim();
  const fail = (msg) => {
    errEl.textContent = msg;
    return false;
  };
  if (!name) return fail("Enter the student's name.");
  if (!classes().includes(cls)) return fail('Select a class.');
  if (!rollRaw || !Number.isFinite(roll) || roll < 1 || !Number.isInteger(roll)) {
    return fail('Roll number must be a whole number of 1 or more.');
  }
  const editingId = modal && modal.id;
  const dup = state.students.find((s) => s.cls === cls && s.roll === roll && s.id !== editingId);
  if (dup) return fail(`Roll number ${roll} in ${cls} is already used by ${dup.name}.`);

  const before = JSON.parse(JSON.stringify(state));
  if (editingId) {
    const st = studentById(editingId);
    if (!st) return fail('This student no longer exists.');
    Object.assign(st, { name, cls, roll, guardian, phone });
  } else {
    state.students.push({ id: uid('s'), name, cls, roll, guardian, phone });
  }
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    return fail('Could not save — please try again.');
  }
  modal = null;
  renderModal();
  toast(editingId ? 'Student updated' : 'Student added');
  render();
  return true;
}

async function saveSubjectForm(form) {
  const errEl = form.querySelector('#modal-error');
  const name = form.querySelector('#modal-sub-name').value.trim();
  const code = form.querySelector('#modal-sub-code').value.trim();
  const editingId = modal && modal.id;
  const editing = editingId ? subjectById(editingId) : null;
  const sem = editing ? editing.sem : form.querySelector('#modal-sub-sem').value;
  const fail = (msg) => {
    errEl.textContent = msg;
    return false;
  };
  if (!name) return fail('Enter the subject name.');
  if (!semesterOptions().includes(sem)) return fail('Select a semester.');
  const dupeName = state.subjects.find((s) => s.sem === sem && s.id !== editingId && s.name.trim().toLowerCase() === name.toLowerCase());
  if (dupeName) return fail(`"${name}" already exists in ${sem}.`);
  if (code) {
    const dupeCode = state.subjects.find((s) => s.sem === sem && s.id !== editingId && (s.code || '').trim().toLowerCase() === code.toLowerCase());
    if (dupeCode) return fail(`Code ${code} in ${sem} is already used by ${dupeCode.name}.`);
  }
  const before = JSON.parse(JSON.stringify(state));
  if (editing) {
    Object.assign(editing, { name, code });
  } else {
    state.subjects.push({ id: uid('sub'), code, name, sem });
  }
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    return fail('Could not save — please try again.');
  }
  modal = null;
  renderModal();
  toast(editingId ? 'Subject updated' : 'Subject added');
  render();
  return true;
}

async function confirmDeleteSubject(id) {
  const sub = subjectById(id);
  if (!sub) {
    closeModal();
    return;
  }
  const before = JSON.parse(JSON.stringify(state));
  state.subjects = state.subjects.filter((s) => s.id !== id);
  for (const key of Object.keys(state.marks)) {
    const parts = key.split('|');
    if (parts[1] === id) delete state.marks[key];
  }
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    modal = null;
    renderModal();
    toast('Could not delete — please try again', 'error');
    return;
  }
  modal = null;
  renderModal();
  marksCtx = { key: null, saved: {}, draft: {} };
  if (viewState.marks.subjectId === id) viewState.marks.subjectId = null;
  toast(`${sub.name} deleted`);
  render();
}

async function confirmDeleteStudent(id) {
  const st = studentById(id);
  if (!st) {
    closeModal();
    return;
  }
  const before = JSON.parse(JSON.stringify(state));
  state.students = state.students.filter((s) => s.id !== id);
  for (const key of Object.keys(state.attendance)) {
    delete state.attendance[key][id];
    if (!Object.keys(state.attendance[key]).length) delete state.attendance[key];
  }
  for (const key of Object.keys(state.marks)) {
    delete state.marks[key][id];
    if (!Object.keys(state.marks[key]).length) delete state.marks[key];
  }
  try {
    await API.saveState(state);
  } catch (err) {
    state = before;
    modal = null;
    renderModal();
    toast('Could not delete — please try again', 'error');
    return;
  }
  modal = null;
  renderModal();
  attCtx = { key: null, saved: {}, draft: {} };
  marksCtx = { key: null, saved: {}, draft: {} };
  toast(`${st.name} deleted`);
  render();
}

async function confirmReset() {
  try {
    const fresh = await API.reset();
    state = fresh;
  } catch (err) {
    modal = null;
    renderModal();
    toast('Could not reset — please try again', 'error');
    return;
  }
  modal = null;
  renderModal();
  attCtx = { key: null, saved: {}, draft: {} };
  marksCtx = { key: null, saved: {}, draft: {} };
  viewState.att = { cls: null, date: null };
  viewState.marks = { cls: null, subjectId: null, examId: null };
  viewState.results = { cls: null, examId: null };
  viewState.students.cls = 'all';
  viewState.manage.sem = 'all';
  viewState.studentView.examId = null;
  toast('Demo data reset');
  render();
}

/* ------------------------------------------------------------------ */
/* Main render                                                         */
/* ------------------------------------------------------------------ */

function render() {
  const app = $('#app');
  if (!session) {
    app.innerHTML = renderLogin();
    renderModal();
    return;
  }
  if (!state) {
    app.innerHTML = '<div class="boot">Loading portal…</div>';
    return;
  }
  if (session.user && session.user.role === 'student') {
    const st = studentById(session.user.studentId);
    if (!st) {
      logout();
      return;
    }
    app.innerHTML = renderStudentShell(st);
    renderModal();
    return;
  }
  app.innerHTML = renderShell();
  renderModal();
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'modal-backdrop') {
    if (e.target === el) closeModal();
    return;
  }

  switch (action) {
    case 'toggle-pw': {
      const input = document.getElementById(el.dataset.target);
      if (!input) break;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      el.innerHTML = icon(show ? 'eyeOff' : 'eye', 20);
      el.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      el.setAttribute('title', show ? 'Hide password' : 'Show password');
      input.focus();
      break;
    }
    case 'auth-forgot': {
      const typed = $('#login-id') ? $('#login-id').value.trim() : '';
      viewState.auth = { screen: 'forgot', loginId: typed, resetInfo: null, notice: '' };
      render();
      const f = $('#forgot-id');
      if (f) f.focus();
      break;
    }
    case 'auth-back': {
      const prev = viewState.auth && viewState.auth.screen;
      const lid = (viewState.auth && viewState.auth.loginId) || '';
      const notice = prev === 'done' ? 'Password updated successfully. Sign in with your new password.' : '';
      viewState.auth = { screen: 'login', loginId: lid, resetInfo: null, notice };
      render();
      const f = $('#login-id');
      if (f) f.focus();
      break;
    }
    case 'logout':
      logout();
      break;
    case 'nav':
      view = el.dataset.view;
      render();
      window.scrollTo(0, 0);
      break;
    case 'go-attendance':
      view = 'attendance';
      viewState.att.date = todayISO();
      render();
      window.scrollTo(0, 0);
      break;
    case 'go-marks':
      view = 'marks';
      render();
      window.scrollTo(0, 0);
      break;
    case 'go-results':
      viewState.results.cls = el.dataset.cls || viewState.results.cls;
      viewState.results.examId = el.dataset.exam || viewState.results.examId;
      view = 'results';
      render();
      window.scrollTo(0, 0);
      break;
    case 'go-marks-with':
      viewState.marks.cls = el.dataset.cls || viewState.marks.cls;
      viewState.marks.examId = el.dataset.exam || viewState.marks.examId;
      view = 'marks';
      render();
      window.scrollTo(0, 0);
      break;
    case 'nav-att':
      view = 'attendance';
      if (el.dataset.cls) viewState.att.cls = el.dataset.cls;
      viewState.att.date = todayISO();
      render();
      window.scrollTo(0, 0);
      break;
    case 'student-add':
      modal = { type: 'student', id: null };
      renderModal();
      break;
    case 'student-edit':
      modal = { type: 'student', id: el.dataset.id };
      renderModal();
      break;
    case 'student-delete':
      modal = { type: 'confirm', kind: 'delete-student', id: el.dataset.id };
      renderModal();
      break;
    case 'subject-add':
      modal = { type: 'subject', id: null };
      renderModal();
      break;
    case 'subject-edit':
      modal = { type: 'subject', id: el.dataset.id };
      renderModal();
      break;
    case 'subject-delete':
      modal = { type: 'confirm', kind: 'delete-subject', id: el.dataset.id };
      renderModal();
      break;
    case 'semester-delete':
      deleteSemester(el.dataset.sem);
      break;
    case 'reset-open':
      modal = { type: 'confirm', kind: 'reset' };
      renderModal();
      break;
    case 'modal-close':
      closeModal();
      break;
    case 'confirm-delete-student':
      confirmDeleteStudent(el.dataset.id);
      break;
    case 'confirm-delete-subject':
      confirmDeleteSubject(el.dataset.id);
      break;
    case 'confirm-reset':
      confirmReset();
      break;
    case 'att-mark':
      attMark(el.dataset.sid, el.dataset.val);
      break;
    case 'att-all':
      attMarkAll(el.dataset.val);
      break;
    case 'att-today':
      viewState.att.date = todayISO();
      render();
      break;
    case 'att-open':
      viewState.att.date = el.dataset.date;
      render();
      break;
    case 'att-save':
      saveAttendance();
      break;
    case 'marks-save':
      saveMarks();
      break;
    case 'retry-boot':
      boot();
      break;
    default:
      break;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (!el) return;
  const what = el.dataset.change;
  const val = el.value;

  switch (what) {
    case 'students-cls':
      viewState.students.cls = val;
      render();
      break;
    case 'att-cls':
      viewState.att.cls = val;
      render();
      break;
    case 'att-date':
      viewState.att.date = val || todayISO();
      render();
      break;
    case 'marks-cls':
      viewState.marks.cls = val;
      render();
      break;
    case 'marks-subject':
      viewState.marks.subjectId = val;
      render();
      break;
    case 'marks-exam':
      viewState.marks.examId = val;
      render();
      break;
    case 'results-cls':
      viewState.results.cls = val;
      render();
      break;
    case 'results-exam':
      viewState.results.examId = val;
      render();
      break;
    case 'student-exam':
      viewState.studentView.examId = val;
      render();
      break;
    case 'manage-sem-filter':
      viewState.manage.sem = val;
      render();
      break;
    default:
      break;
  }
});

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-input]');
  if (!el) return;
  const what = el.dataset.input;

  if (what === 'student-search') {
    viewState.students.search = el.value;
    render();
    const inp = $('#student-search');
    if (inp) {
      inp.focus();
      const len = inp.value.length;
      try {
        inp.setSelectionRange(len, len);
      } catch (err) {
        /* search inputs may not support selection range in some browsers */
      }
    }
  } else if (what === 'marks-input') {
    marksInputChanged(el.dataset.sid, el.value, el);
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  if (kind === 'login') doLoginSubmit(form);
  else if (kind === 'forgot') doForgotSubmit(form);
  else if (kind === 'reset') doResetSubmit(form);
  else if (kind === 'student-save') saveStudentForm(form);
  else if (kind === 'subject-save') saveSubjectForm(form);
  else if (kind === 'semester-add') addSemester(form);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modal) closeModal();
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  const app = $('#app');
  app.innerHTML = '<div class="boot">Loading portal…</div>';
  session = readSession();
  if (session && (!session.token || !session.user)) {
    session = null;
    writeSession(null);
  }
  if (session) {
    try {
      state = await API.getState();
      if (session.user.role === 'student') viewState.studentView.examId = null;
      render();
      return;
    } catch (err) {
      if (err && (err.status === 401 || err.status === 403)) {
        session = null;
        writeSession(null);
        state = null;
        resetAuthState('login', '', 'Your session has expired. Please sign in again.');
      } else {
        app.innerHTML = `<div class="boot"><div style="display:grid;gap:14px;justify-items:center;text-align:center"><p style="color:var(--moss)">The portal could not be loaded. Please try again.</p><button type="button" class="btn btn-primary" data-action="retry-boot">Try again</button></div></div>`;
        return;
      }
    }
  }
  await loadPublicInfo();
  render();
}

boot();```

---

## 6. Project configuration files

### 6.1 `package.json`

Create `package.json` in the project root and paste:

```json
{
  "name": "attendance-portal",
  "version": "1.0.0",
  "private": true,
  "description": "Student Attendance & Marks Portal — zero-dependency Node.js app",
  "main": "server.js",
  "scripts": {
    "start": "node server.js"
  },
  "engines": {
    "node": ">=18"
  }
}```

### 6.2 `.gitignore`

Create `.gitignore` in the project root and paste:

```text
node_modules/
data/portal.json
data/portal.json.tmp
.env```

### 6.3 `.env.example` (optional reference — do not put real keys here)

```text
# Optional: use a free Supabase Postgres database for cloud storage.
# Leave these unset to store data in data/portal.json locally.
# Never commit real keys — set them in Render's Environment Variables instead.
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_KEY=your-service-role-key
# SUPABASE_TABLE=portal_state
# PORT=4173
# AUTH_SECRET=any-long-random-string   (keeps login sessions valid across server restarts)```

### 6.4 `README.md`

Create `README.md` in the project root and paste:

~~~markdown
# Barkatullah University Institute of Technology (CSE) — Student Attendance & Marks Portal

Zero-dependency Node app: Node HTTP server + JSON file storage + vanilla JS frontend. No `npm install` needed.

## Run it in VS Code (step by step)

1. Install **Node.js 18 or newer** from https://nodejs.org if you don't have it. Check in a terminal: `node -v`.
2. Unzip this project folder and open it in VS Code: **File → Open Folder… → attendance-portal**.
3. Open the VS Code terminal: **Terminal → New Terminal** (or press `` Ctrl + ` ``).
4. Start the server:
