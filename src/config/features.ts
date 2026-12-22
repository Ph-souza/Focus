/**
 * Feature Flags centralizadas do Nexus Focus (Frontend).
 *
 * Para reativar o Mentor Focus temporariamente desativado:
 * - Defina `VITE_ENABLE_MENTOR_FOCUS=true` no ambiente, ou
 * - Altere o fallback abaixo para `true`.
 */
export const ENABLE_MENTOR_FOCUS: boolean =
  import.meta.env.VITE_ENABLE_MENTOR_FOCUS === 'true';
