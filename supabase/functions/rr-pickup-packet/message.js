// Kept independent from credentials and server code for the driver's exact preview.
export const pickupOffice = 'nartaexpress@hotmail.com';
export const pickupMailMaxBytes = 2_900_000;
export const pickupMailMaxFiles = 25;

export function pickupPacketMessage(loadNumber, awaitBrokerOk) {
  const number = String(loadNumber || '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ')
    .trim().replace(/^#+/,'').slice(0,120);
  const reference = number ? 'Load #' + number : 'Pickup';
  return {
    subject: reference + ' | Loaded – pickup documents',
    body: [
      'Hello,',
      'The truck is loaded' + (number ? ' for load #' + number : '') + '. The BOL and selected pickup documents are attached.',
      awaitBrokerOk ? 'Please confirm receipt and let us know when the driver is cleared to leave.' : 'Please confirm receipt.',
      'Thank you,\nNarta Express LLC',
    ].join('\n\n'),
  };
}
