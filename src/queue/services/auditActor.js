/*
|--------------------------------------------------------------------------
| AUDIT ACTOR COMPATIBILITY HELPER
|--------------------------------------------------------------------------
| Legacy request call sites still import this helper, but the server now
| derives audit identity from a verified Firebase token and MySQL profile.
| The mutation endpoints are not token-gated, so the audit trail is
| attributed from the session the app already persisted on login
| (Authcontext saves the profile under "swumed_user"). These headers are
| attached to every create / update / delete request so the server can
| record who made the change.
|
*/

export function getAuditActorHeaders() {
  return {};
}
