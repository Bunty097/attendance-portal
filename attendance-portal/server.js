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
function normalizeSupabaseUrl(raw) {
  let url = String(raw || '').trim().replace(/^['"]+|['"]+$/g, '').replace(/\/+$/, '');
  url = url.replace(/\/rest\/v1$/i, '').replace(/\/rest$/i, '').replace(/\/+$/, '');
  return url;
}
const SUPABASE_URL = normalizeSupabaseUrl(process.env.SUPABASE_URL);
const SUPABASE_KEY = String(process.env.SUPABASE_KEY || '').trim().replace(/^['"]+|['"]+$/g, '');
const SUPABASE_TABLE = String(process.env.SUPABASE_TABLE || 'portal_state').trim().replace(/^['"]+|['"]+$/g, '') || 'portal_state';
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

// Safe summary for the login page (no personal data). Supports subject-wise keys (cls|subjectId|date) and legacy keys (cls|date).
function publicInfo(st) {
  const today = new Date().toISOString().slice(0, 10);
  const classList = Array.isArray(st.semesters) ? st.semesters.slice() : [];
  const byClass = classList.map((cls) => {
    const sts = (st.students || []).filter((x) => x.cls === cls);
    const stuIds = new Set(sts.map((x) => x.id));
    let present = 0;
    let absent = 0;
    for (const [key, rec] of Object.entries(st.attendance || {})) {
      const parts = key.split('|');
      const keyCls = parts[0];
      const keyDate = parts.length === 3 ? parts[2] : parts[1];
      if (keyCls !== cls || keyDate !== today || !rec) continue;
      for (const [sid, v] of Object.entries(rec)) {
        if (!stuIds.has(sid)) continue;
        if (v === 'P') present++;
        else if (v === 'A') absent++;
      }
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
  // Last 14 weekdays before today, plus today itself (kept compact per subject).
  const today = new Date();
  today.setUTCHours(12, 0, 0, 0);
  const dates = [];
  const cur = new Date(today);
  cur.setUTCDate(cur.getUTCDate() - 1);
  while (dates.length < 14) {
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

// Timetable subjects for 5th Semester with subject-wise faculty/teachers.
const SUBJECTS = [
  { id: 'cs501', code: 'CS-501', name: 'ML', sem: '5th Semester', teacher: 'Mrs. Neha Lidhoriya' },
  { id: 'cs502', code: 'CS-502', name: 'IEBO', sem: '5th Semester', teacher: 'Prof. A. Sharma' },
  { id: 'cs503', code: 'CS-503', name: 'OS', sem: '5th Semester', teacher: 'Prof. R. Verma' },
  { id: 'cs504', code: 'CS-504', name: 'CGM', sem: '5th Semester', teacher: 'Prof. S. Gupta' },
  { id: 'cs505', code: 'CS-505', name: 'Core Elective 1', sem: '5th Semester', teacher: 'Prof. P. Singh' },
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

  // Subject-wise attendance: key = "5th Semester|cs501|2026-12-21"
  const attendance = {};
  const dates = seedDates();
  for (const subject of SUBJECTS) {
    for (const date of dates) {
      const records = {};
      const dayFactor = 0.92 + rnd() * 0.08;
      for (const t of traits) {
        records[t.id] = rnd() < t.attP * dayFactor ? 'P' : 'A';
      }
      attendance[CLASS_NAME + '|' + subject.id + '|' + date] = records;
    }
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
      teacherName: 'Neha Lidhoriya',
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
    let hint = '';
    try {
      const parsed = JSON.parse(text);
      const code = parsed && parsed.code ? String(parsed.code) : '';
      const msg = parsed && parsed.message ? String(parsed.message) : '';
      if (code === 'PGRST125') {
        hint = 'SUPABASE_URL is wrong. Use only the Project URL like https://your-project.supabase.co (no /rest/v1 at the end), then redeploy.';
      } else if (code === 'PGRST205' || code === '42P01' || /portal_state/.test(msg) && /does not exist|schema cache/i.test(msg)) {
        hint = 'the portal_state table was not found. Run the SQL from the guide in Supabase → SQL Editor.';
      } else if (res.status === 401 || res.status === 403 || /api key|jwt/i.test(msg)) {
        hint = 'check SUPABASE_KEY — use the service_role key from Supabase → Project Settings → API.';
      }
    } catch (err) {
      /* not JSON — keep the plain message */
    }
    if (hint) throw new Error('Database error (' + res.status + '): ' + hint);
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
    const teacher = cleanStr(s.teacher, 60);
    if (id && name) out.subjects.push({ id, code, name, sem, teacher });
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

  const subjectIds = new Set(out.subjects.map((s) => s.id));
  const examIds = new Set(out.exams.map((e) => e.id));

  // Accepts both subject-wise keys (cls|subjectId|YYYY-MM-DD) and legacy keys (cls|YYYY-MM-DD).
  if (input.attendance && typeof input.attendance === 'object') {
    for (const [key, rec] of Object.entries(input.attendance)) {
      const parts = key.split('|');
      const isSubjectKey = parts.length === 3 && parts[0] && subjectIds.has(parts[1]) && /^\d{4}-\d{2}-\d{2}$/.test(parts[2]);
      const isLegacyKey = parts.length === 2 && parts[0] && /^\d{4}-\d{2}-\d{2}$/.test(parts[1]);
      if (!isSubjectKey && !isLegacyKey) continue;
      if (!rec || typeof rec !== 'object') continue;
      const clean = {};
      for (const [sid, val] of Object.entries(rec)) {
        if (ids.has(sid) && (val === 'P' || val === 'A')) clean[sid] = val;
      }
      if (Object.keys(clean).length) out.attendance[key] = clean;
    }
  }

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

    if (pathname === '/api/auth/change' && req.method === 'POST') {
      const user = authenticate(req);
      if (!user) return sendJson(res, 401, { error: 'Please log in to continue.' });
      const body = await readBody(req);
      const currentPassword = String((body && body.currentPassword) || '');
      const newPassword = String((body && body.newPassword) || '');
      if (!currentPassword || !newPassword) return sendJson(res, 400, { error: 'Fill in all fields.' });
      if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
        return sendJson(res, 400, { error: 'Password must be at least 8 characters and include letters and numbers.' });
      }
      if (!verifyPassword(currentPassword, user)) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return sendJson(res, 400, { error: 'Current password is not correct.' });
      }
      if (verifyPassword(newPassword, user)) {
        return sendJson(res, 400, { error: 'New password must be different from the current password.' });
      }
      const pw = hashPassword(newPassword);
      user.salt = pw.salt;
      user.passwordHash = pw.passwordHash;
      user.pwVersion = (user.pwVersion || 1) + 1;
      resetCodes.delete(user.id);
      await storageSave(state);
      return sendJson(res, 200, { ok: true, token: signToken(user), user: publicUser(user) });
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
      const teacherUser = (clean.users || []).find((u) => u.role === 'teacher');
      if (teacherUser && clean.school && clean.school.teacherName) teacherUser.name = clean.school.teacherName;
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
});