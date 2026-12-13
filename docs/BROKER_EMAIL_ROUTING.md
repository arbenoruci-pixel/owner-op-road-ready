# Broker email routing

Owner-only controls on the load detail choose Broker only (legacy default) or a specific verified Outlook Reply All thread for each of pickup arrival, pickup documents, delivery arrival and POD. Each source must match the exact current load number and assigned broker sender scope. The user explicitly approves the original visible To and CC; BCC is never obtained or reused. Reply-To takes precedence over From. The source is fetched again on save and its digest must match the preview.

Outbound messages retain the verified docs sender and office CC, plus existing driver copies. Resend receives the original reply subject and RFC Message-ID in In-Reply-To and References. Mail clients decide whether to display the same conversation; confirm on a controlled recipient before using this on real freight. No Chain API access is implied; email only reaches Chain when its approved address is included. In-transit scheduled updates remain a separate feature.

The server pins an approved route to the existing logical send job before submission, including multipart jobs. Legacy partial sends retain their original single-broker route. Changing the broker or load number holds stale routing for review. No automatic resend of an uncertain provider submission. Facility and office notices, authentication messages, settlement and factoring emails are unchanged.

Rollout: apply the migration and verify the private RPC permissions first; deploy rr-broker-watch and all four operational mail workers together before enabling the UI; run a controlled delivery test through Resend and verify actual recipients and original thread. Do not send a test to a real broker. No production rollout in this draft PR.
