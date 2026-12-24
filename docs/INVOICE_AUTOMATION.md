# Reviewed invoice automation

Completed trips in Company Control are ordered by their actual delivery day. When that day is unavailable, the list labels the fallback evidence (POD receipt, delivery appointment, pickup or last update). All history pages are fetched before display pagination. Invoice email failure is shown separately from shipment completion.

The owner invoice wizard reads driver lumper reports, keeps the approved freight amount, and assembles the invoice, current RateCon, approved delivery proofs and selected receipts. Browser generation and background generation use the same PDF renderer. The manual workflow remains available for document corrections and cases outside automatic eligibility.

Automatic invoices use a separate owner switch under Narta AI. Enabling records a boundary for future delivery transitions; it never backfills old delivered loads or retries a previously submitted invoice. The owner reviews each exact packet's signed documents and charges before allowing automatic submission. That approval binds original document hashes, current scan revisions, complete approved delivery coverage, delivery details and charge decisions. It never creates or inserts a signature.

The existing Broker Watch wake processes at most two approved invoices. Before submission, the database rechecks the current evidence and switch, and the sender uses the existing invoice reservation, immutable PDF archive and provider receipt path. Changed or missing evidence, unsupported documents and uncertain results remain held for review. A durable provider receipt prevents releasing an invoice as “not sent,” including after a later bounce. Provider submission, FirstLine acknowledgment and payment remain distinct.

Recipient: `ffg@firstlinefundinggroup.com`. Sender: the already authorized `docs@nartaexpress.com`; office copy and reply address: `nartaexpress@hotmail.com`. No model inference, new Vercel schedule or new paid service is required.

Install the packet receipt guard, automatic invoice and office-status recovery migrations before deploying the updated `rr-broker-watch` and `rr-company-packet-send` functions and owner UI. Authorized office reviewers retain their existing manual sharing access. A verified non-submission can restore manual sending when the original attempt is retryable and no provider receipt or active attempt exists; the automatic job remains reserved against automatic retry. Validate the SQL-to-PDF-to-claim integration, receipt recovery guards, mocked transport races, invoice wizard runtime, settings readback, chronological pagination and protected-source checks before enabling.

Existing logbook records, the protected DOT workflow, the driver wizard, settlements and payment records are outside this change.

## Large FirstLine packets

The browser and the scheduled worker compress eligible streams in the outgoing copy using lossless Deflate. JPEG scans retain their original encoded image data. No pages are rasterized or resized by this automatic step. Original document hashes and approved revisions are still checked before assembly. The archived PDF must match the submitted bytes.

The direct sender budgets for [Resend's encoded message size](https://resend.com/docs/dashboard/emails/attachments), including Base64 wrapping and message overhead. The inline database handoff uses the archive's 32 MiB working set. A packet exceeding the transport budget stays on hold before any provider claim. Do not send a second copy or retry an ambiguous submission. Outlook drafts retain their separate attachment rules.
