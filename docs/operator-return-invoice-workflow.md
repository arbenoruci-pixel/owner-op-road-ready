# Return resolution and invoice workflow

The office workflow keeps returned-goods evidence on the load and includes it in the next invoice packet. Resolving a return never sends a broker email and never replaces signed delivery proof.

## Office actions

1. Open the product-return hold in Company Inbox.
2. Upload the return receipt or select an existing saved receipt.
3. Open the original, confirm the resolution, and choose **Confirm return resolved**.
4. Choose **Review invoice**. Check the amount, signed delivery PODs and additional paperwork before sending.

Cargo images can be filed explicitly as supporting photos in POD review. They remain available on the load and do not establish delivery coverage. Office-uploaded signed PODs use the office approval route even when an existing owner-upload provenance record is present.

## API map

| Action | RPC | Result |
| --- | --- | --- |
| Save supporting original | `rr_add_load_supplement` | Same-load document ID and checksum |
| List eligible resolution evidence | `rr_product_return_resolution_documents` | Intact saved supplemental originals |
| Resolve one return | `rr_resolve_product_return_with_evidence` | `true` for an exact saved resolution; other holds remain |
| Read invoice supplements | `rr_company_invoice_supplements` | Required additional paperwork marked `invoice_supplement: true` |
| Approve office POD | `rr_company_confirm_office_pod` | Reviewed proof linked to the specified delivery |
| Keep a cargo image | `rr_company_file_supporting_photo` | Original retained and excluded from signed-POD review |
| Check prior invoice submission | `rr_company_packet_status` | Existing claim status |
| Finalize a stored provider receipt | `rr_company_packet_verify_submission` | Status backed by the exact archived claim and provider receipt |

All office calls use the signed-in user's existing app session. Never place service credentials in a browser or client bundle. Server functions independently validate access, load, original checksum, current assignment and relevant review state.

## Submission evidence

- Invoice transport uses Resend. Outlook Sent Items alone cannot establish whether an app invoice was submitted.
- A provider submission is distinct from a FirstLine acknowledgement and from payment.
- One immediate replay may recover a lost transport response using the identical request and idempotency key. A later status check does not send mail.
- Keep ambiguous submissions locked. Check the archived claim and durable provider receipt before any explicitly authorized recovery.
- Supplemental PDFs are included in automatic invoices. Existing automatic processing holds unsupported image originals for manual review; the manual packet path supports supported images.
- Existing invoices are retained. New documents do not silently replace or resend an already submitted invoice.

The workflow uses existing services and scheduling. It does not change logbook or DOT behavior.
