# Google Meet AI Logger

> Automated corporate intelligence utility for video conference capture, AI-powered transcription, and enterprise workflow integration.

---

## Table of Contents

1. [Project Overview & Core Concept](#1--project-overview--core-concept)
2. [Architectural Evolution: From Bot to Extension](#2--architectural-evolution-from-bot-to-extension)
3. [Feature Matrix](#3--feature-matrix)
4. [System Topology & File Structure](#4--system-topology--file-structure)
5. [Configuration & Environment Variables](#5--configuration--environment-variables)

---

## 1. 🌟 Project Overview & Core Concept

Google Meet AI Logger is an end-to-end corporate meeting intelligence platform. It captures live Google Meet audio directly from the browser, streams it to a Node.js backend, and orchestrates an asynchronous AI pipeline that performs transcription, semantic analysis, participant tracking, and automated downstream integrations.

The system operates on a simple principle: the user joins a Google Meet call in their browser with a Chrome Extension installed. On a single click, the extension captures the mixed audio stream — combining internal system audio from other participants with the user's physical microphone input — uploads the recording to the backend, and the backend takes over from there. The backend persists the audio file, dispatches the recording to Google's Gemini AI model (`gemini-3.5-flash`) for transcription and analysis, stores all structured data in a local SQLite database via Prisma ORM, and optionally triggers Google Sheets attendance logging and Gmail outreach workflows. A self-contained dashboard UI, served directly from the Express server, provides instant access to meeting history, full transcripts, audio playback, and structured AI outputs — all accessible through a parameterized URL at `http://localhost:5000/index.html?meeting=<id>`.

The entire system is designed for local-first operation. No external hosting, no cloud storage, no third-party SaaS dependencies beyond the Gemini API and optional Google Workspace integrations. Data remains on the developer's machine.

---

## 2. ⏳ Architectural Evolution: From Bot to Extension

This project did not arrive at its current architecture by default. It underwent a significant structural pivot driven by fundamental engineering constraints that made the original approach untenable.

### Phase 1: The Headless Bot Approach

The original system was designed around a server-side browser automation bot built with Puppeteer. The architecture was conceptually straightforward: a Node.js server would receive a Google Meet URL, spawn a headless Chromium instance, navigate to the meeting link, programmatically authenticate with a Google account, join the call, and begin recording the audio stream server-side using Puppeteer's built-in media capture APIs. The recording would then be processed through the same AI pipeline.

This approach failed on every critical axis:

- **Anti-Bot Detection:** Google Meet actively detects and blocks automated browser sessions. Headless Chromium instances are fingerprinted through JavaScript environment probes, WebGL renderer signatures, and behavioral analysis. The bot was consistently detected and rejected.
- **Authentication Walls:** Google's OAuth2 login flow includes CAPTCHA challenges, two-factor authentication prompts, and device verification emails that cannot be reliably solved or completed by an automated server-side process.
- **CORS and Security Policies:** Google Meet's Content Security Policy and cross-origin resource restrictions prevented the headless browser from accessing the media APIs needed to capture audio programmatically.
- **Resource Overhead:** Each Puppeteer browser instance consumed 300–500 MB of RAM. Running multiple concurrent bot sessions quickly exhausted server resources, causing OOM kills and process instability.
- **Fragile Selectors:** Google Meet's DOM structure changes frequently and without notice. CSS selectors for UI elements (join buttons, mute controls, participant lists) broke on every Google update, requiring constant maintenance.
- **Local Chrome Path Dependencies:** Puppeteer relied on a specific Chromium binary path. On Windows, this path was brittle — tied to a specific user profile directory, subject to breakage on Chrome updates, and not portable across machines. The bot could not reliably locate or launch the browser binary.

### Phase 2: The Chrome Extension Pivot

The current architecture eliminates every one of those failure modes by moving audio capture from the server to the client. Instead of trying to join a meeting with an automated browser, the system leverages the user's own real, authenticated Chrome browser session. The client-side component is a Manifest V3 Chrome Extension that uses two privileged Chrome APIs:

- **`tabCapture` API:** Allows the extension to capture the audio output of the current Google Meet tab — the same audio the user hears — without requiring any screen-sharing permission prompts or DOM manipulation.
- **`offscreen` Document API:** Spawns a hidden, offscreen HTML5 document that instantiates an `AudioContext` to mix the captured tab audio with the user's physical microphone input in real time. This is necessary because the `tabCapture` API only captures tab output; microphone input requires a separate `getUserMedia` call. The offscreen document performs digital mixing of both streams into a single unified recording.
- **`storage` API:** Maintains persistent state across popup, background, and offscreen contexts (recording status, meeting URLs, timestamps).

The recording is then uploaded directly from the offscreen document to the backend API at `http://localhost:5000/api/upload-audio`. The backend receives the audio file, persists it to disk, and orchestrates the AI pipeline asynchronously — the user is free to leave the meeting immediately after upload completes.

The backend is now a lean, stateless REST API server. It has no browser automation dependencies, no Puppeteer, no Playwright, no headless Chromium. Its only responsibilities are: receive audio uploads, store files, call the Gemini API, persist structured results, serve the dashboard, and optionally trigger Google Workspace integrations.

---

## 3. 🎯 Feature Matrix

### Audio Capture & Mixing

Real-time digital mixing of two independent audio sources into a single `.webm` recording:

- **Tab Audio:** Internal system meeting audio — all other participants' voices, screen-share audio, and any audio playing within the Google Meet tab — captured via the `tabCapture` API.
- **Microphone Audio:** The user's physical microphone input, captured via `getUserMedia`, mixed into the same recording.
- **Mixing Engine:** An isolated offscreen HTML5 `AudioContext` combines both streams using `MediaStreamDestination` nodes. Both audio tracks are merged into a single composite `MediaStream` that is recorded as a `.webm` file.
- **Chrome AudioContext Requirement:** Chrome suspends `AudioContext` instances without a user gesture. The offscreen document explicitly calls `audioContext.resume()` on record start to ensure audio is actually captured — skipping this step produces silent recordings.

### AI Analytics Engine

The backend dispatches uploaded audio to Google's `gemini-3.5-flash` model via the `@google/genai` SDK. The AI pipeline performs:

- **Full Audio Transcription:** Verbatim transcription of all speech in the recording, with speaker attribution where identifiable.
- **Semantic Summary:** A condensed narrative summary of the meeting's key discussion points.
- **Action Items Extraction:** A structured list of tasks, owners, and deadlines identified during the meeting.
- **Key Deadlines:** Time-sensitive commitments extracted from the conversation.
- **Meeting Highlights:** Notable moments, decisions, or insights flagged for quick review.
- **Sentiment Analysis:** Overall tone and engagement assessment of the meeting.

### Persistent Data Store

All meeting data is persisted locally using Prisma ORM with a SQLite database backend (`prisma/dev.db`). The schema defines seven models:

| Model | Purpose |
|---|---|
| `Meeting` | Core record: URL, title, status, transcript, summary, highlights |
| `Participant` | Individual meeting attendees linked to a meeting |
| `MeetingEvent` | JOIN, LEAVE, CHAT, and SPEAKING events with timestamps |
| `ChatMessage` | Extracted in-meeting chat messages |
| `MeetingAnalytics` | Computed metrics: duration, action items, key deadlines |
| `GmailWatchState` | Gmail push notification watch state for attendance tracking |
| `User` | Google OAuth2 user accounts for Workspace integrations |

### Automated Workflow Orchestration

Post-processing handlers execute automatically after transcription completes:

- **Google Sheets Attendance:** The `sheets.service.ts` module formats meeting attendance data and appends rows to a configured Google Sheet, providing a persistent audit log of meeting participation.
- **Gmail Outreach:** The `gmail.service.ts` module sends automated post-meeting follow-up emails to attendees, optionally including meeting summaries and action items.
- **Attendance Sync:** The `attendance.manager.ts` orchestrator runs on a configurable cron schedule (default: every 5 minutes via `node-cron`) to synchronize recent meeting attendance across both Google Sheets and Gmail.

### Post-Meeting Dashboard UI

An interactive web portal served directly by the Express backend at `http://localhost:5000` provides:

- **Meeting List:** All historical meetings displayed in reverse-chronological order with title, date, status, and duration.
- **Full Transcription:** Complete verbatim transcript of each meeting, displayed in a readable format.
- **Audio Playback:** Embedded audio player for direct playback of the original recording from the server's `/recordings/` directory.
- **AI Insights:** Bulleted Action Items, Key Deadlines, Highlights, and Summary rendered from structured JSON.
- **URL-Based Navigation:** Meetings are accessed via parameterized URL queries: `http://localhost:5000/index.html?meeting=<meetingId>`. This allows bookmarking and direct linking to specific meeting records.
- **ID Validation:** The dashboard validates meeting IDs against the database. Invalid or undefined IDs are rejected with clear error states rather than displaying malformed data.

---

## 4. 📁 System Topology & File Structure

```
meet-logger-bot/
├── backend/                          # Node.js Express API server + AI pipeline + dashboard
│   ├── src/
│   │   ├── config/
│   │   │   └── env.ts                # Zod-validated environment variable loader
│   │   ├── prisma/
│   │   │   └── client.ts             # Prisma client singleton
│   │   ├── services/
│   │   │   ├── ai/
│   │   │   │   └── gemini.service.ts # Gemini API client wrapper (model: gemini-3.5-flash)
│   │   │   ├── attendance/
│   │   │   │   ├── attendance.manager.ts  # Attendance sync orchestrator (cron-driven)
│   │   │   │   ├── gmail.service.ts       # Gmail push notifications + email sending
│   │   │   │   └── sheets.service.ts      # Google Sheets row append for attendance
│   │   │   ├── aiService.ts          # High-level AI orchestration (transcribe + analyze)
│   │   │   ├── audioService.ts       # Audio processing + Gemini upload
│   │   │   └── database.ts           # All Prisma DB operations (CRUD for meetings)
│   │   ├── types/
│   │   │   └── index.ts              # TypeScript type definitions
│   │   ├── utils/
│   │   │   └── logger.ts             # Winston logger configuration
│   │   ├── public/                   # Static files served by Express
│   │   │   ├── index.html            # Dashboard UI (served at root)
│   │   │   ├── dashboard.js          # Dashboard client-side JavaScript
│   │   │   └── recordings/           # Uploaded audio files stored here
│   │   ├── routes.ts                 # Express route handlers (upload, meetings, delete)
│   │   └── server.ts                 # Entry point: middleware, routes, cron, health check
│   ├── prisma/
│   │   ├── schema.prisma             # Database schema (7 models)
│   │   └── dev.db                    # SQLite database file (auto-generated)
│   ├── .env                          # Environment variables (DO NOT COMMIT)
│   ├── .env.example                  # Environment variable template
│   ├── package.json                  # Dependencies + scripts
│   └── tsconfig.json                 # TypeScript configuration
│
├── meet-logger-extension/            # Chrome Extension (Manifest V3)
│   ├── manifest.json                 # Extension manifest (permissions, host_permissions, background)
│   ├── background.js                 # Service worker: recording lifecycle, state management, API calls
│   ├── popup.html                    # Extension popup UI (DOM-based, no framework)
│   ├── popup.js                      # Popup logic: start/stop recording, meeting URL input
│   ├── content.js                    # Content script: injected into meet.google.com pages
│   ├── offscreen.html                # Offscreen document for AudioContext operations
│   ├── offscreen.js                  # Offscreen logic: tab + mic capture, mixing, upload
│   └── icons/                        # Extension icons (16x16, 48x48, 128x128 PNG)
│
└── DOCUMENTATION.md                  # This file
```

**Key architectural distinction:** The `backend/` directory contains everything server-side — the Express API, Prisma ORM and database, AI service integrations, and the dashboard client code (served as static files from `src/public/`). The `meet-logger-extension/` directory is entirely self-contained — it has no build step, no bundler, no framework. It runs as raw JavaScript directly in the Chrome Extension environment. The only dependency between the two is the extension uploading audio to the backend's API endpoint.

---

## 5. 🛠️ Configuration & Environment Variables

### Starting the Backend

```bash
cd backend
npm install
npx prisma generate
npx prisma db push
npm run dev
```

This runs `ts-node-dev --respawn --transpile-only src/server.ts` on port **5000** (configured via `PORT` in `.env`). The Express server mounts routes at `/api`, serves the dashboard from `src/public/`, and registers a health check at `GET /api/health`.

**Available npm scripts:**

| Script | Command | Purpose |
|---|---|---|
| `dev` | `ts-node-dev --respawn --transpile-only src/server.ts` | Development server with hot reload |
| `build` | `tsc` | Compile TypeScript to JavaScript |
| `start` | `node dist/server.js` | Run compiled production build |
| `db:generate` | `prisma generate` | Generate Prisma client |
| `db:push` | `prisma db push` | Push schema to SQLite database |
| `db:migrate` | `prisma migrate dev` | Run Prisma migrations |
| `db:studio` | `prisma studio` | Open Prisma Studio GUI |
| `postinstall` | `prisma generate` | Auto-generate client on `npm install` |

### Loading the Chrome Extension

1. Navigate to `chrome://extensions/` in Chrome.
2. Enable **Developer Mode** (toggle in top-right corner).
3. Click **Load unpacked** and select the `meet-logger-extension/` directory.
4. The extension icon appears in the toolbar. Pin it for quick access.

No build step is required. The extension is loaded as raw JavaScript.

### Environment Variables

All configuration is managed through `backend/.env`. The template file `.env.example` documents all required and optional variables. **Never commit `.env` to version control.**

| Variable | Required | Description |
|---|---|---|
| `PORT` | No | Backend server port (default: `3001`) |
| `NODE_ENV` | No | Environment mode (`development` / `production`) |
| `GEMINI_API_KEY` | **Yes** | Google AI Studio API key for Gemini model access |
| `GOOGLE_CLIENT_ID` | No | Google OAuth2 client ID (for Workspace integrations) |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth2 client secret |
| `GOOGLE_REDIRECT_URI` | No | OAuth2 redirect URI |
| `GOOGLE_REFRESH_TOKEN` | No | OAuth2 refresh token for persistent access |
| `DATABASE_URL` | No | Prisma database URL (default: `file:./prisma/dev.db`) |
| `RECORDING_DIR` | No | Directory for stored recordings |
| `MAX_RECORDING_DURATION_MINUTES` | No | Maximum allowed recording length |
| `ATTENDANCE_POLL_CRON` | No | Cron schedule for attendance sync (default: `*/5 * * * *`) |

### Critical Security Note

The `GEMINI_API_KEY` is the only credential the system requires to function. It is loaded exclusively on the server side via `backend/src/config/env.ts` and used only in backend AI service modules (`aiService.ts`, `audioService.ts`, `gemini.service.ts`). The Chrome Extension has no access to this key — it communicates with the backend via HTTP, and all Gemini API calls originate server-side. This prevents client-side credential leaking through the extension.
