# MeetPulse v0.1.1

> Cost optimization and budget-first architecture update.

---

## Changes

### LLM Engine: Budget Flash-Lite

All AI pipelines migrated from `gemini-3.5-flash` to `gemini-3.1-flash-lite` for lowest-cost inference.

| File | Change |
|---|---|
| `backend/src/services/aiService.ts` | Model → `gemini-3.1-flash-lite`, `maxOutputTokens: 2048` |
| `backend/src/services/audioService.ts` | Model → `gemini-3.1-flash-lite`, `maxOutputTokens: 4096` (audio) |
| `backend/src/services/ai/gemini.service.ts` | Model → `gemini-3.1-flash-lite`, extracted `generateWithRetry()` with built-in token cap |

### Token Controls

- All generation calls pass explicit `maxOutputTokens` (2048 text, 4096 audio) to prevent output bloat.
- System prompts compressed: removed descriptive fluff, added `Output raw valid JSON only. No markdown.` directives.
- Summary prompts capped at 200 words (was 500). Transcript truncation reduced from 10K to 8K chars.

### Rate Limit Handling (429)

All three service files now catch `status: 429` / `RESOURCE_EXHAUSTED` errors explicitly. Instead of crashing the Node process, they:
1. Log a structured warning via Winston.
2. Retry with exponential backoff (15s, 30s, 45s).
3. After all retries exhausted, return empty/fallback results gracefully.

### External Transcription Provider

`audioService.ts` now includes a togglable `ExternalTranscriptionProvider` class:

```ts
const USE_EXTERNAL_PROVIDER = false; // flip to true to bypass Gemini audio
```

When enabled, this routes transcription to a Deepgram/Whisper SDK placeholder. The architecture allows instant switching from Gemini multimodal audio to text-only processing by toggling one boolean and adding the API key to `.env`.

### Extension Audio Optimization

`meet-logger-extension/offscreen.js`:

| Parameter | Before | After |
|---|---|---|
| `AudioContext` sample rate | 48kHz (default) | 16kHz (speech-optimal, 3x smaller) |
| `MediaRecorder` bitrate | Default (~128kbps) | 32kbps opus |

Estimated upload size reduction: ~70% for equivalent meeting duration.

---

## Unchanged

- Prisma schema, database operations, and all 7 models untouched.
- Google Sheets and Gmail attendance integrations untouched.
- Express routes, middleware stack, and dashboard UI untouched.
- Chrome Extension popup, background service worker, and content script untouched.
- All environment variable contracts preserved.
