import { auth } from '../../firebase';

/** Attach the current Firebase ID token when one exists. Public patient APIs
 * continue to work without a signed-in user; protected staff APIs receive a
 * verified bearer token for server-side authorization. */
export async function authorizedFetch(input, init = {}) {
  const headers = new Headers(init.headers || {});
  const user = auth.currentUser;
  if (user) headers.set('Authorization', `Bearer ${await user.getIdToken()}`);
  return globalThis.fetch(input, { ...init, headers });
}
