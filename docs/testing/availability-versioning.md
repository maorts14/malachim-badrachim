# Availability update ordering

Volunteer availability is protected by a server-owned `availability_revision`. A client reads the current revision from `GET /api/user/profile/`, then sends that integer with `is_available` in `PUT /api/user/update_profile/`. Each accepted update increments the revision, even if the requested value is unchanged. A stale revision returns HTTP 409 with the current profile in `profile`; it does not update any submitted fields. Missing, negative, boolean, non-integer, or out-of-range revisions return HTTP 400. Profile edits that do not change availability do not require a revision. Manager updates through the general profile endpoint cannot change availability.

Retries of the same offline intent must reuse its original revision. A conflict where the returned value already matches the intended value can acknowledge that intent; when the server has a different value, the app must surface the conflict and obtain a fresh user decision instead of silently replaying an old intent over another device's newer choice. A captured user ID should accompany queued updates so the server rejects retries sent under a different account.

## Local upgrade

Apply migration `0010_userprofile_availability_revision` before starting the updated backend, then install the matching mobile build. Existing profiles start at revision 0. Older mobile builds that write availability without a revision receive HTTP 400 and cannot change that field; this is intentional so old in-flight requests cannot silently bypass ordering protection. Other profile edits remain compatible. Do not deploy only one side of the change while users rely on availability updates.

This protects ordering between requests based on the same previously observed state; it does not establish a universal order for decisions made independently while devices are offline. Conflicts require an explicit resolution.
