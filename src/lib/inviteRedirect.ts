const PENDING_INVITE_REDIRECT_KEY = 'nexus_pending_invite_redirect';
const SAFE_INVITE_PATH_REGEX = /^\/convite\/[A-Za-z0-9-]{4,40}$/;

/**
 * Valida estritamente que o destino de redirecionamento é uma rota interna `/convite/:code`,
 * prevenindo vulnerabilidades de Open Redirect.
 */
export function sanitizeInviteRedirectPath(candidate?: string | null): string | null {
  if (!candidate || typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/convite/') || trimmed.startsWith('//')) return null;
  if (!SAFE_INVITE_PATH_REGEX.test(trimmed)) return null;
  const parts = trimmed.split('/');
  const normalizedCode = (parts[2] || '').trim().toUpperCase();
  return normalizedCode ? `/convite/${normalizedCode}` : null;
}

export function savePendingInviteRedirect(codeOrPath: string): string | null {
  const path = codeOrPath.startsWith('/convite/')
    ? sanitizeInviteRedirectPath(codeOrPath)
    : sanitizeInviteRedirectPath(`/convite/${codeOrPath.trim().toUpperCase()}`);

  if (!path) return null;

  try {
    sessionStorage.setItem(PENDING_INVITE_REDIRECT_KEY, path);
  } catch {
    // Ignora caso sessionStorage esteja indisponível (modo privado restrito)
  }
  return path;
}

export function peekPendingInviteRedirect(
  queryRedirect?: string | null,
  statePathname?: string | null
): string | null {
  const fromQuery = sanitizeInviteRedirectPath(queryRedirect);
  if (fromQuery) return fromQuery;

  const fromState = sanitizeInviteRedirectPath(statePathname);
  if (fromState) return fromState;

  try {
    const fromStorage = sessionStorage.getItem(PENDING_INVITE_REDIRECT_KEY);
    return sanitizeInviteRedirectPath(fromStorage);
  } catch {
    return null;
  }
}

export function clearPendingInviteRedirect(): void {
  try {
    sessionStorage.removeItem(PENDING_INVITE_REDIRECT_KEY);
  } catch {
    // Silencioso
  }
}

export function consumePendingInviteRedirect(
  queryRedirect?: string | null,
  statePathname?: string | null
): string | null {
  const target = peekPendingInviteRedirect(queryRedirect, statePathname);
  if (target) {
    clearPendingInviteRedirect();
  }
  return target;
}
