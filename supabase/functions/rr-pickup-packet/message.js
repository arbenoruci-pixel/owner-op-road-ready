// Kept independent from credentials and server code for the driver's exact preview.
export const pickupOffice = 'nartaexpress@hotmail.com';
// Per-message receiving budget including room for base64 and MIME overhead.
export const pickupMailMaxBytes = 18_000_000;
export const pickupMailMaxFiles = 25;

export function pickupPacketMessage(loadNumber, awaitBrokerOk, part=1, parts=1) {
  const number = String(loadNumber || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
    .trim().replace(/^#+/,'').slice(0,120);
  const reference = number ? 'Load #' + number : 'Pickup';
  return {
    subject: reference + ' | Loaded – pickup documents' + (parts>1 ? ' ('+part+' of '+parts+')' : ''),
    body: [
      'Hello,',
      'The truck is loaded' + (number ? ' for load #' + number : '') + '. ' + (parts>1
        ? 'This is part '+part+' of '+parts+' of the pickup documents. Please keep all parts together.'
        : 'The BOL and selected pickup documents are attached.'),
      part<parts ? 'The remaining documents will follow.' :
        awaitBrokerOk ? 'Please confirm receipt and let us know when the driver is cleared to leave.' : 'Please confirm receipt.',
      'Thank you,\nNarta Express LLC',
    ].join('\n\n'),
  };
}
