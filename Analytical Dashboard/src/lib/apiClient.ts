export type FrontendUserRole = 'ADMIN' | 'EXECUTIVE' | 'STATE_HEAD' | 'TM' | 'LOGISTICS';

export interface FrontendAuthUser {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: FrontendUserRole;
  assignedStates: string[];
  assignedTm: string | null;
  mustChangePassword: boolean;
}

let currentCsrfToken: string | null = null;
const unauthorizedCallbacks = new Set<() => void>();
let fetchPatched = false;

export function setApiCsrfToken(token: string | null): void {
  currentCsrfToken = token || null;
}

export function getApiCsrfToken(): string | null {
  return currentCsrfToken;
}

export function onApiUnauthorized(cb: () => void): () => void {
  unauthorizedCallbacks.add(cb);
  return () => {
    unauthorizedCallbacks.delete(cb);
  };
}

function notifyUnauthorized(): void {
  for (const cb of unauthorizedCallbacks) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Patches global `window.fetch` for same-origin `/api/*` requests so every call automatically sends
 * session cookies (`credentials: 'same-origin'`) and attaches `X-CSRF-Token` on state-changing verbs.
 */
export function installApiSecurityFetchPatch(): void {
  if (fetchPatched || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  fetchPatched = true;
  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const isSameOriginApi =
      rawUrl.startsWith('/api/') ||
      (typeof window !== 'undefined' && rawUrl.startsWith(`${window.location.origin}/api/`));

    if (!isSameOriginApi) {
      return nativeFetch(input, init);
    }

    const method = (
      init?.method ||
      (typeof input === 'object' && !(input instanceof URL) ? input.method : 'GET') ||
      'GET'
    ).toUpperCase();

    const headers = new Headers(
      init?.headers ?? (typeof input === 'object' && !(input instanceof URL) ? input.headers : undefined),
    );
    if (
      currentCsrfToken &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS' &&
      !headers.has('x-csrf-token')
    ) {
      headers.set('x-csrf-token', currentCsrfToken);
    }

    const response = await nativeFetch(input, {
      ...init,
      credentials: init?.credentials ?? 'same-origin',
      headers,
    });

    if (
      response.status === 401 &&
      !rawUrl.includes('/api/auth/login') &&
      !rawUrl.includes('/api/auth/session')
    ) {
      setApiCsrfToken(null);
      notifyUnauthorized();
    }

    return response;
  };
}
