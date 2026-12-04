const text = value => typeof value === 'string' ? value.trim() : '';

export function stopArrivalTime(value, zone) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', hour:'numeric', minute:'2-digit',
      timeZone:zone || 'UTC', timeZoneName:'short'}).format(new Date(value));
  } catch {
    return new Date(value).toISOString().replace('T', ' ').replace(/:\d{2}\.\d{3}Z$/, ' UTC');
  }
}

export function arrivalMessage(loadNumber, stop, label, arrivedAt) {
  const where = [text(stop.place), text(stop.address)].filter(Boolean).join(', ');
  const time = stopArrivalTime(arrivedAt, stop.zone);
  const subject = ('Arrival at ' + label.toLowerCase() + ' – load ' + loadNumber).replace(/[\r\n]+/g, ' ');
  const body = 'Hello,\n\nI have arrived for ' + label.toLowerCase() + (where ? ' at ' + where : '') +
    (time ? ' on ' + time : '') + ' for load ' + loadNumber + '.\n\nThank you.';
  return {subject, body};
}

export function arrivalBodyWithPods(body, pods) {
  if (!pods.length) return body;
  const stops = [...new Set(pods.map(pod => pod.stopLabel))];
  const attachmentLine = (pods.length === 1 ? 'Attached POD: ' : 'Attached PODs: ') + stops.join(', ') + '.';
  const closing = '\n\nThank you.';
  return body.endsWith(closing)
    ? body.slice(0, -closing.length) + '\n\n' + attachmentLine + closing
    : body + '\n\n' + attachmentLine;
}
