# Voice access after removing a group member

## Current app: known limitation

Removing a volunteer from a group asks LiveKit to disconnect that participant without interrupting the rest of the room. The backend refuses to issue the removed volunteer a new group token. However, the self-hosted LiveKit 1.9.10 server used by the local stack does not revoke previously issued tokens on removal, so a removed volunteer who retained a token can rejoin until that token expires. If the disconnect request fails, the membership change currently still succeeds and the participant may remain connected.

This is an unresolved access-control issue. Do not represent membership removal as immediate and reliable voice access revocation. A shorter token lifetime limits some exposure but does not immediately revoke a cached or server-refreshed token. Deleting or rotating the room would invalidate its old tokens, but also disconnects all participants, contrary to the requested behavior.

LiveKit's [token documentation](https://docs.livekit.io/frontends/reference/tokens-grants/) describes the limitation of its released self-hosted server and the separate Cloud revocation behavior.

## Isolated upstream prototype, 27 November 2026

The unreleased upstream LiveKit `master` commit [`8179b3a117d89def7329a7d525facac60532b40e`](https://github.com/livekit/livekit/commit/8179b3a117d89def7329a7d525facac60532b40e) contains an opt-in token revocation store. I built that exact revision and ran it separately from the app on local test ports with `token_revocation.enabled: true` and a 20-minute revocation retention. Using two real LiveKit clients, a 15-minute room token, and `RemoveParticipant` with an explicit cutoff one second ahead of the test clock:

- The removed client disconnected, while the other client remained connected.
- The removed client's original token was rejected by `/rtc/validate` and a connection attempt.
- A newly issued token for the same identity connected after the cutoff had passed.

This was a short local single-node experiment with an in-memory store, not an integration test of the app, a production configuration, a sustained concurrency test, or proof that all refreshed tokens are rejected in all races. The experiment did not replace the app's pinned server. The official self-hosted documentation still describes token revocation as unavailable, so this unreleased implementation must not be treated as a supported deployment guarantee.

## Work needed before adopting a supported release

1. Select a stable upstream release that documents and supports targeted revocation; pin its version and verify client compatibility.
2. Enable the revocation store and configure shared durable-enough state for the deployment topology. Verify behavior across server nodes, restarts, and datastore outages. Set revocation retention longer than every token lifetime the server can issue or refresh, including clock leeway.
3. Pass an explicit, tested cutoff when removing each identity. Account for clock skew, same-second issuance, the server's refreshed tokens and the timing of re-adding a member. Do not assume an API success proves revocation is enabled: older servers can accept the request while ignoring the field.
4. Change both membership-edit and remove-user paths so failure to disconnect **and revoke** is surfaced rather than silently reporting success. Coordinate database locking and the remote call so concurrent token issuance and membership changes cannot restore access. Review the upstream removal/revocation ordering and test repeated rejoin attempts during removal; a cached token may race a disconnect before its revocation is stored.
5. Add a deployment probe that creates a disposable room, positively validates a token, revokes that identity, confirms rejection of that same token, and verifies another participant remains connected. Exercise it against each relevant signal/API endpoint and add integration tests for online, offline, already-disconnected, re-added, concurrent, and service-failure cases.

Until those checks pass in the actual deployment, the existing limitation remains open.
