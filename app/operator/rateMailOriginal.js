// The inbox displays Graph metadata. The server independently verifies the
// original attachment whenever its raw size differs, then pins the digest.
export async function verifiedRateOriginal(data,reportedSize,response){
  if(!(data instanceof Blob)||!Number.isSafeInteger(reportedSize)||reportedSize>12*1024*1024||
      data.size<1||data.size>reportedSize)return false;
  const expected=response?.headers?.get('X-MyLoad-Rate-SHA256');
  // Older servers only return a successful body for exact-size attachments.
  if(expected==null)return data.size===reportedSize;
  if(!/^[0-9a-f]{64}$/.test(expected))return false;
  const digest=await crypto.subtle.digest('SHA-256',await data.arrayBuffer());
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')===expected;
}
