# BoloDesk

BoloDesk is a configurable, voice-first multilingual business front desk designed for Indian small businesses. It enables business owners to define their services, hours, FAQs, request workflows, and escalation rules without hardcoding business logic—while giving customers a natural conversational experience in **English**, **हिन्दी (Hindi)**, and **Hinglish**.

---

## Architecture Overview

BoloDesk separates configuration, workflow execution, and storage into three clean layers:

1. **Frontend (`src/`)**: React 19, TypeScript, and Tailwind CSS v4 unified across three interfaces:
   - **Customer Voice Desk** (`src/components/CustomerVoiceDeskView.tsx`): Text-based conversational front desk with automatic and manual mid-conversation language switching (`English`, `हिन्दी`, `Hinglish`), live structured field collection, review/confirm card, human escalation button, and Stage 2 voice-capture contracts (`src/services/voiceAdapter.ts`).
   - **Owner Request Inbox** (`src/components/OwnerInboxView.tsx`): Filterable request management console showing customer details, extracted fields, full conversation transcripts, action timelines, and owner actions (`Approve`, `Reject`, `Request Additional Info`, `Mark for Callback`).
   - **Business Setup** (`src/components/BusinessSetupView.tsx`): Configuration editor for business profile, supported languages, services, operating hours, FAQs, custom request types with required/optional fields, and human intervention rules.

2. **Backend (`server.ts`, `server/`)**: Express REST API + generic request workflow engine:
   - `server/workflowEngine.ts`: Config-driven conversational state machine (`idle` → `collecting_fields` → `awaiting_confirmation` → `submitted` / `escalated`). Reads directly from the active business configuration in SQLite—no hardcoded clinic or business workflows.
   - `server/routes.ts`: Validated REST endpoints for business setup, desk sessions, and owner inbox actions.

3. **Persistence (`server/db.ts`)**: SQLite via `better-sqlite3` with WAL mode enabled.
   - Automatically initializes tables (`businesses`, `conversations`, `service_requests`) and seeds one realistic sample business (**Arogya Care Dental & Diagnostics**) plus three initial requests on first boot.
   - Zero external API keys (Gemini, Sarvam, etc.) are required to start or run the application.

---

## Quick Start with Docker Compose (Recommended)

Start BoloDesk with a single command:

```bash
docker compose up --build
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

SQLite data is persisted in `./data/bolodesk.db` on your host machine and survives container restarts.

---

## Running Locally Without Docker

### Prerequisites
- Node.js 22+
- npm 10+

### Steps

1. Install dependencies:
   ```bash
   npm install
   ```

2. (Optional) Copy environment template:
   ```bash
   cp .env.example .env
   ```

3. Start in development mode (Express + Vite middleware on port 3000):
   ```bash
   npm run dev
   ```

4. Or build and run in production mode:
   ```bash
   npm run build
   npm start
   ```

Open [http://localhost:3000](http://localhost:3000).

---

## Voice Readiness (Stage 2 Integration Path)

The foundation release implements a complete text-based conversation workflow and prepares clean integration interfaces in `src/services/voiceAdapter.ts`:
- `SpeechRecognitionAdapter` and `TextToSpeechAdapter` interfaces define the contract for microphone recording and Indian-language ASR/TTS providers (e.g., Sarvam AI or Web Audio capture).
- Clicking **Voice (Stage 2)** in the Customer Voice Desk inspects real browser `MediaDevices` / `MediaRecorder` support honestly without simulating fake recordings or transcripts.

---

## API Reference

- `GET /api/health` — Server and SQLite health check
- `GET /api/business` — Fetch active business configuration
- `PUT /api/business` — Save updated business configuration
- `POST /api/business/reset-sample` — Restore default sample business data
- `POST /api/desk/conversations` — Start a new customer conversation session
- `POST /api/desk/conversations/:id/message` — Process customer message through generic workflow engine
- `POST /api/desk/conversations/:id/language` — Switch active conversation language mid-session
- `POST /api/desk/conversations/:id/fields` — Update collected draft fields
- `POST /api/desk/conversations/:id/escalate` — Escalate session to Owner Request Inbox
- `GET /api/requests` — List submitted and escalated requests
- `POST /api/requests/:id/action` — Perform owner action (`approve`, `reject`, `request_info`, `mark_callback`)
