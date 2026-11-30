# BoloDesk

BoloDesk is a configurable, turn-based voice-first multilingual business front desk designed for Indian small businesses. It enables business owners to define their services, hours, FAQs, request workflows, and escalation rules without hardcoding business logic—while giving customers a natural conversational experience in **English**, **हिन्दी (Hindi)**, and **Hinglish**.

---

## Architecture Overview

BoloDesk separates configuration, voice processing, workflow execution, and storage into clean layers:

1. **Frontend (`src/`)**: React 19, TypeScript, and Tailwind CSS v4 unified across three interfaces:
   - **Customer Voice Desk** (`src/components/CustomerVoiceDeskView.tsx`): Turn-based voice capture (browser `MediaRecorder` → mono 16 kHz PCM WAV conversion via Web Audio `OfflineAudioContext` in `src/services/voiceAdapter.ts`), editable transcript review before submission, automatic spoken assistant responses with manual replay, mid-conversation language switching, live request field collection, review/confirm summary, human escalation, and a visible text-input fallback.
   - **Owner Request Inbox** (`src/components/OwnerInboxView.tsx`): Filterable request management console showing customer details, extracted fields, full conversation transcripts, action timelines, and owner actions (`Approve Request`, `Reject`, `Request Additional Info` as an internal note/status requiring manual customer follow-up, and `Mark for Callback`).
   - **Business Setup** (`src/components/BusinessSetupView.tsx`): Configuration editor for business profile, supported languages, services, operating hours, FAQs, custom request types with required/optional fields, and human intervention rules.

2. **Backend (`server.ts`, `server/`, `shared/`)**: Express REST API + Sarvam voice proxy + deterministic workflow engine:
   - `server/sarvamVoice.ts`: Server-side integration with Sarvam AI synchronous REST APIs (**Saaras v4** `saaras:v4` for speech-to-text and **Bulbul v4 Flash** `bulbul:v4-flash` for text-to-speech), including WAV header/size/duration validation. `SARVAM_API_KEY` stays strictly on the server.
   - `server/workflowEngine.ts`: Config-driven deterministic conversational state machine (`idle` → `collecting_fields` → `awaiting_confirmation` → `submitted` / `escalated`). Reads directly from the conversation's configured business in SQLite.
   - `server/routes.ts` & `shared/businessValidation.ts`: Validated REST endpoints for voice transcription/synthesis, business setup, desk sessions, and owner inbox actions.

3. **Persistence (`server/db.ts`)**: SQLite via `better-sqlite3` with WAL mode enabled.
   - Automatically initializes tables (`businesses`, `conversations`, `service_requests`) and seeds one realistic sample business (**Arogya Care Dental & Diagnostics**) plus three initial requests on first boot.
   - The application starts cleanly even when `SARVAM_API_KEY` is absent (voice features show an unconfigured notice while text workflows remain fully operational).

---

## Prototype Scope & Current Limitations

- **Hackathon / Local Demo Prototype**: BoloDesk is designed for local or single-tenant demonstration and does not include user authentication, multi-tenant role-based login, or production access control.
- **No Outbound Telephony, Messaging, or Calendar Sync**: BoloDesk does not place phone calls, send SMS/WhatsApp messages, or sync external booking calendars. In **Owner Request Inbox**, **Request Additional Info** records an internal status (`needs_info`) and owner follow-up note so staff know what to ask when contacting the customer manually.
- **Deterministic Config-Driven Workflows**: Conversations follow configured business rules, FAQs, keywords, and field schemas rather than an open-ended general LLM reasoner.

---

## Voice Capabilities & Limitations

### Supported Voice Languages
BoloDesk supports turn-based voice input and spoken output for:
- **English (`en-IN`)**: Transcribed with `saaras:v4` (`mode=transcribe`, `language_code=unknown`) and spoken with `bulbul:v4-flash` (`speaker=simran_en_customer`, `language_code=en-IN`).
- **Hindi (`hi-IN`)**: Transcribed with `saaras:v4` (`mode=transcribe`, `language_code=unknown`) and spoken with `bulbul:v4-flash` (`speaker=kavya_hi_conversational`, `language_code=hi-IN`).
- **Hinglish / Code-Mixed (`hi-IN` + English)**: Transcribed with `saaras:v4` (`mode=codemix`, `language_code=unknown`) and spoken with `bulbul:v4-flash` (`speaker=ishita_enhi_companion`, `language_code=hi-IN`, which handles Hindi-English code-mixed text).

### Turn-Based Push-to-Talk Limitations
- **Not real-time streaming / full-duplex**: BoloDesk uses a turn-based push-to-talk interaction model—customers start recording, stop recording, review/edit the transcript, and send it to the desk. It does not perform WebSocket audio streaming or barge-in interruption.
- **25-second capture limit**: Recordings automatically stop at 25 seconds (matching Sarvam's 30-second synchronous REST speech-to-text limit with a safety margin).
- **Browser audio & autoplay policies**: Requires browser `MediaDevices` / `MediaRecorder` permission for microphone capture. If a browser blocks automatic audio playback for spoken replies, use the **Listen** button on any assistant message to play or replay it manually.

### Text Fallback Behavior
- A visible text input bar is always available beneath the voice controls.
- If `SARVAM_API_KEY` is omitted on the server, or if the user denies microphone permission, or if browser audio capture is unavailable, all conversation, request collection, confirmation, and Owner Inbox workflows continue working via text.

---

## Quick Start with Docker Compose

1. Optionally set your Sarvam API key in your shell or `.env` file (never commit real keys):
   ```bash
   export SARVAM_API_KEY="your_sarvam_api_key_here"
   ```
   *(If `SARVAM_API_KEY` is omitted, BoloDesk still starts and runs in text-only mode.)*

2. Start BoloDesk with one command:
   ```bash
   docker compose up --build
   ```

3. Open [http://localhost:3000](http://localhost:3000) in your browser.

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

2. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and add your server-side key if enabling Sarvam voice:
   ```env
   SARVAM_API_KEY=your_sarvam_api_key_here
   ```

3. Start in development mode (Express + Vite middleware on port 3000):
   ```bash
   npm run dev
   ```

4. Run offline tests, type-check, and production build:
   ```bash
   npm test
   npm run lint
   npm run build
   ```

5. Start the built server in production mode:
   ```bash
   npm start
   ```

Open [http://localhost:3000](http://localhost:3000).

---

## API Reference

- `GET /api/health` — Server and SQLite health check
- `GET /api/voice/status` — Voice configuration status (`configured`, model IDs, recording limits; never exposes secrets)
- `POST /api/voice/transcribe` — Accepts memory-uploaded mono 16 kHz PCM WAV audio (`audio` field, max 2 MB / 28s, optional `conversationId`) and transcribes via Sarvam `saaras:v4`
- `POST /api/voice/synthesize` — Synthesizes assistant replies via Sarvam `bulbul:v4-flash` and returns base64 WAV audio
- `GET /api/business` — Fetch active business configuration
- `GET /api/businesses` — List configured business profiles and the active business ID
- `PUT /api/business` — Save updated business configuration
- `POST /api/businesses` — Create and activate a new business profile
- `POST /api/businesses/:id/activate` — Switch the active business profile
- `POST /api/business/reset-sample` — Restore default sample business data
- `POST /api/desk/conversations` — Start a new customer conversation session
- `GET /api/desk/conversations/:id` — Fetch an existing conversation session
- `POST /api/desk/conversations/:id/message` — Process customer message through generic workflow engine
- `POST /api/desk/conversations/:id/language` — Switch active conversation language mid-session
- `POST /api/desk/conversations/:id/fields` — Update collected draft fields
- `POST /api/desk/conversations/:id/escalate` — Escalate session to Owner Request Inbox
- `GET /api/requests` — List submitted and escalated requests
- `POST /api/requests/:id/action` — Perform owner action (`approve`, `reject`, `request_info`, `mark_callback`)
