-- Remove the Graph single-request ceiling from automatic FirstLine PDF generation.
-- Resend allows 40 MB encoded per message. The worker budgets headers, body,
-- MIME wrapping and attachment before taking a dispatch claim. These SQL checks
-- are outer bounds, not a promise that the entire transport budget is usable.
-- Limit inline source material to the archive's 32 MiB working set because
-- rr_company_auto_invoice_next materializes all approved files in one JSON RPC.
-- No job, source, revision, authorization or dispatch state is changed here.
do $firstline_pdf$
declare
  patch record;
  original text;
  updated text;
begin
  for patch in
    select * from (values
      ('rr_lease_private.company_auto_invoice_evidence(uuid,jsonb,jsonb)'::regprocedure,
       'coalesce(scan.byte_size,doc.byte_size) not between 1 and 12582912',
       'coalesce(scan.byte_size,doc.byte_size) not between 1 and 33554432',
       'if bytes_>12582912 then', 'if bytes_>33554432 then'),
      ('public.rr_company_auto_invoice_ready(uuid,uuid,jsonb,text)'::regprocedure,
       'length(p_pdf)>4194304', 'length(p_pdf)>40000000',
       'octet_length(bytes_) not between 12 and 2883584',
       'octet_length(bytes_) not between 12 and 30000000'),
      ('public.rr_company_packet_store(uuid,uuid,uuid,text)'::regprocedure,
       'length(p_pdf)>4194304', 'length(p_pdf)>40000000',
       'octet_length(bytes_) not between 12 and 2883584',
       'octet_length(bytes_) not between 12 and 30000000')
    ) as changes(fn,old_a,new_a,old_b,new_b)
  loop
    original := pg_catalog.pg_get_functiondef(patch.fn);
    if strpos(original,patch.new_a)>0 and strpos(original,patch.new_b)>0
       and strpos(original,patch.old_a)=0 and strpos(original,patch.old_b)=0 then
      continue;
    end if;
    if (length(original)-length(replace(original,patch.old_a,'')))<>length(patch.old_a)
       or (length(original)-length(replace(original,patch.old_b,'')))<>length(patch.old_b) then
      raise exception 'Unexpected FirstLine PDF checks in %',patch.fn;
    end if;
    -- CREATE OR REPLACE retains the existing ACL and all other checks.
    updated := replace(replace(original,patch.old_a,patch.new_a),patch.old_b,patch.new_b);
    execute updated;
  end loop;
end
$firstline_pdf$;
