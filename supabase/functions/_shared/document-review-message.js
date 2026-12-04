export function documentReviewMessage(kind, loadNumber, label) {
  const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0,120);
  const number = clean(loadNumber);
  const pickup = kind === 'bol';
  const subject = (pickup ? 'Bill of lading' : 'Proof of delivery') + ' – load ' + number;
  const description = pickup ? 'the pickup bill of lading for load ' + number
    : 'the proof of delivery for ' + (clean(label) || 'Delivery') + ' on load ' + number;
  return {subject, body: 'Hello,\n\nAttached is ' + description +
    '. Please confirm the paperwork is OK and we are clear to leave.\n\nThank you,\nNarta Express LLC'};
}
