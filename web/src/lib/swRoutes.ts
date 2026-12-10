/**
 * Paths the service worker never answers from the cached `index.html`: the server answers
 * them. `/api/` is the API; `/accesso` is where the app goes when the Cloudflare Access
 * session has expired, so the browser really reaches the network and Access shows its login.
 */
export const NAVIGATION_DENYLIST: RegExp[] = [/^\/api\//, /^\/accesso(\/|$|\?)/]
