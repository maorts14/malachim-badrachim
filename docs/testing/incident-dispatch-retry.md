# Incident dispatch retry

The dispatcher assigns a UUID to a dispatch attempt and reuses it when the same selection is submitted again after an uncertain response. The backend stores the dispatcher, key, normalized incident ID and responder IDs. A matching retry returns the original incident state without dispatching again; a reused key with different details returns HTTP 409.

This matters when the server completed the first request but the browser never received its response. In particular, a volunteer might decline between the first dispatch and its retry. Replaying the first attempt must preserve that decline. A new UUID is an intentional re-dispatch and may reset a declined assignment to pending.

Local verification used a real Chrome request interceptor to forward the first dispatch, have the volunteer decline through the local API, drop the successful response, then retry from the original dialog. The retry returned the same incident with `idempotent_replay: true`; the assignment remained `DECLINED`. PostgreSQL-backed tests cover concurrent same-key retries, reordered responder IDs, conflicting keys, closure after the first dispatch, separate dispatcher accounts and an intentional new dispatch.

Deploy migration `0012_alertdispatchrequest`, the backend CORS allowance for `Idempotency-Key`, and the dashboard together. Older dashboards do not send the key and retain the original retry behavior. Migration 0012 is applied to the local database.
