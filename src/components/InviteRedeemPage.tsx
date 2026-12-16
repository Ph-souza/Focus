import React, { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  Loader2,
  ArrowRight,
  Sparkles,
  LogOut,
  Lock,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { signOutUser } from '../lib/firebase';
import { getApiUrl } from '../lib/api';
import {
  clearPendingInviteRedirect,
  savePendingInviteRedirect,
} from '../lib/inviteRedirect';
import { NexusFocusLogo } from './AuraLogo';

type InviteViewStatus =
  | 'loading'
  | 'active'
  | 'used'
  | 'revoked'
  | 'invalid'
  | 'error'
  | 'redeemed'
  | 'already_lifetime';

interface PublicInviteStatusPayload {
  valid: boolean;
  status: 'active' | 'used' | 'revoked' | 'invalid' | 'error';
  plan: string | null;
  duration: string | null;
  partner_name: string | null;
}

export function InviteRedeemPage() {
  const { code: rawCode } = useParams<{ code: string }>();
  const normalizedCode = (rawCode || '').trim().toUpperCase();
  const navigate = useNavigate();
  const { currentUser, isLoading: authLoading } = useAuth();

  const [viewStatus, setViewStatus] = useState<InviteViewStatus>('loading');
  const [inviteMeta, setInviteMeta] = useState<{
    plan: string;
    duration: string;
    partnerName: string;
  }>({
    plan: 'elite',
    duration: 'lifetime',
    partnerName: '',
  });
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchInviteStatus = useCallback(async () => {
    if (!normalizedCode || !/^[A-Z0-9-]{4,40}$/.test(normalizedCode)) {
      setViewStatus('invalid');
      return;
    }

    setViewStatus('loading');
    setActionError(null);

    try {
      const res = await fetch(
        getApiUrl(`/api/invites/${encodeURIComponent(normalizedCode)}/status`),
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        }
      );

      const data = (await res.json().catch(() => null)) as PublicInviteStatusPayload | null;

      if (!data) {
        setViewStatus(res.status === 404 ? 'invalid' : 'error');
        return;
      }

      setInviteMeta({
        plan: data.plan || 'elite',
        duration: data.duration || 'lifetime',
        partnerName: data.partner_name || '',
      });

      if (data.status === 'active' && data.valid) {
        setViewStatus('active');
      } else if (data.status === 'used') {
        setViewStatus('used');
      } else if (data.status === 'revoked') {
        setViewStatus('revoked');
      } else if (res.status >= 500 || data.status === 'error') {
        setViewStatus('error');
      } else {
        setViewStatus('invalid');
      }
    } catch (err) {
      console.error('[InviteRedeemPage] Erro ao consultar status do convite:', err);
      setViewStatus('error');
    }
  }, [normalizedCode]);

  useEffect(() => {
    void fetchInviteStatus();
  }, [fetchInviteStatus]);

  const handleGoToAuth = (mode?: 'signup' | 'login') => {
    const redirectPath = savePendingInviteRedirect(normalizedCode) || `/convite/${normalizedCode}`;
    const modeQuery = mode === 'signup' ? '&mode=register' : '';
    navigate(`/login?redirect=${encodeURIComponent(redirectPath)}${modeQuery}`);
  };

  const handleSwitchAccount = async () => {
    const redirectPath = savePendingInviteRedirect(normalizedCode) || `/convite/${normalizedCode}`;
    await signOutUser();
    navigate(`/login?redirect=${encodeURIComponent(redirectPath)}`);
  };

  const handleRedeem = async () => {
    if (!currentUser || isRedeeming) return;

    setIsRedeeming(true);
    setActionError(null);

    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(
        getApiUrl(`/api/invites/${encodeURIComponent(normalizedCode)}/redeem`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
        }
      );

      const data = await res.json().catch(() => ({}));

      if (res.ok && data.success) {
        clearPendingInviteRedirect();
        setViewStatus('redeemed');
        setTimeout(() => {
          navigate('/dashboard', { replace: true });
        }, 2200);
        return;
      }

      if (res.status === 409 && data.code === 'ALREADY_LIFETIME') {
        clearPendingInviteRedirect();
        setViewStatus('already_lifetime');
        return;
      }

      if (res.status === 409 && data.code === 'INVITE_ALREADY_USED') {
        setViewStatus('used');
        return;
      }

      if (res.status === 410 || data.code === 'INVITE_REVOKED') {
        setViewStatus('revoked');
        return;
      }

      if (res.status === 404 || data.code === 'INVITE_NOT_FOUND') {
        setViewStatus('invalid');
        return;
      }

      setActionError(data.error || 'Não foi possível ativar o convite. Tente novamente.');
    } catch (err: any) {
      console.error('[InviteRedeemPage] Erro ao resgatar convite:', err);
      setActionError('Erro de conexão com o servidor. Verifique sua internet e tente novamente.');
    } finally {
      setIsRedeeming(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#09090b] text-white flex flex-col items-center justify-center px-4 py-10 relative overflow-hidden">
      {/* Iluminação ambiente sutil */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(37,99,235,0.16),_transparent_60%)] pointer-events-none" />

      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45 }}
        className="w-full max-w-md relative z-10"
      >
        {/* Identidade Nexus Focus */}
        <div className="flex flex-col items-center text-center mb-6">
          <Link
            to="/homepage"
            className="w-16 h-16 rounded-2xl bg-white/95 flex items-center justify-center shadow-xl mb-4 transition-transform hover:scale-105"
          >
            <NexusFocusLogo className="w-10 h-10" variant="dark" />
          </Link>
          <span className="text-xs font-bold tracking-[0.24em] text-zinc-400 uppercase">
            NEXUS FOCUS
          </span>
        </div>

        {/* Card Principal */}
        <div className="rounded-3xl bg-[#141418]/95 border border-white/10 p-6 sm:p-8 shadow-2xl backdrop-blur-xl">
          {viewStatus === 'loading' || authLoading ? (
            <div className="py-10 flex flex-col items-center text-center gap-3">
              <Loader2 className="w-9 h-9 text-blue-500 animate-spin" />
              <p className="text-sm text-zinc-300 font-medium">
                Verificando credencial do convite...
              </p>
            </div>
          ) : viewStatus === 'active' ? (
            <div className="space-y-6">
              <div className="flex flex-col items-center text-center">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-semibold mb-3">
                  <Sparkles className="w-3.5 h-3.5" />
                  Convite Exclusivo • Uso Único
                </span>
                <h1 className="text-2xl font-extrabold tracking-tight text-white">
                  Acesso Elite Vitalício
                </h1>
                {inviteMeta.partnerName && (
                  <p className="text-xs text-zinc-400 mt-1.5">
                    Concedido para <strong className="text-zinc-200">{inviteMeta.partnerName}</strong>
                  </p>
                )}
              </div>

              {/* Resumo do benefício */}
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 space-y-2.5 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Plano</span>
                  <strong className="text-white uppercase">{inviteMeta.plan}</strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Duração</span>
                  <strong className="text-emerald-400">
                    {inviteMeta.duration === 'lifetime' ? 'Vitalício (Sem mensalidades)' : inviteMeta.duration}
                  </strong>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Código</span>
                  <code className="text-xs font-mono text-zinc-300 bg-black/40 px-2 py-0.5 rounded">
                    {normalizedCode}
                  </code>
                </div>
              </div>

              {actionError && (
                <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{actionError}</span>
                </div>
              )}

              {currentUser ? (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-zinc-900/90 border border-white/10 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] text-zinc-400">Vincular benefício à conta:</p>
                      <p className="text-xs font-semibold text-white truncate">
                        {currentUser.email || currentUser.displayName || currentUser.uid}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleSwitchAccount}
                      disabled={isRedeeming}
                      className="text-xs text-blue-400 hover:text-blue-300 font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Trocar</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleRedeem}
                    disabled={isRedeeming}
                    className="w-full py-3.5 px-5 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-[0_8px_28px_rgba(37,99,235,0.35)] transition-all cursor-pointer disabled:opacity-60"
                  >
                    {isRedeeming ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Ativando acesso vitalício...</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        <span>Resgatar Acesso Elite Vitalício</span>
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-zinc-400 text-center leading-relaxed">
                    Para ativar seu convite com segurança, entre na sua conta ou crie um cadastro gratuito.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleGoToAuth('login')}
                    className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <span>Entrar para Resgatar</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGoToAuth('signup')}
                    className="w-full py-3 px-5 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <span>Criar conta nova com E-mail ou Google</span>
                  </button>
                </div>
              )}

              <div className="pt-1 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
                <Lock className="w-3.5 h-3.5" />
                <span>Ativação atômica vinculada permanentemente ao seu perfil</span>
              </div>
            </div>
          ) : viewStatus === 'redeemed' ? (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">
                  Acesso Elite Vitalício Ativado!
                </h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Seu perfil já foi atualizado com acesso completo e vitalício ao Nexus Focus. Redirecionando para o painel...
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/dashboard', { replace: true })}
                className="w-full py-3.5 px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Ir para o Dashboard agora</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : viewStatus === 'already_lifetime' ? (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
                <ShieldCheck className="w-8 h-8" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">
                  Você já possui Acesso Vitalício
                </h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Esta conta já tem o plano Vitalício ativo. O link de convite permaneceu intacto e não foi consumido.
                </p>
              </div>
              <div className="w-full space-y-2.5">
                <button
                  type="button"
                  onClick={() => navigate('/dashboard', { replace: true })}
                  className="w-full py-3.5 px-5 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-sm cursor-pointer"
                >
                  Acessar meu Dashboard
                </button>
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="w-full py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 text-xs font-medium cursor-pointer"
                >
                  Trocar de conta para usar este convite
                </button>
              </div>
            </div>
          ) : viewStatus === 'used' ? (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <AlertTriangle className="w-7 h-7" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">Convite já utilizado</h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Este link de convite era de uso único e já foi resgatado anteriormente.
                </p>
              </div>
              <Link
                to={currentUser ? '/dashboard' : '/login'}
                className="w-full py-3 px-5 rounded-2xl bg-white/10 hover:bg-white/15 text-white font-semibold text-sm text-center"
              >
                {currentUser ? 'Ir para minha conta' : 'Ir para a tela de login'}
              </Link>
            </div>
          ) : viewStatus === 'revoked' ? (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                <XCircle className="w-7 h-7" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">Convite revogado</h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Este link de convite foi desativado pelo administrador e não pode mais ser utilizado.
                </p>
              </div>
              <Link
                to="/homepage"
                className="w-full py-3 px-5 rounded-2xl bg-white/10 hover:bg-white/15 text-white font-semibold text-sm text-center"
              >
                Conhecer o Nexus Focus
              </Link>
            </div>
          ) : viewStatus === 'error' ? (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <AlertTriangle className="w-7 h-7" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">Oscilação ao validar convite</h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Não conseguimos verificar este código agora. Tente novamente em alguns segundos.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void fetchInviteStatus()}
                className="w-full py-3 px-5 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : (
            <div className="py-6 flex flex-col items-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-zinc-800 border border-white/10 flex items-center justify-center text-zinc-400">
                <XCircle className="w-7 h-7" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white">Convite inválido</h1>
                <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                  Verifique se o link foi copiado por completo ou solicite um novo convite ao administrador.
                </p>
              </div>
              <Link
                to="/homepage"
                className="w-full py-3 px-5 rounded-2xl bg-white/10 hover:bg-white/15 text-white font-semibold text-sm text-center"
              >
                Voltar à página inicial
              </Link>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
