# Barkatullah University Institute of Technology (CSE) — Student Attendance & Marks Portal

Zero-dependency Node app: Node HTTP server + JSON file storage + vanilla JS frontend. No `npm install` needed.

## Run it in VS Code (step by step)

1. Install **Node.js 18 or newer** from https://nodejs.org if you don't have it. Check in a terminal: `node -v`.
2. Unzip this project folder and open it in VS Code: **File → Open Folder… → attendance-portal**.
3. Open the VS Code terminal: **Terminal → New Terminal** (or press `` Ctrl + ` ``).
4. Start the server:

   ```
   node server.js
   ```

   You should see: `Attendance portal listening on http://0.0.0.0:4173`
5. Open **http://localhost:4173** in your browser (Chrome / Edge / Firefox).
6. Log in (real authentication — the server checks your ID and password):
   - **Teacher / Admin** — `teacher@buit.ac.in` / `Teacher@123`
   - **Student** — roll number `68`–`90` / `Student@123`
   - Use the eye button in the password field to show/hide the password, and **Forgot password?** for the reset flow (a 6-digit code is shown on screen in demo mode).
7. Stop the server with `Ctrl + C` in the terminal.

That's it — no build step, no packages to install.

## Useful details

- **Port:** default 4173. To change it:
  - macOS / Linux: `PORT=5000 node server.js`
  - Windows PowerShell: `$env:PORT=5000; node server.js`
- **Data:** everything is saved in `data/portal.json`. Delete that file (or click **Reset demo data** in the sidebar) to restore the sample data.
- **Internet:** only needed for the Google Fonts; offline it falls back to system fonts and still works.
- **Files:**
  - `server.js` — Node HTTP server + API + authentication + sample data
  - `public/index.html`, `public/styles.css`, `public/app.js` — the frontend
  - `data/portal.json` — saved data (auto-created on first run)
- **Demo data:** 23 students of 5th Semester (names from the practical attendance sheet, rolls 68–90), 5 subjects of 5th Semester from the Minor II timetable (CS-501 ML, CS-502 IEBO, CS-503 OS, CS-504 CGM, CS-505 Core Elective 1), 8 classes (1st Semester … 8th Semester), 3 exams (Unit Test 1, Half Yearly, Final Exam) with random marks and random attendance for the last 25 school days. The UI is fully English.
- **Setup page (teacher):** add/delete semesters, add/edit/delete subjects per semester (deleting a subject also removes its marks; semesters with subjects or students cannot be deleted).
- **Authentication:** passwords are stored as salted `scrypt` hashes in `state.users`; login returns a signed Bearer token (12 h). The login page does **not** display any demo ID or password — keep the credentials private. `/api/state` needs that token, only teachers can `PUT /api/state` or `POST /api/reset`, and student requests receive only their own attendance/marks (+ class rank). Forgot-password codes are generated for 10 minutes and shown on screen in demo mode (no email service). Set `AUTH_SECRET` env var to keep sessions valid across restarts.
- **API:** `GET /api/health`, `GET /api/public`, `POST /api/auth/login`, `POST /api/auth/forgot`, `POST /api/auth/reset`, `GET /api/state`, `PUT /api/state`, `POST /api/reset`.

## Deploy online with a free database (Supabase + Render)

See **GUIDE.md** in this folder for the full step-by-step guide (also covers where each file goes in VS Code). Short version:

1. Create a free project at https://supabase.com → SQL Editor → run:
   ```sql
   create table if not exists portal_state (
     id text primary key,
     data jsonb not null,
     updated_at timestamptz default now()
   );
   alter table portal_state enable row level security;
   ```
2. Copy **Project URL** and the **service_role** key from Supabase → Project Settings → API.
3. Push this folder to a GitHub repository.
4. Create a free **Web Service** on https://render.com from that repo: Runtime Node, Build Command `npm install`, Start Command `npm start`, Instance Type Free.
5. Add environment variables on Render: `SUPABASE_URL` (Project URL) and `SUPABASE_KEY` (service_role key).
6. Open the Render URL after it goes live — data now persists in Supabase even when the free server sleeps.

Without `SUPABASE_URL` / `SUPABASE_KEY` the app stores data locally in `data/portal.json` (that's how it runs on your laptop in VS Code).

## Running it on a hosting / always-on machine (optional)

On the GenTeam sandbox this same project runs under PM2:

```
pm2 start server.js --name attendance-portal --cwd /home/user/agent-state/projects/attendance-portal
gsk service-url --port 4173 --service_name "Student Attendance & Marks Portal"
```

Preview card in the task chat: `[preview:svc_0b5ee7ac1a07]`

Design plan: `~/agent-state/notes/design-attendance-portal.md`