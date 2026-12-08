# Optional AI classification

The local reader runs first. Uncertain/generic/conflicting page identities and BOL receiver acknowledgement labels can request one visual classification of the retained page. Missing dates or other fields alone do not trigger AI. Clear primary pages are skipped. At most four uncached pages are requested per scan, sequentially. No automatic retries, provider cascade, archive upload, field extraction, or load assignment is added.

Verbal carrier rate agreements can place the contract and total on their first page, followed by a separate pickup/delivery schedule. The local reader recognizes that contract structure and links consecutive schedule pages only when the printed reference and publication footer agree. BOL mentions in contract instructions do not establish a BOL. An unqualified legacy BOL/POD guess requires a type choice; explicit driver choices retain authority.

Invalid provider output retains the existing `invalid_ai_result` status and records a bounded `outputIssue`: `token_limit`, `refused_output`, `incomplete_output`, `invalid_json`, or `invalid_schema`. Raw provider output is excluded. A failed request stops the paid batch without changing the selected model, request limits or local evidence.

AI results are suggestions. The review screen shows their evidence, opens the source page, and requires the driver's existing confirmation action. Blank and pickup signatures cannot pass the POD evidence gate. Fuel needs product, dispensing, and payment evidence. Mixed/uncertain results remain for review. A suggestion never becomes a second OCR vote. The original type, fields, packet guards and manual corrections are preserved. The saved reading and review export retain the AI provenance separately.

## Company Control rate confirmation checks

The importer reads the PDF locally and applies previously verified broker layouts. A new document with a matching layout always supplies its own values. The optional second opinion runs only after the dispatcher chooses **Check with AI**.

MyLoad keeps up to 2,048 successful page checks per company in Supabase and up to 2,048 in this browser. The company key includes the office ID, extraction version, file digest and page number. The local key also includes the signed-in user's ID. Renaming a file keeps its identity. Changing the PDF creates a new key. Stored results contain a text digest, field positions and a flag for omitted suggestions. They exclude the PDF, image, raw text, field values and credentials. The shared table uses row-level security and grants no direct access. The office functions verify current membership and derive the company independently of the client.

Reopening a page on its original device can share a previously local check once its evidence matches. Opening a page never triggers AI. A 90-second reservation permits one office member to request a new review of the page. A completed check with zero accepted suggestions still counts. If the recognized text changes, MyLoad suppresses stale evidence and recommends checking the original without sending another AI request. If company history is unavailable, existing local suggestions remain available. New AI requests wait for a successful reservation. Manual review and dispatch remain available. An interrupted check can be retried manually after its reservation expires.

Run `node --test scripts/lease-operator/rate-page-*.test.mjs scripts/lease-operator/company-rate-ai.test.mjs` for the device and office flows. The separate `scripts/lease-operator/company-rate-checks-db.test.mjs` uses disposable PostgreSQL through PGlite to test permissions, contention, retention and invalid inputs.

## Activation

Owner-Op Road Ready activates AI using its server-only, project-scoped Vercel OIDC token and `openai/gpt-5.4-mini`. The project ID must match the Owner-Op production project. Runtime credentials come from the platform-injected `x-vercel-oidc-token` request header; local/build credentials fall back to `VERCEL_OIDC_TOKEN`. The runtime token is checked for this project/team, issuer, audience and expiry before activation; AI Gateway verifies its signature before inference. The public status endpoint never exposes credentials. Other projects remain disabled unless explicitly configured with `READER_AI_ENABLED=true`, `READER_AI_GATEWAY_KEY` and an image-capable `READER_AI_MODEL`. Set `READER_AI_ENABLED=false` to disable assistance. No credential is embedded in the PWA, and unrelated provider credentials are ignored.

Gateway quota/payment failures stop the batch. No automatic credit purchases or model substitutions are made. Four requests per minute and one concurrent request per account are best-effort instance limits; they are not a monetary cap. Configure project spend limits in Gateway. Cached responses are isolated by account, image, OCR context, model and prompt version.

Verify the team's available credits and selected model before activating. Free tier eligibility and model pricing are provider settings, not guaranteed by this feature. The configured model has no automatic substitute. Gateway quota/payment failures stop the batch and return to local review. A configuration change requires deployment of the server. `GET /api/reader/classify` exposes enabled state, prompt version and configured model, never the key.

Authentication validates the existing Owner Operator Supabase JWT, confirmed email and `owner_op_access_v1` approval. No service-role credential or new database table is required. Each POST accepts one resized JPEG/PNG (maximum 2 MB) plus up to 6,000 OCR characters; remote image URLs and client model/prompt overrides are rejected. AI gets the submitted page and OCR context. It receives no other load/account records. Images and raw responses are not logged or persisted by this endpoint; gateway/provider retention is governed by those services' configured policies.

## Verification

`node --test scripts/reader-ai/test-ai-reader.mjs` checks classification gates, approved-session auth, image validation, account cache isolation, failure/limit handling, preserved primary classification, manual choices and cancellation. `node scripts/reader-ai/browser.mjs` exercises the real scanner and source confirmation in Chromium and WebKit using a stubbed AI response and synthetic OCR. These tests verify integration, not model accuracy on real photographs.

Before production activation, run a real image evaluation covering unsigned BOL, pickup-only signature, delivered/signed POD, receipt/DEF, rate confirmation with fuel surcharge, unloading receipt, and unreadable/mixed pages. Record the model, prompt version, expected type, returned evidence and misses. Never describe an uncalibrated model's certainty as measured accuracy.

References: [Gateway image requests](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions/images), [structured output](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions/structured-outputs), [budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets), [pricing and free tier](https://vercel.com/docs/ai-gateway/pricing).
