-- Pure byte-transport regression. No user rows, roles, claims or routines are
-- modified. Can run read-only before or after the migration.
do $test$
declare
  size integer;
  part integer;
  original bytea;
  bytes bytea;
  reconstructed bytea;
  encoded text;
begin
  assert length(encode(decode(repeat('00',49152),'hex'),'base64'))=66398,
    'The full-chunk fixture must reproduce PostgreSQL line wrapping';
  foreach size in array array[1,2,3,57,58,49151,49152,49153,98304,379741] loop
    -- Include binary NUL, high bytes and literal LF/CR in the original itself.
    original:=substring(decode(repeat('00ff0a0d5a',(size+4)/5),'hex') from 1 for size);
    reconstructed:=''::bytea;
    for part in 0..((size-1)/49152) loop
      bytes:=substring(original from part*49152+1 for 49152);
      encoded:=translate(encode(bytes,'base64'),chr(10),'');
      assert length(encoded)<=65536, 'Every encoded chunk must fit the strict upload limit';
      assert encoded!~'[[:space:]]', 'Transport base64 must be canonical';
      assert decode(encoded,'base64')=bytes, 'Canonicalization must retain every original byte';
      assert octet_length(decode(encoded,'base64'))=least(49152,size-part*49152),
        'The existing exact chunk-size contract must hold';
      reconstructed:=reconstructed||decode(encoded,'base64');
    end loop;
    assert reconstructed=original, 'Chunked transport must reconstruct the complete original';
    assert sha256(reconstructed)=sha256(original), 'The original hash must be unchanged';
  end loop;
end $test$;

select 'PASS: 10 binary originals, chunk boundaries, exact lengths and SHA-256 preserved' as result;
