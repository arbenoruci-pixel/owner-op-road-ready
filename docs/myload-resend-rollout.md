# MyLoad Resend rollout — staging ONLY

## Goal
Keep `nartaexpress@hotmail.com` in both CC and Reply-To, while authorized BOL/POD packets are submitted from a verified Narta-owned business domain via Resend. Driver continues to save signed originals on each load.

## Current state
- PR #361 is a **draft**. Nothing is merged or live.
- Node synthetic transport and webhook tests run in GitHub Actions (no real emails).
- Factoring invoices are **intentionally kept on the existing approved sending/draft workflow**. Never switch FirstLine without sender approval.
- No paid services, domain registration or API secrets have been created by these commits.
- The current pickup partition boundary is 2.9 MB (legacy Graph request limit). A later coordinated database + client change is required to combine larger packets into one email.
- The current request-driven send initiation is not a guaranteed server-side durable queue if the phone loses network before enqueuing. Add a server-owned outbox before declaring production ready.
- Production logbook/HOS remains untouched.

## External setup required (human account owner)
1. Connect Resend account, verify company ownership and select a domain actually owned by Narta (do not assume nartaexpress.com is available).
2. Register/purchase a domain only after owner approves checkout price. Avoid any duplicate domain purchase.
3. Configure DNS at registrar: Resend-provided SPF/DKIM and recommended DMARC, verify sender domain in Resend.
4. Restrict a send-only Resend API key to the verified Narta sender domain. Keep it in Supabase Edge Function secrets (never git, client, Vercel NEXT_PUBLIC or logs).
5. Record Resend webhook signing secret securely. Configure URL:
   `https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-resend-webhook`
   with `verify_jwt=false` because this is authenticated by the Svix/Resend raw-body HMAC signature.
6. Set server environment variables (examples, do not commit values):
   - `RESEND_API_KEY`
   - `RR_RESEND_FROM=docs@<verified-narta-owned-domain>`
   - `RESEND_WEBHOOK_SECRET`
   - `RR_MAIL_MODE=verified_resend_delivery`
   - `RR_RESEND_LIVE_ENABLED=true`
   Keep last 2 flags OFF until staging tests + signed canary pass.
7. Apply reviewed migration `supabase/migrations/20261212073000_resend_broker_receipts.sql` only after staging security review; deploy Edge Functions with their relative shared imports. Review RLS and service_role grants.
8. Verify with synthetic identities that spoofed webhooks fail, a CC bounce cannot overwrite the broker status, no duplicate invoice, and original PDFs/images are byte-for-byte unchanged.
9. Test one controlled internal load (never a real broker as first test). Confirm Resend API submission, signed broker-recipient delivered/bounced webhook, Hotmail reply routing, and receiver mail headers.
10. Complete server-owned durable outbox, single-packet BOL/cargo/seal assembly and crash-resume tests before any live driver switch.
11. Seek approval from FirstLine Funding and update their whitelist for new From address before touching factoring invoices.
12. Preserve manual Hotmail draft recovery until a confirmed live canary and roll-back plan.

## Relevant official docs
- https://resend.com/docs/api-reference/emails/send-email
- https://resend.com/docs/dashboard/domains/introduction
- https://resend.com/changelog/managing-webhooks-via-api
- https://supabase.com/docs/guides/database/webhooks

## Security controls
- Sender may never be a public mailbox domain; no client-selected From or raw API key.
- Trust only existing server-validated broker recipients. Copies only to Narta Hotmail and previously reviewed driver CC.
- API provider submission (HTTP 200) is `submitted`; signed `email.delivered` webhook is broker SMTP acceptance; actual business/processing acknowledgement must be recorded separately.
- Idempotency key stable per existing load/stop job; no blind replay on ambiguous timeout. Provider idempotency is limited to 24h.
- Keep job/source ownership, exact document IDs and source hashes. Never rewrite originals.
