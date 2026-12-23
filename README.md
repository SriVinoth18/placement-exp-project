# PlaceVault — AI-Powered Placement Preparation Platform

PlaceVault is a full-stack MERN platform that organizes company-wise recruitment processes and senior placement experience PDFs alongside a grounded Gemini function-calling AI assistant. Students authenticate with Google, explore verified company rounds, preview or download senior experience PDFs, ask citation-backed questions, inspect topic frequency analytics, and generate deterministic study schedules.

---

## 1. Project Overview

Campus placement preparation often depends on scattered PDFs, informal chat threads, and word-of-mouth summaries of interview rounds. PlaceVault centralizes company recruitment structures and senior placement experience documents into a single searchable workspace enhanced by Retrieval-Augmented Generation (RAG) and backend-controlled AI tool execution.

---

## 2. Problem Statement

Students preparing for campus drives face three recurring bottlenecks:

1. **Scattered placement information** — Company recruitment stages, round durations, and eligibility details live across disconnected spreadsheets and messages.
2. **Manual PDF searching** — Reading dozens of unindexed senior experience PDFs to locate coding questions, core subject topics, or HR discussions is time-consuming and inconsistent.
3. **Difficulty building structured study plans** — Without aggregated topic visibility or a realistic time-budgeted schedule, students struggle to prioritize weak subjects before upcoming drives.

---

## 3. Key Features

- **Google Authentication & Session Synchronization** — Firebase Google Sign-In on the frontend paired with Firebase Admin ID token verification (`verifyFirebaseToken`) and MongoDB user synchronization (`POST /api/auth/sync`).
- **Company-Wise Placement Information** — Searchable directory of active companies with logos, career website links, and descriptions.
- **Recruitment Round Timeline** — Ordered round-by-round breakdown including round duration, descriptions, and preparation tips.
- **Senior Placement Experience Management** — Cloudinary-backed PDF storage (with legacy local file support), experience metadata (year, role), and download tracking.
- **Inline PDF Preview & Download** — Authorized in-browser PDF preview (`GET /api/experiences/:id/preview#page=N`) for AI citations without auto-downloading files or incrementing `downloadCount`, alongside dedicated student downloads (`GET /api/experiences/:id/download`).
- **AI-Powered Question Answering (`Ask AI`)** — Gemini function-calling assistant that retrieves company details, recruitment rounds, topic statistics, and senior experience passages before answering.
- **Evidence-Backed Citations** — Clickable `[S1]`, `[S2]` inline pills and source badges validated strictly against tool-registered passages.
- **Experience Analysis (`Experience analysis`)** — Deterministic topic mention frequencies across eligible senior PDFs, sentence-reconstructed reported questions grouped by category, and lazy on-demand AI Preparation Insights.
- **Personalized Study Planning (`Study plan`)** — Deterministic weighted study schedule generator with daily accordion breakdown, paired with concise tailored strategy recommendations.
- **Admin Dashboard** — Separate JWT-authenticated admin portal (`/api/admin/*`) for managing companies, recruitment rounds, and uploading or deleting experience PDFs.

---

## 4. System Architecture

```mermaid
flowchart TB
    User["Student / Admin Browser"] --> Client["React + Vite + Tailwind CSS Client"]
    Client -->|"Firebase Google Auth"| FirebaseAuth["Firebase Authentication"]
    Client -->|"HTTPS JSON + Bearer ID Token"| API["Express.js REST & AI API"]
    API -->|"Verify ID Token"| FirebaseAdmin["Firebase Admin SDK"]
    API -->|"Read / Write Metadata & Users"| MongoDB["MongoDB Atlas (Mongoose)"]
    API -->|"Fetch PDFs / Upload Assets"| Cloudinary["Cloudinary PDF Storage"]
    API -->|"Run Agent Loop & Tool Calls"| Agent["PlaceVault Placement Agent"]
    Agent -->|"Function Declarations & Responses"| Gemini["Google Gemini API (@google/genai)"]
    Agent -->|"TF-IDF / Cache / Schedule"| RAG["In-Memory RAG, Cache & Study Planner"]
```

---

## 5. AI Agent Architecture

Rather than forwarding raw prompts directly to a language model, PlaceVault uses a **backend-controlled Gemini function-calling loop** (`server/services/placementAgent.js`) using `@google/genai`:

1. The Express AI router (`POST /api/ai/companies/:companyId/agent`) verifies the student's Firebase token and resolves the active company strictly from the route parameter (`companyId`).
2. The agent attaches `GEMINI_AGENT_TOOLS` (`server/services/agentToolDeclarations.js`) and a mode-specific system instruction (`ask`, `analyse`, or `plan`).
3. Gemini dynamically requests tool calls; the backend validates every tool name and schema, executes only registered executors against the **trusted server-side `companyId`**, deduplicates identical calls within the turn loop, and feeds structured results back to Gemini.
4. Safety budgets bound execution to at most **5 Gemini turns**, **8 tool executions**, and coordinated per-tool, per-model, and overall timeouts.
5. Citations (`[S1]`, `[S2]`) in the generated answer are post-validated against retrieved source IDs—unverified citations are stripped rather than shown.

### Registered Agent Tools

| Tool Name | Purpose | Key Output Fields | Company Isolation |
|---|---|---|---|
| `getCompanyDetails` | Retrieve verified company metadata and round/experience counts | `name`, `description`, `website`, `roundCount`, `experienceCount` | Bound to server-resolved `companyId` (no `companyId` parameter exposed to model) |
| `getRecruitmentRounds` | Retrieve ordered recruitment process stages | Sorted rounds (`order`, `name`, `description`, `duration`, `tips`) | Reads only `company.rounds` from trusted server context |
| `searchPlacementExperiences` | Retrieve relevant sanitized PDF passages via TF-IDF + Cosine Similarity | Top-K sanitized excerpts, `[S1]`/`[S2]` IDs, `pageNumber`, `year`, `role`, `similarityScore` | Queries only experiences matching the active `company._id` |
| `getTopicFrequency` | Compute distinct-experience topic mention statistics | `topic`, `mentionCount`, `totalExperiences`, `percentage`, coverage counts | Computed exclusively over the company's cached eligible documents |
| `generateStudySchedule` | Build a deterministic weighted day-by-day preparation plan | Day-wise activities, minute allocations, daily objectives, total minutes | Incorporates only active company rounds and topic frequencies |

### AI Agent Tool-Execution Flow

```mermaid
sequenceDiagram
    participant S as Student Client
    participant C as AI Controller
    participant A as PlacementAgent
    participant G as Gemini Model
    participant T as Backend Tools & Cache

    S->>C: POST /api/ai/companies/:companyId/agent
    C->>C: Verify Firebase token, rate limit & validate inputs
    C->>A: runPlacementAgent(companyId, mode, message, preferences)
    A->>A: Load active company (trusted scope)
    loop Up to 5 turns / 8 tool calls
        A->>G: generateContent(contents, GEMINI_AGENT_TOOLS)
        G-->>A: functionCall[] or final text
        alt functionCall requested
            A->>T: Validate tool & execute in companyId scope
            T-->>A: Sanitized JSON result + source IDs
            A->>G: functionResponse parts
        end
    end
    A->>A: Strip invalid [Sx] citations & log safe dev timings
    A-->>C: Validated answer, sources, activities, studyPlan
    C-->>S: JSON response
```

---

## 6. Retrieval-Augmented Generation (RAG) Pipeline

Implemented natively in JavaScript across `server/services/`:

1. **PDF Retrieval (`pdfExtractor.js`)** — Streams Cloudinary HTTPS PDFs into memory (validating trusted `res.cloudinary.com` account URLs, `%PDF-` signatures, `10 MB` cap, and `pdf-parse`), rejecting password-protected or scanned (`OCR_REQUIRED`) documents without modifying `downloadCount`.
2. **Personal Information Sanitization (`textSanitizer.js`)** — Redacts labelled student names, emails, phone numbers, roll/registration identifiers, and personal URLs while preserving technical terms, coding problems, package figures, and durations; flags uncertain PII (`needsReview`) to exclude from retrieval.
3. **Knowledge Chunking (`knowledgeProcessor.js`)** — Splits sanitized page text into paragraph-aware ~800–1200 character chunks with small overlap and page/year/role metadata (never storing personal filenames or private URLs).
4. **Text Preprocessing (`textPreprocessor.js`)** — Normalizes text, applies conservative domain expansions (e.g., `OOPS` → `object oriented programming`, `DBMS` → `database management systems`, `DSA` → `data structures and algorithms`), removes stop words, and preserves short technical tokens (`C`, `C++`, `C#`, `.NET`, `SQL`, `OS`, `CN`, `AI`, `ML`, `NQT`).
5. **TF-IDF Vectorization & Cosine Similarity (`tfidfService.js`)** — Builds sparse `Map` vectors over eligible company chunks and scores the preprocessed query.
6. **Top-K Deduplicated Retrieval (`retrievalService.js`)** — Ranks non-zero chunks descending with deterministic tie-breaking and suppresses overlapping near-duplicates from the same experience before passing `[S1]`..`[Sk]` passages to Gemini.

---

## 7. Algorithms Implemented

All retrieval, deduplication, analytics, caching, and scheduling algorithms are implemented directly in Node.js without external ML/NLP libraries:

- **Term Frequency (`tfidfService.js`)**:
  $$\text{TF}(t, d) = \frac{\text{count}(t, d)}{\text{totalTerms}(d)}$$
- **Smoothed Inverse Document Frequency (`tfidfService.js`)**:
  $$\text{IDF}(t) = \log\left(\frac{N + 1}{\text{DF}(t) + 1}\right) + 1$$
  where $N$ is the number of eligible chunks in the selected company's corpus.
- **TF-IDF Weight**:
  $$\text{TF-IDF}(t, d) = \text{TF}(t, d) \times \text{IDF}(t)$$
- **Cosine Similarity (`tfidfService.js`)**:
  $$\text{CosineSimilarity}(A, B) = \frac{A \cdot B}{\|A\|_2 \, \|B\|_2}$$
  computed over sparse `Map` vectors with safe zero-magnitude guards returning values in $[0, 1]$.
- **Jaccard Similarity Deduplication (`retrievalService.js`)**:
  $$J(A, B) = \frac{|A \cap B|}{|A \cup B|}$$
  suppresses candidate chunks from the same experience when $J \ge 0.72$, avoiding redundant overlapping page windows.
- **Topic Frequency Analysis (`topicAnalysisService.js`)**: Matches curated keyword patterns across eligible documents and counts each topic **at most once per distinct experience** to avoid skew from long or multi-page PDFs.
- **Bounded TTL + LRU Knowledge Cache (`knowledgeCache.js`)**: In-memory company corpus cache with 15-minute TTL, max 25 company entries, ~20 MB byte ceiling, LRU eviction, concurrency limit of 2 simultaneous PDF extractions, metadata-based invalidation (ignoring `downloadCount`-only changes), and in-flight request deduplication.
- **Weighted Study Schedule Generator (`studyPlanner.js`)**: Validates `daysAvailable` ($1\text{–}30$) and `hoursPerDay` ($0.5\text{–}12$), scores topics using weak-topic boosts, strong-topic reductions (without total omission), company topic frequency bonuses, and recruitment-round alignment, and produces deterministic minute-exact daily blocks including revision and mock practice.

---

## 8. Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React 18, Vite 6, Tailwind CSS 3, React Router v7, Axios, Firebase Web SDK |
| Backend | Node.js (ES Modules), Express 4, Mongoose 8, Firebase Admin SDK, `express-rate-limit` |
| Database | MongoDB Atlas |
| File Storage & Parsing | Cloudinary, Multer (memory storage), `pdf-parse` |
| AI Integration | Google Gemini (`@google/genai`, configurable model defaulting to `gemini-3.1-flash-lite`) |

---

## 9. Project Structure

```text
├── client/
│   ├── public/                      # Favicon SVG and placement hero illustration
│   ├── scripts/                     # Deterministic frontend lifecycle & UI helper tests
│   └── src/
│       ├── components/              # Navbar, company views, PlaceVaultAssistant & tabs
│       ├── config/                  # Firebase client initialization
│       ├── context/                 # AuthContext and pure auth lifecycle state logic
│       ├── pages/                   # Student & Admin pages (Login, Home, CompanyDetail, Admin*)
│       └── services/                # Axios API client, PDF preview helper, AI request helper
├── server/
│   ├── config/                      # MongoDB, Firebase Admin, Cloudinary, Gemini clients
│   ├── controllers/                 # Authenticated AI endpoint handlers & rate limiter
│   ├── middleware/                  # Firebase & Admin JWT authentication middleware
│   ├── models/                      # Company, Experience, User Mongoose schemas
│   ├── prompts/                     # System instruction builder for PlaceVault AI modes
│   ├── routes/                      # Auth, companies, experiences, admin, and AI routes
│   ├── scripts/                     # Live & deterministic test scripts + DB seeder
│   ├── services/                    # PDF extraction, sanitizer, TF-IDF, cache, agent, planner
│   └── index.js                     # Express application entrypoint
├── package.json                     # Root workspace dev/install/seed scripts
└── README.md
```

---

## 10. Setup & Installation

### Prerequisites

- Node.js (v18+ recommended for native `fetch` and ES Modules) and `npm`
- MongoDB Atlas database URI
- Firebase project with Google Sign-In enabled + Service Account credentials
- Cloudinary account (cloud name, API key, API secret)
- Google Gemini API key

### 1. Install dependencies

From the repository root:

```bash
npm run install:all
```

### 2. Configure environment variables

Copy the template files and populate your own credentials locally (never commit `.env` files):

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```

**Backend (`server/.env`)**

| Variable | Description | Example / Placeholder |
|---|---|---|
| `PORT` | Express server port | `5000` |
| `CLIENT_URL` | Allowed CORS frontend origin | `http://localhost:5173` |
| `MONGODB_URI` | MongoDB connection string | `mongodb+srv://<user>:<password>@<cluster>/<db>` |
| `FIREBASE_PROJECT_ID` | Firebase project ID | `<your-firebase-project-id>` |
| `FIREBASE_CLIENT_EMAIL` | Firebase service account email | `<service-account>@<project>.iam.gserviceaccount.com` |
| `FIREBASE_PRIVATE_KEY` | Firebase service account private key (`\n`-escaped) | `"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"` |
| `JWT_SECRET` | Secret for admin portal JWT signing | `<strong-random-secret>` |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary cloud name | `<your-cloud-name>` |
| `CLOUDINARY_API_KEY` | Cloudinary API key | `<your-cloudinary-key>` |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret | `<your-cloudinary-secret>` |
| `GEMINI_API_KEY` | Google Gemini API key | `<your-gemini-api-key>` |
| `GEMINI_MODEL` | Optional Gemini model override (defaults to `gemini-3.1-flash-lite`) | `gemini-3.1-flash-lite` |
| `AI_RATE_LIMIT_MAX` | Optional AI requests per minute per user (defaults to `10`) | `10` |

**Frontend (`client/.env`)**

| Variable | Description | Example / Placeholder |
|---|---|---|
| `VITE_API_URL` | Backend API base URL (empty or `/api` target via Vite proxy) | `http://localhost:5000` |
| `VITE_FIREBASE_API_KEY` | Firebase web app API key | `<your-firebase-api-key>` |
| `VITE_FIREBASE_AUTH_DOMAIN` | Firebase auth domain | `<project>.firebaseapp.com` |
| `VITE_FIREBASE_PROJECT_ID` | Firebase project ID | `<your-firebase-project-id>` |
| `VITE_FIREBASE_STORAGE_BUCKET` | Firebase storage bucket | `<project>.appspot.com` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase sender ID | `<sender-id>` |
| `VITE_FIREBASE_APP_ID` | Firebase web app ID | `<app-id>` |

### 3. Seed sample companies (optional)

```bash
npm run seed
```

### 4. Start development servers

```bash
npm run dev
```

- Student & Admin Frontend: `http://localhost:5173`
- Backend API: `http://localhost:5000`
- Production client build: `npm --prefix client run build`
- Production server start: `npm --prefix server start`

### First Admin Setup

After signing in once with Google, promote a user in MongoDB or configure a seeded admin account:

```javascript
db.users.updateOne(
  { email: "student@example.com" },
  { $set: { role: "admin" } }
)
```

---

## 11. API Overview

| Method | Endpoint | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | Public | Server health check |
| `POST` | `/api/auth/sync` | Firebase Token | Verify token and sync/upsert MongoDB student user |
| `GET` | `/api/auth/me` | Firebase Token | Fetch current synchronized user profile |
| `GET` | `/api/companies` | Firebase Token | List active companies |
| `GET` | `/api/companies/:slug` | Firebase Token | Fetch active company details, rounds, and experience list |
| `GET` | `/api/companies/:slug/experiences` | Firebase Token | List senior experiences for a company |
| `GET` | `/api/experiences/:id/download` | Firebase Token | Increment download counter and serve/redirect PDF |
| `GET` | `/api/experiences/:id/preview` | Firebase Token | Stream PDF inline for AI citation viewing without changing `downloadCount` |
| `GET` | `/api/ai/companies/:companyId/analysis` | Firebase Token + AI Limiter | Deterministic topic frequency, reported questions, and coverage |
| `POST` | `/api/ai/companies/:companyId/insights` | Firebase Token + AI Limiter | Lazy on-demand Gemini preparation insights over cached excerpts |
| `POST` | `/api/ai/companies/:companyId/agent` | Firebase Token + AI Limiter | Execute PlaceVault AI agent (`ask`, `analyse`, or `plan` mode) |
| `POST` | `/api/admin/auth/login` | Public (Rate-limited) | Admin email/password login returning Admin JWT |
| `GET` | `/api/admin/auth/me` | Admin JWT | Verify current admin session |
| `GET/POST/PUT/DELETE` | `/api/admin/companies*` | Admin JWT | Create, update, list, toggle, or delete companies & logos |
| `GET/POST/DELETE` | `/api/admin/experiences*` | Admin JWT | List, upload (Cloudinary), or remove placement experience PDFs |

---

## 12. Security & Privacy Design

- **Strict Token & Origin Enforcement** — Every student and AI endpoint enforces Firebase ID token verification; admin endpoints require signed JWTs with `role === 'admin'`. User identity is derived strictly from verified tokens, never trusted from request bodies.
- **Company-Scoped AI Isolation** — `companyId` is never exposed as a model-controlled tool argument. Every database lookup, TF-IDF corpus build, topic calculation, and schedule generation operates solely on the server-validated company.
- **PII Redaction & Review Exclusion** — `textSanitizer.js` removes labelled personal details, contacts, and personal profile links, and flags ambiguous lines so unresolved passages are excluded from retrieval and prompts.
- **Prompt Injection Defense** — System prompts explicitly mark retrieved PDF text and company fields as untrusted data and forbid instruction hijacking or credential disclosure.
- **Safe Output Rendering** — Frontend AI responses render through `SafeMarkdownText.jsx` (pure React elements, zero `dangerouslySetInnerHTML`) with clickable citations validated against backend-registered sources.
- **SSRF & Secret Protection** — PDF extraction allows only verified `res.cloudinary.com` HTTPS URLs for the configured cloud name (or traversal-checked local `/uploads/*.pdf`), enforces size/redirect caps, and never returns raw SDK errors or API keys.

---

## 13. Testing & Verification

PlaceVault separates **deterministic offline test suites** (no external API keys or live DB required) from **live integration tests**:

### Deterministic Offline Tests

| Command | Coverage |
|---|---|
| `npm --prefix server run test:retrieval` | Text preprocessing, TF-IDF math, cosine similarity, deduplication, TTL/LRU cache, topic frequencies |
| `npm --prefix server run test:agent` | Schema validation, citation validation, reported question extraction, study planner determinism, agent loop safeguards |
| `npm --prefix server run test:ai:api` | AI route auth, validation, deterministic analysis isolation, per-user 429 rate limiting, timeout handling |
| `npm --prefix server run test:auth` | Firebase/DB error classification (invalid token vs. transient infra/network failures) and profile upsert behavior |
| `node client/scripts/testAuthLifecycle.mjs` | Auth state transitions, StrictMode cancellation, force-refresh recovery, sign-out reset |
| `node client/scripts/testPdfPreview.mjs` | Citation preview blob validation, `#page=N` fragment preservation, zero auto-download fallback |
| `node client/scripts/testAssistantReliability.mjs` | Non-duplicate Ask AI retry, idempotent GET single-retry bounds, abort/company-switch isolation, 429 non-retry, Markdown table rendering |
| `npm --prefix client run build` | Vite production bundle compilation check |

### Live Integration Scripts (Require `.env` Credentials)

| Command | Purpose |
|---|---|
| `npm --prefix server run test:gemini` | Verifies live `@google/genai` connectivity using `GEMINI_API_KEY` |
| `npm --prefix server run test:pdf` | Tests live MongoDB + Cloudinary PDF retrieval, extraction, sanitization, and chunking on one sample PDF |
| `npm --prefix server run test:agent:live` | Executes live end-to-end agent tool-calling checks against configured DB and Gemini |

---

## 14. Current Limitations

- **Regex-Based Sanitization**: Local PII redaction removes structured personal identifiers and flags uncertain text, but regex heuristics cannot guarantee 100% anonymization on arbitrarily formatted PDFs.
- **Scanned / Image-Only PDFs**: Documents without sufficient extractable text return an `OCR_REQUIRED` status and are skipped rather than processed with OCR.
- **Single-Turn Chat Scope**: `Ask AI` processes each student question independently without multi-turn conversational memory across prompts.
- **In-Memory Cache & Rate Limits**: The knowledge cache and per-user AI rate limiter run in single-process memory rather than a distributed store such as Redis.
- **Cold-Start Latency**: First-time requests for companies with multiple large Cloudinary PDFs incur initial download and extraction overhead until warmed in cache.

---

## 15. Future Enhancements

- Background pre-warming or persistent storage of sanitized chunk indexes upon admin PDF upload.
- OCR pipeline fallback for scanned senior experience PDFs.
- Company-scoped bounded follow-up conversation memory for `Ask AI`.
- Distributed caching and rate limiting (e.g., Redis) for multi-instance deployment.
- Student progress checkboxes persisted per study plan day.
