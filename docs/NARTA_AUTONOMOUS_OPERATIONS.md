# NARTA Autonomous Operations: evidence-first rollout

This is a staged implementation. The owner-only Shadow Mode is a new independent operations layer. The existing driver wizard, logbook, settlements, send flows and payment records remain authoritative and unchanged.

## Stage 1 — Digital Twin and evidence evaluation
- Build bounded owner-scoped snapshots of active and recent freight, stop events, exact document associations, current invoice submissions, FirstLine acknowledgment, verified funding, carrier-paid lumper approval, broker requirements and detention deadlines.
- Evaluate 13 versioned deterministic rules. Capture open/recovered episodes; absence, cancellation, reassignment, missing evidence and truncated coverage cannot establish a recovery.
- Run periodic database-only scans, display current evidence and advice in a collapsed Company Control panel, and retain original workflows for resolution.
- Show separate recorded money categories and historical dwell/funding samples. Do not claim losses, guaranteed compensation, predicted ETA, or broker payment speed from these observations.

## Stage 2 — Evolution
- Replay actual recorded timestamps and observe new rule cases in Shadow Mode.
- Require at least one verified recovery before owner approval of an advisory rule. Keep the version and audit history. Approval does not confer execution permission, edit code, or authorize a send.
- Reuse existing verified rate layouts, broker pattern memory and health recoveries. Rule promotion to autonomous actions must add explicit typed allowlists, idempotency, owner scope, tests and separate authorization.

## Stage 3 — Initial execution adapters and remaining integrations
- RateCon: bounded PDF preflight and exact verified-byte deduplication implemented. New PDFs remain in Smart Reader review; autonomous assignment and revised-term application are future work.
- FirstLine: learned acknowledgment recognition, separate cursor, exact invoice and authenticated reply-parent matching, and separate opt-in to record new exact acknowledgments implemented. Ambiguous parent identifiers require owner review; no automated Paid status from mail.
- Internal office notices: separate owner opt-in, deterministic summaries of still-open verified cases, office-only recipient, grouped and capped claims, durable case-episode deduplication, no uncertain-send retries.
- Broker and driver communication: reuse the already authorized driver outbox, stop checks and exact broker-name exception from the preceding draft. No other AI-generated broker mail without approval.
- Self-healing: reconcile already accepted packets and safe idempotent retries through existing workflows. Never invent events or resend uncertain mail.
- Penalties: expand contract extraction to verified deadlines, amounts and applicability; keep raw original and distinguish actual entitlement from review opportunity.
- Predictive operations: add validated route/ETA, safe HOS read-only context, weather and sufficient historical facility samples. Never alter HOS.
- Maintenance and compliance: connect separately through read-only evidence contracts after scope and protected-module tests.
- Settlement and funding: reconcile exact authoritative statements and current receipts; no automatic monetary adjustment without approved financial workflow.

## Release gates
Run isolated SQL and JavaScript contracts, browser preview, and compare failing broad tests with the unchanged production baseline. Do not ship database or edge changes before verification. No automatic model calls or Vercel cron are introduced by Stage 1.
