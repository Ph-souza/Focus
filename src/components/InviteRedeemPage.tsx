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
  LogOut,
  Lock,
  CalendarClock,
  Wallet,
  FolderKanban,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { signOutUser } from '../lib/firebase';
import { getApiUrl } from '../lib/api';
import { ENABLE_MENTOR_FOCUS } from '../config/features';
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

const ELITE_PILLARS = [
  {
    icon: CalendarClock,
    title: 'Agenda & Foco Zen',
    subtitle: 'Rotinas diárias e sessões profundas sem distrações',
  },
  {
    icon: FolderKanban,
    title: 'Projetos & Metas',
    subtitle: 'Organize entregas, metas pessoais e prioridades com clareza',
  },
  {
    icon: Wallet,
    title: 'Gestão Financeira Completa',
    subtitle: 'Fluxo de caixa, cartões, metas e cofres em um só lugar',
  },
  ...(ENABLE_MENTOR_FOCUS
    ? [
        {
          icon: Sparkles,
          title: 'Mentor Focus IA',
          subtitle: 'Assistente inteligente integrado à sua rotina diária',
        },
      ]
    : []),
] as const;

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

  useEffect(() => {
    const previousTitle = document.title;
    document.title = inviteMeta.partnerName
      ? `Convite Elite para ${inviteMeta.partnerName} • Nexus Focus`
      : 'Convite Exclusivo • Nexus Focus Elite Vitalício';
    return () => {
      document.title = previousTitle;
    };
  }, [inviteMeta.partnerName]);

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
        const resolvedPartner = (data.partner_name || inviteMeta.partnerName || '').trim();
        setTimeout(() => {
          navigate('/boas-vindas', {
            replace: true,
            state: {
              fromInvite: true,
              partnerName: resolvedPartner || undefined,
            },
          });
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

  const userInitial = (
    currentUser?.displayName?.[0] ||
    currentUser?.email?.[0] ||
    'N'
  ).toUpperCase();

  const isLoadingView = viewStatus === 'loading' || authLoading;

  return (
    <div className="min-h-[100dvh] w-full bg-[#09090B] text-white flex flex-col items-center justify-center px-4 py-5 sm:py-8 relative overflow-hidden selection:bg-[#2879FF]/30 selection:text-white">
      {/* Iluminação arquitetônica sutil (Dark Zen + Aura Nexus Cobalt) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_78%_48%_at_50%_-8%,rgba(40,121,255,0.16),rgba(175,175,175,0.04)_46%,transparent_74%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-[0.035]"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.5) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.5) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
          maskImage: 'radial-gradient(ellipse 70% 55% at 50% 18%, black, transparent 80%)',
          WebkitMaskImage: 'radial-gradient(ellipse 70% 55% at 50% 18%, black, transparent 80%)',
        }}
      />

      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-[440px] relative z-10 flex flex-col items-center"
      >
        {/* Header oficial Nexus Focus (usa div role="banner" para isolar de regras globais legadas de header) */}
        <div role="banner" className="w-full flex flex-col items-center text-center mb-4 sm:mb-5">
          <Link
            to="/homepage"
            aria-label="Nexus Focus — Página inicial"
            className="group inline-flex items-center gap-3 mb-3 !no-underline focus:outline-none"
          >
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-b from-white/[0.11] to-white/[0.02] border border-white/[0.15] shadow-[0_10px_28px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.2)] flex items-center justify-center transition-transform duration-300 group-hover:scale-[1.04]">
              <NexusFocusLogo className="w-7 h-7" variant="default" />
            </div>
            <div className="text-left leading-none">
              <div className="text-[15px] tracking-[0.22em] uppercase">
                <span className="font-extrabold !text-white">NEXUS</span>{' '}
                <span className="font-normal !text-[#AFAFAF]">FOCUS</span>
              </div>
              <p className="text-[10px] tracking-[0.16em] uppercase !text-[#7A8494] mt-1 font-medium">
                {ENABLE_MENTOR_FOCUS
                  ? 'Produtividade · Finanças · IA'
                  : 'Produtividade · Projetos · Finanças'}
              </p>
            </div>
          </Link>

          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-[#AFAFAF]/20 backdrop-blur-md">
            <span className="w-1.5 h-1.5 rounded-full bg-[#2879FF] shadow-[0_0_8px_rgba(40,121,255,0.9)]" />
            <span className="text-[10px] font-semibold tracking-[0.18em] uppercase text-[#D4D8E1]">
              CONVITE EXCLUSIVO · ELITE VITALÍCIO
            </span>
          </div>
        </div>

        {/* Passe VIP em Glassmorphism com borda metálica translúcida */}
        <div className="w-full p-[1px] rounded-[26px] bg-gradient-to-b from-white/[0.22] via-[#AFAFAF]/[0.11] to-white/[0.04] shadow-[0_28px_80px_rgba(0,0,0,0.78),0_0_52px_rgba(40,121,255,0.07)]">
          <div className="relative rounded-[25px] bg-gradient-to-b from-[#14161C]/95 via-[#0F1116]/96 to-[#0B0C10]/98 backdrop-blur-2xl overflow-hidden">
            {/* Reflexo platina sutil no topo do passe */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-[radial-gradient(ellipse_85%_100%_at_50%_0%,rgba(255,255,255,0.065),transparent_72%)]"
            />

            {isLoadingView ? (
              /* ================= SKELETON DARK REFINADO ================= */
              <div
                className="p-5 sm:p-6 space-y-4 animate-pulse"
                aria-busy="true"
                aria-label="Verificando credencial do convite"
              >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
                  <div className="h-3 w-28 rounded-full bg-white/[0.08]" />
                  <div className="h-6 w-28 rounded-lg bg-white/[0.07]" />
                </div>

                <div className="space-y-2.5 pt-1">
                  <div className="h-3.5 w-44 rounded-full bg-[#2879FF]/20" />
                  <div className="h-7 w-64 rounded-lg bg-white/[0.10]" />
                  <div className="h-7 w-52 rounded-full bg-emerald-500/10" />
                </div>

                <div className="rounded-2xl bg-white/[0.025] border border-white/[0.07] p-3.5 space-y-3">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-xl bg-white/[0.07] shrink-0" />
                      <div className="flex-1 space-y-1.5">
                        <div className="h-3 w-36 rounded bg-white/[0.09]" />
                        <div className="h-2.5 w-52 rounded bg-white/[0.05]" />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="pt-2 space-y-2.5">
                  <div className="h-12 w-full rounded-2xl bg-white/[0.10]" />
                  <div className="h-11 w-full rounded-2xl bg-white/[0.04]" />
                </div>
              </div>
            ) : viewStatus === 'active' ? (
              /* ================= PASSE VÁLIDO (ATIVO) ================= */
              <div className="relative">
                {/* Parte superior do Passe */}
                <div className="px-5 pt-4 pb-4 sm:px-6 sm:pt-5 sm:pb-5 space-y-4">
                  {/* Faixa de credencial + código monoespaçado */}
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
                    <span className="text-[10px] font-mono uppercase tracking-[0.16em] text-[#8E98A8]">
                      PASSE VIP · USO ÚNICO
                    </span>
                    <span
                      title="Código do convite"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/[0.10] font-mono text-[11px] tracking-[0.1em] text-zinc-200"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {normalizedCode}
                    </span>
                  </div>

                  {/* Saudação personalizada + título + selo vitalício */}
                  <div className="space-y-2">
                    {inviteMeta.partnerName ? (
                      <p className="text-[13px] text-[#AFAFAF] leading-snug">
                        Convite reservado para{' '}
                        <strong className="text-white font-semibold">
                          {inviteMeta.partnerName}
                        </strong>
                      </p>
                    ) : (
                      <p className="text-[12px] uppercase tracking-[0.14em] text-[#8FA8D6] font-medium">
                        Passe de Parceiro Estratégico
                      </p>
                    )}

                    <h1 className="!m-0 !text-[23px] sm:!text-[26px] !font-bold !tracking-[-0.03em] !text-white !leading-tight">
                      Acesso Elite Vitalício
                    </h1>

                    <div className="pt-0.5 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/[0.11] border border-emerald-400/25 text-emerald-300 text-[11px] font-semibold tracking-tight">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                        <span>Acesso Vitalício · R$ 0,00 / para sempre</span>
                      </span>
                    </div>
                  </div>

                  {/* Mini-bloco elegante do que está incluso */}
                  <div className="rounded-2xl bg-white/[0.028] border border-white/[0.08] divide-y divide-white/[0.06]">
                    {ELITE_PILLARS.map(({ icon: Icon, title, subtitle }) => (
                      <div key={title} className="flex items-center gap-3 px-3.5 py-2.5">
                        <div className="w-8 h-8 rounded-xl bg-gradient-to-b from-white/[0.08] to-white/[0.02] border border-white/[0.10] flex items-center justify-center text-[#8AB7FF] shrink-0">
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold text-zinc-100 leading-tight">
                            {title}
                          </p>
                          <p className="text-[11px] text-[#98A2B3] leading-snug mt-0.5">
                            {subtitle}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Divisória sutil estilo passe/credencial */}
                <div className="relative flex items-center" aria-hidden="true">
                  <div className="w-3 h-6 -ml-1.5 rounded-r-full bg-[#09090B] border-y border-r border-white/[0.12]" />
                  <div className="flex-1 border-t border-dashed border-white/[0.12]" />
                  <div className="w-3 h-6 -mr-1.5 rounded-l-full bg-[#09090B] border-y border-l border-white/[0.12]" />
                </div>

                {/* Zona de ação */}
                <div className="px-5 pt-4 pb-5 sm:px-6 sm:pb-6 space-y-3">
                  {actionError && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5"
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                      <span>{actionError}</span>
                    </div>
                  )}

                  {currentUser ? (
                    <div className="space-y-3">
                      <div className="px-3.5 py-2.5 rounded-2xl bg-white/[0.03] border border-white/[0.09] flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-full bg-gradient-to-b from-[#2879FF]/30 to-[#2879FF]/10 border border-[#2879FF]/35 flex items-center justify-center text-xs font-bold text-[#B8D4FF] shrink-0">
                            {userInitial}
                          </div>
                          <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-[0.12em] text-[#8E98A8]">
                              Ativar nesta conta
                            </p>
                            <p className="text-xs font-semibold text-white truncate">
                              {currentUser.email || currentUser.displayName || currentUser.uid}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleSwitchAccount}
                          disabled={isRedeeming}
                          className="text-[11px] text-[#94A3B8] hover:text-white font-medium inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>Trocar</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleRedeem}
                        disabled={isRedeeming}
                        className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-b from-[#3382FF] to-[#2366E5] hover:from-[#408BFF] hover:to-[#2970F5] text-white font-semibold text-[14px] flex items-center justify-center gap-2 shadow-[0_12px_32px_rgba(40,121,255,0.34),inset_0_1px_0_rgba(255,255,255,0.24)] transition-all duration-200 active:scale-[0.99] cursor-pointer disabled:opacity-60"
                      >
                        {isRedeeming ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Ativando seu acesso vitalício...</span>
                          </>
                        ) : (
                          <>
                            <span>Ativar meu Acesso Elite Vitalício</span>
                            <ArrowRight className="w-4 h-4" />
                          </>
                        )}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => handleGoToAuth('signup')}
                        className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 shadow-[0_10px_28px_rgba(255,255,255,0.12)] transition-all duration-200 active:scale-[0.99] cursor-pointer"
                      >
                        <span>Criar conta e ativar acesso</span>
                        <ArrowRight className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleGoToAuth('login')}
                        className="w-full py-3 px-5 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.12] text-zinc-100 font-semibold text-[13px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                      >
                        <span>Já tenho conta · Entrar</span>
                      </button>
                    </div>
                  )}

                  <div className="pt-1 flex items-center justify-center gap-1.5 text-[11px] text-[#7A8494]">
                    <Lock className="w-3 h-3 shrink-0" />
                    <span>Ativação atômica e permanente na sua conta</span>
                  </div>
                </div>
              </div>
            ) : viewStatus === 'redeemed' ? (
              /* ================= SUCESSO NO RESGATE ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="relative">
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full bg-emerald-400/20 blur-xl"
                  />
                  <div className="relative w-14 h-14 rounded-2xl bg-emerald-500/12 border border-emerald-400/30 flex items-center justify-center text-emerald-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.2em] uppercase text-emerald-300/90">
                    PASSE ATIVADO · ELITE VITALÍCIO
                  </span>
                  <h1 className="!m-0 !text-[22px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Bem-vindo ao Nexus Focus
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed max-w-xs mx-auto">
                    {inviteMeta.partnerName ? (
                      <>
                        Acesso vitalício liberado para{' '}
                        <strong className="text-zinc-100">{inviteMeta.partnerName}</strong>.
                        Redirecionando você para o aplicativo...
                      </>
                    ) : (
                      'Seu acesso completo e vitalício já está ativo sem mensalidades. Redirecionando para o aplicativo...'
                    )}
                  </p>
                </div>

                <div className="w-full h-1 rounded-full bg-white/[0.06] overflow-hidden">
                  <motion.div
                    initial={{ width: '0%' }}
                    animate={{ width: '100%' }}
                    transition={{ duration: 2.1, ease: 'easeInOut' }}
                    className="h-full bg-gradient-to-r from-emerald-400 to-[#2879FF]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() =>
                    navigate('/boas-vindas', {
                      replace: true,
                      state: {
                        fromInvite: true,
                        partnerName: inviteMeta.partnerName || undefined,
                      },
                    })
                  }
                  className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>Continuar para as boas-vindas</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            ) : viewStatus === 'already_lifetime' ? (
              /* ================= USUÁRIO JÁ VITALÍCIO (409) ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="w-14 h-14 rounded-2xl bg-[#2879FF]/12 border border-[#2879FF]/30 flex items-center justify-center text-[#7FB0FF] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]">
                  <ShieldCheck className="w-7 h-7" />
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.18em] uppercase text-[#8AB7FF]">
                    CONVITE PRESERVADO INTACTO
                  </span>
                  <h1 className="!m-0 !text-[21px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Sua conta já é Elite Vitalício
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed">
                    Esta conta já tem acesso vitalício ativo. Nenhum uso foi consumido — o código{' '}
                    <code className="font-mono text-[11px] text-zinc-200 bg-white/[0.06] px-1.5 py-0.5 rounded">
                      {normalizedCode}
                    </code>{' '}
                    continua intacto.
                  </p>
                </div>

                <div className="w-full space-y-2.5">
                  <button
                    type="button"
                    onClick={() => navigate('/dashboard', { replace: true })}
                    className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>Ir direto para o app</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleSwitchAccount}
                    className="w-full py-2.5 px-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.10] text-[#D4D8E1] text-xs font-medium transition-colors cursor-pointer"
                  >
                    Trocar de conta para usar este convite
                  </button>
                </div>
              </div>
            ) : viewStatus === 'used' ? (
              /* ================= CONVITE JÁ UTILIZADO ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-400/25 flex items-center justify-center text-amber-300">
                  <AlertTriangle className="w-7 h-7" />
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.18em] uppercase text-amber-300/85">
                    {normalizedCode} · UTILIZADO
                  </span>
                  <h1 className="!m-0 !text-[21px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Este convite já foi resgatado
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed">
                    Este passe exclusivo era de uso único e já está vinculado a uma conta do Nexus
                    Focus.
                  </p>
                </div>

                <div className="w-full space-y-2.5">
                  <Link
                    to={currentUser ? '/dashboard' : '/login'}
                    className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 !text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 transition-colors !no-underline"
                  >
                    <span>{currentUser ? 'Abrir meu Nexus Focus' : 'Fazer login na minha conta'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                  <Link
                    to="/homepage"
                    className="w-full py-2.5 px-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.10] !text-[#D4D8E1] text-xs font-medium block transition-colors !no-underline"
                  >
                    Conhecer o Nexus Focus
                  </Link>
                </div>
              </div>
            ) : viewStatus === 'revoked' ? (
              /* ================= CONVITE REVOGADO ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="w-14 h-14 rounded-2xl bg-rose-500/10 border border-rose-400/25 flex items-center justify-center text-rose-300">
                  <XCircle className="w-7 h-7" />
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.18em] uppercase text-rose-300/85">
                    {normalizedCode} · REVOGADO
                  </span>
                  <h1 className="!m-0 !text-[21px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Convite desativado
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed">
                    Este link de convite foi revogado pelo administrador e não está mais disponível
                    para ativação.
                  </p>
                </div>

                <div className="w-full space-y-2.5">
                  <Link
                    to="/homepage"
                    className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 !text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 transition-colors !no-underline"
                  >
                    <span>Conhecer o Nexus Focus</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                  <Link
                    to="/login"
                    className="w-full py-2.5 px-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.10] !text-[#D4D8E1] text-xs font-medium block transition-colors !no-underline"
                  >
                    Já tenho conta · Fazer login
                  </Link>
                </div>
              </div>
            ) : viewStatus === 'error' ? (
              /* ================= ERRO TEMPORÁRIO ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-400/25 flex items-center justify-center text-amber-300">
                  <AlertTriangle className="w-7 h-7" />
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.18em] uppercase text-[#98A2B3]">
                    CONEXÃO INSTÁVEL
                  </span>
                  <h1 className="!m-0 !text-[21px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Não foi possível validar agora
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed">
                    Ocorreu uma oscilação ao verificar sua credencial. Seu convite permanece
                    preservado — tente novamente.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void fetchInviteStatus()}
                  className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-b from-[#3382FF] to-[#2366E5] hover:from-[#408BFF] hover:to-[#2970F5] text-white font-semibold text-[14px] flex items-center justify-center gap-2 cursor-pointer transition-all"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Tentar novamente</span>
                </button>
              </div>
            ) : (
              /* ================= CONVITE INVÁLIDO ================= */
              <div className="px-6 py-7 flex flex-col items-center text-center space-y-5">
                <div className="w-14 h-14 rounded-2xl bg-white/[0.05] border border-white/[0.12] flex items-center justify-center text-[#AFAFAF]">
                  <XCircle className="w-7 h-7" />
                </div>

                <div className="space-y-2">
                  <span className="inline-block font-mono text-[10px] tracking-[0.18em] uppercase text-[#8E98A8]">
                    CREDENCIAL NÃO LOCALIZADA
                  </span>
                  <h1 className="!m-0 !text-[21px] !font-bold !tracking-[-0.025em] !text-white !leading-tight">
                    Convite inválido
                  </h1>
                  <p className="text-[13px] text-[#AFAFAF] leading-relaxed">
                    Verifique se o link foi copiado por completo ou solicite um novo convite
                    exclusivo ao administrador.
                  </p>
                </div>

                <div className="w-full space-y-2.5">
                  <Link
                    to="/homepage"
                    className="w-full py-3.5 px-5 rounded-2xl bg-white hover:bg-zinc-100 !text-[#09090B] font-bold text-[14px] flex items-center justify-center gap-2 transition-colors !no-underline"
                  >
                    <span>Conhecer o Nexus Focus</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                  <Link
                    to="/login"
                    className="w-full py-2.5 px-4 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.10] !text-[#D4D8E1] text-xs font-medium block transition-colors !no-underline"
                  >
                    Fazer login
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
