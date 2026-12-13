# Narta Intelligence — implementation and release boundaries

RoadReady / MyLoad share a company role policy, existing verified layout and broker memory, and a new server-side direct OpenAI budget gate. This is phase 1, not a general autonomous agent.

## Runtime contract
- Local reader and existing reviewed layouts run first; AI handles only the existing reader's unresolved work. A cached answer does not consume a new reservation. All output keeps existing schema validation and evidence rules.
- The pinned direct model is gpt-5.4-mini-2026-03-17, standard inference, no storage request, no tools, no provider cascade. Pricing checked against https://developers.openai.com/api/docs/models/gpt-5.4-mini on 2026-12-13: input $0.75 and output $4.50 per million tokens. Recheck pricing/availability before activation. The app conservatively holds $0.40 per request and reconciles against reported tokens using noncached rates plus 10%. This is an application limit, not an authoritative invoice or organization-wide spend limit. Other applications or API keys can use the same OpenAI credits independently.
- Budget default $50 per cycle beginning on day 9 Chicago time; $5 daily; maximum 80 calls/day; user can change the cycle budget from $1 to $50 (hard database ceiling). A two-pass scan reserves both calls atomically. Unknown outcomes remain held. No automatic top-up or other provider.
- Use new private tables and explicit owner authorization; a dedicated 256-bit server token (hash in DB only) protects reserve/settle. The existing owner_op approval remains required for reader access. Direct reader access is limited to owner and assigned active drivers. The panel shows the database switch, estimates, reservations and existing company learning counts. Turning off this direct path does not disable legacy gateway or external applications.
- Neither provider nor learning system can edit HOS, signed logs, inspection exports, financial records or deployment code. No protected files changed.

## Safe rollout
1. Run synthetic SQL, reader, integration, lock and mobile regressions. Do not run synthetic SQL against production.
2. Deploy additive private schema with control off. An administrator binds the verified office owner and SHA-256 of a random server token using the existing database admin connection; never put token or API key in public source, logs, chat or client env. No auto-reload.
3. Configure sensitive server variables ROADREADY_AI_PROVIDER=openai, READER_AI_ENABLED=true, OPENAI_API_KEY, ROADREADY_AI_CONTROL_TOKEN. Set them only in this project/approved environment. If credentials or budget gate are unavailable, direct AI is disabled/fails closed; local review continues. Do not fall back to a paid gateway.
4. Validate a synthetic representative document with a single approved request, reconcile the provider's usage and confirm real costs. Then enable the owner switch with $50. Existing gateway mode is unchanged until this explicit cutover.
5. The integrated broker candidate uses the same central controller for manual and scheduled review. The old branch #380 is superseded for integration purposes, not deployed. Its already installed migration history must be reconciled before applying only missing migrations. The broker operational migration filename has a unique version to avoid the existing lumper migration. Broker AI requires explicit direct OpenAI configuration; no new Gateway calls.
6. Continue event and verified solution memory using existing receipts/outboxes and immutable source references. Reuse existing financial and driver workflows; preserve exact load identity and current values. Later modules must call the same budget gate before any paid provider request.

This phase does not claim that auto driver email, new problem-memory storage, or OpenAI credits are active in production. The existing DOT workflow and logbook are locked.

## Verified pickup completion learning
- The local health monitor now observes a fully accepted pickup email with a current handled stop still unfinished after 15 minutes (or 15 minutes after required clearance, if later). It ignores partial receipts, unrelated/stale stops, test and other-company loads, and legitimate clearance waits. A completed stop is learned only from its matching server completion evidence. Advisory only: never send another email, invent a driver action or edit a logbook.

## Release test maintenance
The existing Date Transfer and duty graph contracts now use the previously tested stage-specific transfer callback and actual owned driving session fixture. All original behavioral checks remain. CI uses the project's required Node 24. No protected source or runtime lock files change. Browser regressions still require their own verification; do not bypass them.

## Owner setup verification
The owner can verify the direct OpenAI configuration before enabling it. The private-budget token check is read-only and the OpenAI request retrieves only the pinned model metadata (`GET /v1/models/{model}`); no freight data, inference, reservations or payment requests are involved. The UI requires a successful check and rechecks on enable. It cannot guarantee available provider credits or completion permissions; the subsequent separately authorized synthetic inference remains necessary. Missing/invalid credentials or an unverified budget gate fail closed. The existing legacy reader path is unchanged until cutover.
