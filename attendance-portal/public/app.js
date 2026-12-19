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
  async getState() {
    const res = await fetch('api/state', { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load state');
    return res.json();
  },
  async saveState(st) {
    const res = await fetch('api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(st),
    });
    if (!res.ok) throw new Error('Could not save state');
    return res.json();
  },
  async reset() {
    const res = await fetch('api/reset', { method: 'POST' });
    if (!res.ok) throw new Error('Could not reset');
    return res.json();
  },
};

/* ------------------------------------------------------------------ */
/* App state                                                           */
/* ------------------------------------------------------------------ */

const SESSION_KEY = 'sap_session_v4';
let memorySession = null;

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return memorySession;
  }
}

function writeSession(s) {
  memorySession = s;
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch (err) {
    /* storage blocked (e.g. sandboxed preview) — memory session still works */
  }
}

let state = null;
let session = null;
let view = 'dashboard';
let modal = null;
let toastTimer = null;

const viewState = {
  loginRole: 'teacher',
  loginCls: '',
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
/* Login                                                               */
/* ------------------------------------------------------------------ */

function renderLogin() {
  const role = viewState.loginRole;
  const classList = classes();
  if (!classList.includes(viewState.loginCls)) viewState.loginCls = defaultClass() || '';
  const today = todaySummary();
  const withStudents = today.byClass.filter((c) => c.total > 0);

  const liveRows = withStudents
    .map(
      (c) => `<div class="live-row"><span>${esc(c.cls)}</span><div class="live-track"><div class="live-fill" style="width:${c.pct == null ? 0 : Math.round(c.pct)}%"></div></div><strong>${c.pct == null ? '—' : Math.round(c.pct) + '%'}</strong></div>`
    )
    .join('');

  const sts = studentsOf(viewState.loginCls);
  const classOptions = classList
    .map((c) => `<option value="${esc(c)}" ${c === viewState.loginCls ? 'selected' : ''}>${esc(c)}</option>`)
    .join('');
  const studentOptions = sts.length
    ? sts.map((s) => `<option value="${esc(s.id)}">Roll ${s.roll} — ${esc(s.name)}</option>`).join('')
    : '<option value="">No students in this class</option>';

  const teacherForm = `
    <form class="login-form" data-form="login-teacher" novalidate>
      <div class="field"><label for="login-email">Email</label><input id="login-email" type="email" value="teacher@buit.ac.in" autocomplete="username" required /></div>
      <div class="field"><label for="login-pass">Password</label><input id="login-pass" type="password" value="demo1234" autocomplete="current-password" required /></div>
      <div class="form-error" id="login-error" role="alert"></div>
      <button class="btn btn-primary btn-block" type="submit">Log in to portal</button>
    </form>`;

  const studentForm = `
    <form class="login-form" data-form="login-student" novalidate>
      <div class="field"><label for="login-class">Class</label><select id="login-class" class="select" data-change="login-cls">${classOptions}</select></div>
      <div class="field"><label for="login-student">Student</label><select id="login-student" class="select">${studentOptions}</select></div>
      <div class="field"><label for="login-pass2">Password</label><input id="login-pass2" type="password" value="demo1234" autocomplete="current-password" required /></div>
      <div class="form-error" id="login-error" role="alert"></div>
      <button class="btn btn-primary btn-block" type="submit">Log in as student</button>
    </form>`;

  return `
  <div class="login">
    <section class="login-brand">
      <div class="brand-top">
        <span class="brand-mark">${icon('book', 24)}</span>
        <div>
          <div class="brand-name">${esc(state.school.name)}</div>
          <div class="brand-tag">${esc(state.school.dept)} · Session ${esc(state.school.session)}</div>
        </div>
      </div>
      <div>
        <h1 class="brand-title">From roll call to results, one portal.</h1>
        <p class="brand-sub">Take today's attendance, enter subject-wise marks, and follow every student's progress at a glance.</p>
      </div>
      <div class="brand-live">
        <h2>Today's register · ${esc(fmtDate(todayISO(), false))}</h2>
        ${liveRows || '<p class="brand-sub">No classes with students yet.</p>'}
        <div class="brand-tag">${state.students.length} students · ${classList.length} classes · ${state.subjects.length} subjects · sample data loaded</div>
      </div>
    </section>
    <section class="login-panel">
      <div class="login-card">
        <div>
          <h1>Log in to the portal</h1>
          <p class="lede" style="margin-top:6px">Teachers and admins manage the whole portal; students only see their own attendance and results.</p>
        </div>
        <div class="login-tabs" role="tablist" aria-label="Login role">
          <button type="button" class="login-tab ${role === 'teacher' ? 'is-active' : ''}" role="tab" aria-selected="${role === 'teacher'}" data-action="login-tab" data-role="teacher">Teacher / Admin</button>
          <button type="button" class="login-tab ${role === 'student' ? 'is-active' : ''}" role="tab" aria-selected="${role === 'student'}" data-action="login-tab" data-role="student">Student</button>
        </div>
        ${role === 'student' ? studentForm : teacherForm}
        <div class="login-foot">
          <span>Demo login — credentials are pre-filled, just click <strong>Log in</strong>.</span>
          <span>Data is saved on the server, so your changes stay after a refresh.</span>
        </div>
      </div>
    </section>
  </div>`;
}

function doTeacherLogin(form) {
  const email = form.querySelector('#login-email').value.trim();
  const pass = form.querySelector('#login-pass').value;
  const err = form.querySelector('#login-error');
  if (!email || !pass) {
    err.textContent = 'Enter both email and password.';
    return;
  }
  session = { role: 'teacher' };
  writeSession(session);
  view = 'dashboard';
  render();
}

function doStudentLogin(form) {
  const sid = form.querySelector('#login-student').value;
  const pass = form.querySelector('#login-pass2').value;
  const err = form.querySelector('#login-error');
  const st = studentById(sid);
  if (!st) {
    err.textContent = 'Select a class and a student first.';
    return;
  }
  if (!pass) {
    err.textContent = 'Enter the password (pre-filled for the demo).';
    return;
  }
  session = { role: 'student', studentId: st.id };
  writeSession(session);
  viewState.studentView.examId = null;
  render();
}

function logout() {
  session = null;
  writeSession(null);
  modal = null;
  renderModal();
  view = 'dashboard';
  attCtx = { key: null, saved: {}, draft: {} };
  marksCtx = { key: null, saved: {}, draft: {} };
  viewState.studentView.examId = null;
  viewState.loginRole = 'teacher';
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
  const classRows = exam ? classResultRows(st.cls, exam) : { rows: [] };
  const mine = classRows.rows.find((x) => x.student.id === st.id);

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
        ${mine ? `<div><span>Class rank</span><b>#${mine.rank} / ${classRows.rows.length}</b></div>` : ''}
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
  if (!state) {
    app.innerHTML = '<div class="boot">Loading portal…</div>';
    return;
  }
  if (!session) {
    app.innerHTML = renderLogin();
    renderModal();
    return;
  }
  if (session.role === 'student') {
    const st = studentById(session.studentId);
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
    case 'login-tab':
      viewState.loginRole = el.dataset.role === 'student' ? 'student' : 'teacher';
      render();
      break;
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
    case 'login-cls':
      viewState.loginCls = val;
      render();
      break;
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
  if (kind === 'login-teacher') doTeacherLogin(form);
  else if (kind === 'login-student') doStudentLogin(form);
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
  try {
    state = await API.getState();
  } catch (err) {
    app.innerHTML = `<div class="boot"><div style="display:grid;gap:14px;justify-items:center;text-align:center"><p style="color:var(--moss)">The portal could not be loaded. Please try again.</p><button type="button" class="btn btn-primary" data-action="retry-boot">Try again</button></div></div>`;
    return;
  }
  session = readSession();
  if (session && session.role === 'student' && !studentById(session.studentId)) {
    session = null;
    writeSession(null);
  }
  if (session && session.role !== 'student' && session.role !== 'teacher') {
    session = null;
    writeSession(null);
  }
  if (session && session.role === 'teacher') view = 'dashboard';
  render();
}

boot();
