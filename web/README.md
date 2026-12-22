# GraphMemOS web

The landing page and developer-memory workspace for GraphMemOS, built from the project report (BCSE497J). It is a single-page React app with hash routing. It runs fully in the browser on labelled demo data, or against the FastAPI backend from the report.

## Run it

```bash
npm install
npm run dev            # http://localhost:5173
npm run build          # static build in dist/
npm run build:single   # one inlined HTML file in dist-single/ (used for the hosted preview)
npm run typecheck
```

Requirements: Node 18 or later.

## Routes

- `#` is the landing page. Its sections are `#product`, `#how`, `#architecture`, `#explorer`, `#connectors` and `#docs`.
- `#ws-overview`, `#ws-timeline`, `#ws-episodes`, `#ws-graph`, `#ws-ask`, `#ws-restore`, `#ws-voice`, `#ws-connectors` and `#ws-settings` are the nine workspace pages.

## Demo mode and live mode

The app starts in **demo mode**. Every page then shows a "Demo data" or "Sample" label, makes no network calls, and runs on the report's JWT-authentication session (`src/lib/demo.ts`). The sample covers three episodes, 27 events and an 18-node graph. Timestamps are anchored to "yesterday" and "today".

To use **live mode**, open Settings, switch the data source and set the backend address (default `http://127.0.0.1:8000`). The backend must allow this origin through CORS. In live mode:

- Pages only show what the backend returns.
- Connectors show as Disconnected unless the backend reports a status.
- Restore claims success only if `POST /restore/{id}` returns a confirmation.

## Backend endpoints used (status per the report)

| Endpoint | Report status | Used by |
|---|---|---|
| `POST /run-demo-session` | Implemented | Settings |
| `POST /ask` | Implemented | Ask Your Memory |
| `GET /episodes` | Implemented | Overview, Timeline, Episodes, Graph (live) |
| `POST /restore/{id}` | In progress | Workspace Restoration |
| `POST /voice/text` | Planned | Voice Commands (falls back to the in-browser parser) |
| `GET /connectors` | Not in the report (optional) | Connector status, if a backend adds it |

`src/lib/api.ts` validates every response shape. It reports network, HTTP, timeout and shape errors separately and never fills in missing fields.

## What is real and what is mocked

- **Ask (demo mode).** Ask re-implements the report's retrieval plan in the browser: query planning, entity resolution, graph traversal, temporal filtering and TF-IDF ranking (`src/lib/reasoning.ts`). If nothing supports an answer, it returns "insufficient evidence" instead of guessing.
- **Voice.** The voice pipeline follows Section 4.9: normalisation, intent patterns, time resolution and entity matching (`src/lib/nlp.ts`). Speech-to-text is simulated by default. The optional browser speech mode opens the microphone only while the button is held. Actions are dry runs.
- **Restore (demo mode).** Restore shows exactly what it would run and executes nothing.
- **Connectors.** The report has a real Git connector, a real filesystem connector, and scripted VS Code and Chrome connectors. Terminal is part of the prototype event set. Brave, GitHub, Active Window and Calendar are marked "Proposed extension / not built". The cross-connector diagram is labelled illustrative.
- **Settings.** Settings are stored in this browser only, because the report's API has no settings endpoint.

## Stack

- React 18, TypeScript (strict), Vite 5 and Tailwind 3
- framer-motion
- d3-force and d3-zoom for the graph
- lucide-react icons
- Fonts: Geist, Geist Mono and Instrument Serif (Google Fonts)

## Layout

```
src/
  landing/      landing page sections
  app/          workspace shell, activity feed, pages/
  components/   GraphCanvas, GraphExplorer, shared UI
  lib/          types, demo data, API client, NLP, reasoning, store, router
scripts/artifact.mjs   post-processes the single-file build for hosting
```
