const office = 'nartaexpress@hotmail.com';
const addressPattern = /^[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const officeMailStates = new Set(['ready','retry','sending','review','accepted']);

function contact(to, cc) {
  if (typeof to !== 'string' || !addressPattern.test(to) || to !== to.trim() ||
      typeof cc !== 'string' || cc.toLowerCase() !== office) return null;
  return {recipient:to, cc:office};
}

// The grant endpoint verifies the current load, pickup, document and assigned broker.
// Only a verified Narta contact can be used for a manual file attachment if link creation fails.
export async function prepareBolReview({client,requestApi,loadId,stopKey,documentId,origin}) {
  const params = {loadId,stopKey,documentId};
  try {
    const result = await requestApi(client,'bol/review-link',params);
    const recipients = contact(result?.recipient,result?.cc);
    if (recipients) {
      if (!result.url) return {...recipients,attachmentOnly:true};
      const url = new URL(result.url,origin);
      const trusted = url.origin === origin || url.origin === 'https://owner-op-road-ready.vercel.app';
      const expires = Date.parse(result.expiresAt);
      if (trusted && url.pathname === '/bol-review' && /^#[a-f\d-]{36}$/i.test(url.hash) &&
          !url.search && !url.username && !url.password && Number.isFinite(expires) && expires > Date.now()) {
        return {...recipients,url:url.href,expires};
      }
    }
  } catch { /* A saved original can still be attached when the review link is unavailable. */ }
  try {
    const {data,error} = await client.rpc('rr_driver_bol_mail_status',{
      p_load_id:loadId,p_stop_key:stopKey,p_document_id:documentId,
    });
    const recipients = !error && officeMailStates.has(data?.status) && contact(data.recipient,office);
    if (recipients) return {...recipients,attachmentOnly:true};
  } catch { /* Leave the saved original untouched for another attempt. */ }
  return {error:'Your BOL is saved. Check your connection or ask dispatch to confirm the assigned broker email.'};
}

const singleLine = value => String(value ?? '').replace(/[\x00-\x1f\x7f]+/g,' ').trim();

export function bolReviewDraft({recipient,cc,loadNumber,stopLabel,place,url}) {
  const recipients = contact(recipient,cc);
  if (!recipients) return null;
  const number = singleLine(loadNumber);
  const location = [singleLine(stopLabel),singleLine(place)].filter(Boolean).join(' · ');
  const subject = 'BOL review and clearance to depart' + (number ? ' · Load #' + number : '');
  const request = 'Please review the pickup BOL' + (number ? ' for load #' + number : '') +
    (location ? ' (' + location + ')' : '') + ' and confirm everything is in order and I am cleared to depart.';
  const body = ['Hello,',request,...(url ? ['Pickup BOL: ' + url] : []),'Thank you.'].join('\r\n\r\n');
  const href = 'mailto:' + encodeURIComponent(recipient).replace('%40','@') + '?cc=' + encodeURIComponent(cc) +
    '&subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  return {subject,request,href};
}

// A successful upload may finish after another tap has started. Only the tap
// which saved this BOL may launch a mail app automatically.
export function captureBolMailGesture(browser = window) {
  const doc = browser.document;
  const activation = browser.navigator.userActivation;
  if (!activation?.isActive || doc.visibilityState !== 'visible') return null;
  const control = new AbortController();
  const cancel = () => control.abort();
  const options = {capture:true,signal:control.signal};
  for (const event of ['pointerdown','keydown','visibilitychange']) doc.addEventListener(event,cancel,options);
  for (const event of ['blur','pagehide']) browser.addEventListener(event,cancel,options);
  return {
    cancel,
    take() {
      const eligible = !control.signal.aborted && activation.isActive && doc.visibilityState === 'visible';
      cancel();
      return eligible;
    },
  };
}
