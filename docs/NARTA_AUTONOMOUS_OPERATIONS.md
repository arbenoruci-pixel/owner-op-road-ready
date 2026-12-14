# NARTA Autonomous Operations: evidence-first rollout

This operational release consolidates the office adviser, background shipment checks, verified learning, driver reminders and learned document/FirstLine intake. Company Control opens with AI collapsed. The existing driver wizard, logbook, settlements, send flows and payment records remain authoritative.

## Stage 1 — Digital Twin and evidence evaluation
- Build bounded owner-scoped snapshots of active and recent freight, stop events, exact document associations, current invoice submissions, FirstLine acknowledgment, verified funding, carrier-paid lumper approval, broker requirements and detention deadlines.
- Evaluate 13 versioned deterministic rules. Capture open/recovered episodes; absence, cancellation, reassignment, missing evidence and truncated coverage cannot establish a recovery.
- Run periodic database-only scans, display current evidence and advice in a collapsed Company Control panel, and retain original workflows for resolution.
- Show separate recorded money categories and historical dwell/funding samples. Do not claim losses, guaranteed compensation, predicted ETA, or broker payment speed from these observations.

## Stage 2 — Evolution
- Replay actual recorded timestamps and observe new rule cases in Shadow Mode.
- Require at least one verified recovery before owner approval of an advisory rule. Keep the version and audit history. Approval does not confer execution permission, edit code, or authorize a send.
- Reuse existing verified rate layouts, broker pattern memory and health recoveries. Rule promotion to autonomous actions must add explicit typed allowlists, idempotency, owner scope, tests and separate authorization.

## Implemented execution and intake
- RateCon: discover original PDF attachments, hash at most two small PDFs per mailbox run, and close only byte-identical duplicates with a unique current company document. New/revised PDFs enter Smart Reader review; dispatch confirms driver assignment and changed terms.
- FirstLine: recognize the verified acknowledgment format with an independent mailbox checkpoint. Automatic acknowledgment has its own owner switch and requires a new authenticated reply, exact current invoice, load, and original Internet Message-ID. Provider identifiers without that link stay in review. Mail never establishes Paid.
- Driver reminders: reuse the authorized driver outbox and exact current stop identity. A recognized requirement or handled-but-incomplete stop can receive one deduplicated reminder after 15 minutes, with a 30-minute load cooldown and 20-message company daily limit. Required broker clearance remains authoritative. Unknown send outcomes remain held.
- Broker replies: a separate owner switch permits only a complete, exclusively assigned-driver-name request with independently stored full-message evidence. Mixed, retracted, truncated or unrecognized message text remains for review. Other broker advice is a draft for review.
- Office alerts: a separate switch groups up to eight current cases into the verified company mailbox, with at most four notices per Chicago day, a 30-minute cooldown, and one routine summary during office hours. Each case episode is sent at most once; stale cases and uncertain outcomes cannot trigger repeated sends.
- Office adviser: derive advice from the selected current memo and same-load evidence. Local playbooks are free; model advice shares the existing budget. A durable owner/evidence/model/policy claim reuses completed advice before reserving another call and blocks concurrent or uncertain repeats. Displayed advice expires when the selected or related evidence changes; late responses cannot replace advice for the current evidence.
- Learned corrections: office-approved categories take precedence in interactive review, background classification and retained-evidence replay. Current quotes and numbers stay intact. Classification memory grants no sending or financial permission.
- Recovery: observe verified completion and authoritative receipts. Do not infer recovery from a disappearing case, reassignment, cancellation or missing source. Keep driver settlement payment separate from factor receipt and funding.

## Operational limits
These checks provide evidence and authorized routine actions. They do not autonomously book loads, assign drivers, accept changed rates, sign invoices, mark funding or driver pay, edit logbooks, alter code, or resend uncertain mail. Route/HOS/weather predictions and independent maintenance/compliance modules are outside this release; warehouse dwell and funding samples remain descriptive.

## Release gates
Run isolated SQL and JavaScript contracts, protected-source checks, compile and browser verification before rollout. Apply the proactive, operations, intake, adviser-cache, reviewed-pattern, office-alert and full-message broker-name migrations before publishing the new UI/worker. The operations scan uses database cron every 15 minutes; the mailbox work reuses Broker Watch. Neither adds Vercel cron or a paid monitoring service. Existing direct OpenAI limits remain $5/day and $50 extra per cycle, with separately recorded current-cycle credits.
