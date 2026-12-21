import React, { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  AlertCircle,
  Loader2,
  ArrowUpRight,
  ArrowRight,
  Shield,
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

const EDITORIAL_VALUE_LINES = [
  {
    index: '01',
    title: 'Agenda & Foco Zen',
    description: 'Rotinas diárias e sessões profundas sem distrações.',
  },
  {
    index: '02',
    title: 'Projetos & Metas',
    description: 'Organize entregas, metas pessoais e prioridades com clareza.',
  },
  {
    index: '03',
    title: 'Gestão Financeira Completa',
    description: 'Fluxo de caixa, cartões, metas e cofres em um só lugar.',
  },
  ...(ENABLE_MENTOR_FOCUS
    ? [
        {
          index: '04',
          title: 'Mentor Focus IA',
          description: 'Assistente inteligente integrado à sua rotina diária.',
        },
      ]
    : []),
] as const;

const MONO_STYLE: React.CSSProperties = {
  fontFamily: '"DM Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
};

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
      ? `Convite para ${inviteMeta.partnerName} • Nexus Focus`
      : 'Convite Exclusivo • Nexus Focus';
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

  const isLoadingView = viewStatus === 'loading' || authLoading;

  return (
    <div className="min-h-[100dvh] w-full bg-[#f6f8fb] text-[#0c111b] flex flex-col justify-between relative overflow-x-hidden selection:bg-[#0c111b] selection:text-white">
      {/* Background real da marca Nexus Focus (/assets/fundo-nexus-focus.png) + atmosfera platina da Landing */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-cover bg-center bg-no-repeat"
        style={{ backgroundImage: "url('/assets/fundo-nexus-focus.png')" }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            'radial-gradient(circle at 86% 14%, rgba(40, 121, 255, 0.10), transparent 32%), radial-gradient(ellipse 75% 70% at 24% 46%, rgba(246, 248, 251, 0.86), rgba(246, 248, 251, 0.56) 58%, rgba(238, 243, 249, 0.42) 100%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage: 'radial-gradient(rgba(16, 24, 40, 0.085) 0.8px, transparent 0.8px)',
          backgroundSize: '18px 18px',
          maskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.28), transparent 72%)',
          WebkitMaskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.28), transparent 72%)',
        }}
      />

      {/* Barra superior editorial da marca (div role="banner" isolado de CSS global legado) */}
      <div role="banner" className="w-full relative z-10 pt-5 sm:pt-7 px-5 sm:px-8">
        <div className="w-full max-w-[1098px] mx-auto flex items-center justify-between gap-4">
          <Link
            to="/homepage"
            aria-label="Nexus Focus — Página inicial"
            className="inline-flex items-center gap-3.5 group !no-underline focus:outline-none"
          >
            <div className="w-11 h-11 sm:w-12 sm:h-12 bg-white/95 rounded-2xl border border-white shadow-[0_12px_32px_rgba(0,0,0,0.07),0_2px_8px_rgba(0,0,0,0.04)] flex items-center justify-center transition-transform duration-300 group-hover:scale-[1.03]">
              <NexusFocusLogo className="w-7 h-7 sm:w-8 sm:h-8" variant="dark" />
            </div>
            <div className="text-left">
              <span className="block text-sm sm:text-[15px] font-extrabold tracking-[0.25em] !text-[#0c111b] uppercase leading-none">
                NEXUS FOCUS
              </span>
              <span
                style={MONO_STYLE}
                className="hidden sm:block text-[10px] tracking-[0.12em] uppercase !text-[#667085] mt-1"
              >
                {ENABLE_MENTOR_FOCUS
                  ? 'PRODUTIVIDADE · FINANÇAS · IA'
                  : 'PRODUTIVIDADE · PROJETOS · FINANÇAS'}
              </span>
            </div>
          </Link>

          <div className="inline-flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-[#2879ff] shadow-[0_0_0_6px_rgba(40,121,255,0.12)]" />
            <span
              style={MONO_STYLE}
              className="text-[10.5px] sm:text-[11px] tracking-[0.1em] uppercase text-[#344054]"
            >
              CONVITE EXCLUSIVO
            </span>
          </div>
        </div>
      </div>

      {/* Palco Editorial Principal: 2 colunas no Desktop / 1 coluna limpa no Mobile */}
      <main className="w-full relative z-10 px-5 sm:px-8 py-7 sm:py-12 my-auto">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          className="w-full max-w-[1098px] mx-auto grid grid-cols-1 lg:grid-cols-[1.12fr_0.88fr] gap-8 lg:gap-14 xl:gap-20 items-center"
        >
          {/* ================= COLUNA ESQUERDA: PRESENÇA EDITORIAL ================= */}
          <div className="text-left">
            <div className="flex items-center gap-3 mb-4 sm:mb-5">
              <span className="w-[30px] h-px bg-[#98a2b3] shrink-0" aria-hidden="true" />
              <span
                style={MONO_STYLE}
                className="text-[11px] sm:text-[12px] tracking-[0.08em] uppercase text-[#667085]"
              >
                {inviteMeta.partnerName
                  ? 'Acesso reservado a convidado'
                  : 'Passe de parceiro estratégico'}
              </span>
            </div>

            <h1 className="!m-0 !text-[40px] sm:!text-[56px] lg:!text-[66px] !font-bold !leading-[0.95] !tracking-[-0.06em] !text-[#0c111b]">
              Acesso Elite
              <br />
              <span className="text-[#2879ff]">Vitalício.</span>
            </h1>

            <p className="mt-5 sm:mt-6 text-[15.5px] sm:text-[17px] leading-[1.68] text-[#475467] max-w-[530px]">
              {inviteMeta.partnerName ? (
                <>
                  Convite reservado para{' '}
                  <strong className="font-semibold text-[#0c111b]">
                    {inviteMeta.partnerName}
                  </strong>
                  . Acesso completo e permanente ao ecossistema Nexus Focus — sem mensalidades,
                  cobranças futuras ou renovações.
                </>
              ) : (
                <>
                  Um convite único com acesso completo e permanente ao ecossistema{' '}
                  <strong className="font-semibold text-[#0c111b]">Nexus Focus</strong> — sem
                  mensalidades, cobranças futuras ou renovações.
                </>
              )}
            </p>

            {/* Lista editorial limpa com linhas divisórias finas (padrão .problem-lines / .feature-stack da Landing) */}
            <div className="mt-7 sm:mt-8 border-t border-[#dfe6ee] divide-y divide-[#dfe6ee] max-w-[540px]">
              {EDITORIAL_VALUE_LINES.map((item) => (
                <div
                  key={item.index}
                  className="py-3.5 sm:py-4 flex items-baseline gap-4"
                >
                  <span
                    style={MONO_STYLE}
                    className="text-[11px] tracking-[0.08em] text-[#98a2b3] w-6 shrink-0"
                  >
                    {item.index}
                  </span>
                  <div className="min-w-0">
                    <strong className="text-[14.5px] sm:text-[15px] font-semibold text-[#0c111b] tracking-[-0.015em]">
                      {item.title}
                    </strong>
                    <span className="text-[#98a2b3] mx-2" aria-hidden="true">
                      —
                    </span>
                    <span className="text-[13.5px] sm:text-[14px] text-[#475467] leading-relaxed">
                      {item.description}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* ================= COLUNA DIREITA: BLOCO MINIMALISTA DE ATIVAÇÃO ================= */}
          <div className="w-full max-w-[440px] lg:max-w-none lg:ml-auto">
            <div className="w-full bg-white/82 backdrop-blur-xl border border-white/95 rounded-[28px] p-6 sm:p-8 shadow-[0_22px_63px_rgba(16,24,40,0.09),0_1px_3px_rgba(16,24,40,0.04)]">
              {isLoadingView ? (
                /* Skeleton claro no padrão da superfície Login/Landing */
                <div
                  className="space-y-5 animate-pulse"
                  aria-busy="true"
                  aria-label="Verificando credencial do convite"
                >
                  <div className="flex items-center justify-between pb-4 border-b border-[#dfe6ee]">
                    <div className="space-y-2">
                      <div className="h-2.5 w-20 rounded bg-slate-200/90" />
                      <div className="h-4 w-32 rounded bg-slate-200" />
                    </div>
                    <div className="h-3 w-24 rounded bg-slate-200/80" />
                  </div>
                  <div className="space-y-2.5">
                    <div className="h-5 w-48 rounded bg-slate-200" />
                    <div className="h-3.5 w-full rounded bg-slate-200/80" />
                    <div className="h-3.5 w-4/5 rounded bg-slate-200/80" />
                  </div>
                  <div className="pt-2 space-y-3">
                    <div className="h-[54px] w-full rounded-full bg-slate-200" />
                    <div className="h-[48px] w-full rounded-full bg-slate-100" />
                  </div>
                </div>
              ) : viewStatus === 'active' ? (
                /* ================= ESTADO VÁLIDO (ATIVO) ================= */
                <div>
                  <div className="flex items-end justify-between gap-3 pb-4 mb-5 border-b border-[#dfe6ee]">
                    <div>
                      <span
                        style={MONO_STYLE}
                        className="block text-[10px] tracking-[0.1em] uppercase text-[#667085]"
                      >
                        Credencial de convite
                      </span>
                      <code
                        style={MONO_STYLE}
                        className="block text-[13px] font-medium text-[#0c111b] tracking-[0.08em] mt-1"
                      >
                        {normalizedCode}
                      </code>
                    </div>
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.08em] uppercase text-[#344054]"
                    >
                      Vitalício · R$ 0
                    </span>
                  </div>

                  {actionError && (
                    <div
                      role="alert"
                      className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200/80 text-red-600 text-xs flex items-start gap-2.5 text-left"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
                      <span>{actionError}</span>
                    </div>
                  )}

                  {currentUser ? (
                    <div className="space-y-4">
                      <div>
                        <h2 className="text-[19px] sm:text-[21px] font-bold tracking-[-0.03em] text-[#0c111b] leading-snug">
                          Confirmar ativação vitalícia
                        </h2>
                        <p className="text-[13.5px] text-[#475467] mt-1 leading-relaxed">
                          O benefício será vinculado permanentemente à conta abaixo.
                        </p>
                      </div>

                      <div className="px-4 py-3 rounded-2xl bg-[#f6f8fb] border border-[#dfe6ee] flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span
                            style={MONO_STYLE}
                            className="block text-[10px] tracking-[0.08em] uppercase text-[#667085]"
                          >
                            Conta conectada
                          </span>
                          <p className="text-[13px] font-semibold text-[#0c111b] truncate mt-0.5">
                            {currentUser.email || currentUser.displayName || currentUser.uid}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleSwitchAccount}
                          disabled={isRedeeming}
                          className="text-xs font-semibold text-[#2879ff] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          Trocar
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleRedeem}
                        disabled={isRedeeming}
                        className="w-full min-h-[56px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14.5px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] hover:-translate-y-0.5 transition-all duration-200 active:translate-y-0 flex items-center justify-center gap-3 cursor-pointer disabled:opacity-60 disabled:hover:translate-y-0"
                      >
                        {isRedeeming ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Ativando acesso vitalício...</span>
                          </>
                        ) : (
                          <>
                            <span>Ativar meu Acesso Elite Vitalício</span>
                            <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center shrink-0">
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div>
                        <h2 className="text-[19px] sm:text-[21px] font-bold tracking-[-0.03em] text-[#0c111b] leading-snug">
                          Ative seu passe em segundos
                        </h2>
                        <p className="text-[13.5px] text-[#475467] mt-1 leading-relaxed">
                          Crie sua conta gratuita ou entre com uma conta existente para resgatar seu
                          acesso.
                        </p>
                      </div>

                      <div className="space-y-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => handleGoToAuth('signup')}
                          className="w-full min-h-[56px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14.5px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] hover:-translate-y-0.5 transition-all duration-200 active:translate-y-0 flex items-center justify-center gap-3 cursor-pointer"
                        >
                          <span>Criar conta e ativar acesso</span>
                          <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center shrink-0">
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleGoToAuth('login')}
                          className="w-full min-h-[50px] px-6 rounded-full bg-white hover:bg-[#f6f8fb] text-[#0c111b] border border-[#dfe6ee] font-semibold text-[13.5px] transition-colors flex items-center justify-center gap-2 cursor-pointer"
                        >
                          <span>Já tenho conta · Entrar</span>
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-3 mt-6 w-full">
                    <div className="h-px flex-1 bg-[#dfe6ee]" />
                    <div className="flex items-center gap-1.5 text-[#667085] text-[11px] shrink-0">
                      <Shield className="w-3.5 h-3.5 text-[#667085] stroke-[1.75]" />
                      <span>Uso único · Ativação atômica permanente</span>
                    </div>
                    <div className="h-px flex-1 bg-[#dfe6ee]" />
                  </div>
                </div>
              ) : viewStatus === 'redeemed' ? (
                /* ================= SUCESSO NO RESGATE ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee] flex items-center justify-between">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#2879ff]"
                    >
                      Acesso ativado
                    </span>
                    <code
                      style={MONO_STYLE}
                      className="text-[11px] text-[#667085] tracking-[0.08em]"
                    >
                      {normalizedCode}
                    </code>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[22px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Bem-vindo ao Nexus Focus.
                    </h2>
                    <p className="text-[14px] text-[#475467] leading-relaxed">
                      {inviteMeta.partnerName ? (
                        <>
                          Seu Acesso Elite Vitalício foi ativado para{' '}
                          <strong className="font-semibold text-[#0c111b]">
                            {inviteMeta.partnerName}
                          </strong>
                          . Preparando seu ambiente...
                        </>
                      ) : (
                        'Seu Acesso Elite Vitalício já está ativo e vinculado à sua conta. Preparando seu ambiente...'
                      )}
                    </p>
                  </div>

                  <div className="w-full h-1 rounded-full bg-[#eef3f9] overflow-hidden">
                    <motion.div
                      initial={{ width: '0%' }}
                      animate={{ width: '100%' }}
                      transition={{ duration: 2.1, ease: 'easeInOut' }}
                      className="h-full bg-[#0c111b]"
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
                    className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all cursor-pointer"
                  >
                    <span>Continuar agora</span>
                    <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </button>
                </div>
              ) : viewStatus === 'already_lifetime' ? (
                /* ================= USUÁRIO JÁ VITALÍCIO (409) ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee] flex items-center justify-between">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#2879ff]"
                    >
                      Convite preservado
                    </span>
                    <code
                      style={MONO_STYLE}
                      className="text-[11px] text-[#667085] tracking-[0.08em]"
                    >
                      {normalizedCode}
                    </code>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[21px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Sua conta já possui Acesso Vitalício
                    </h2>
                    <p className="text-[13.5px] text-[#475467] leading-relaxed">
                      Esta conta já é Elite Vitalício. Nenhum uso foi descontado — o link continua
                      intacto caso deseje ativar em outra conta.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => navigate('/dashboard', { replace: true })}
                      className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all cursor-pointer"
                    >
                      <span>Ir direto para o app</span>
                      <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSwitchAccount}
                      className="w-full min-h-[48px] px-5 rounded-full bg-white hover:bg-[#f6f8fb] border border-[#dfe6ee] text-[#0c111b] text-[13px] font-semibold transition-colors cursor-pointer"
                    >
                      Trocar de conta para usar este convite
                    </button>
                  </div>
                </div>
              ) : viewStatus === 'used' ? (
                /* ================= CONVITE JÁ UTILIZADO ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee] flex items-center justify-between">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#667085]"
                    >
                      Convite encerrado
                    </span>
                    <code
                      style={MONO_STYLE}
                      className="text-[11px] text-[#667085] tracking-[0.08em]"
                    >
                      {normalizedCode}
                    </code>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[21px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Este convite já foi utilizado
                    </h2>
                    <p className="text-[13.5px] text-[#475467] leading-relaxed">
                      Esta credencial era de uso único e já foi vinculada anteriormente a uma conta
                      do Nexus Focus.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <Link
                      to={currentUser ? '/dashboard' : '/login'}
                      className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black !text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all !no-underline"
                    >
                      <span>
                        {currentUser ? 'Abrir meu Nexus Focus' : 'Entrar na minha conta'}
                      </span>
                      <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                    <Link
                      to="/homepage"
                      className="w-full min-h-[48px] px-5 rounded-full bg-white hover:bg-[#f6f8fb] border border-[#dfe6ee] !text-[#0c111b] text-[13px] font-semibold flex items-center justify-center transition-colors !no-underline"
                    >
                      Conhecer o Nexus Focus
                    </Link>
                  </div>
                </div>
              ) : viewStatus === 'revoked' ? (
                /* ================= CONVITE REVOGADO ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee] flex items-center justify-between">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#667085]"
                    >
                      Credencial revogada
                    </span>
                    <code
                      style={MONO_STYLE}
                      className="text-[11px] text-[#667085] tracking-[0.08em]"
                    >
                      {normalizedCode}
                    </code>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[21px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Convite desativado
                    </h2>
                    <p className="text-[13.5px] text-[#475467] leading-relaxed">
                      Este link de convite foi cancelado pelo administrador e não está mais
                      disponível para resgate.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <Link
                      to="/homepage"
                      className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black !text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all !no-underline"
                    >
                      <span>Conhecer o Nexus Focus</span>
                      <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                    <Link
                      to="/login"
                      className="w-full min-h-[48px] px-5 rounded-full bg-white hover:bg-[#f6f8fb] border border-[#dfe6ee] !text-[#0c111b] text-[13px] font-semibold flex items-center justify-center transition-colors !no-underline"
                    >
                      Já tenho conta · Entrar
                    </Link>
                  </div>
                </div>
              ) : viewStatus === 'error' ? (
                /* ================= ERRO DE CONEXÃO ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee]">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#667085]"
                    >
                      Oscilação temporária
                    </span>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[21px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Não foi possível validar agora
                    </h2>
                    <p className="text-[13.5px] text-[#475467] leading-relaxed">
                      Ocorreu uma instabilidade momentânea ao consultar esta credencial. Seu convite
                      continua preservado.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void fetchInviteStatus()}
                    className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-2.5 cursor-pointer transition-all"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Tentar novamente</span>
                  </button>
                </div>
              ) : (
                /* ================= CONVITE INVÁLIDO ================= */
                <div className="space-y-5">
                  <div className="pb-4 border-b border-[#dfe6ee]">
                    <span
                      style={MONO_STYLE}
                      className="text-[10.5px] tracking-[0.1em] uppercase text-[#667085]"
                    >
                      Credencial não localizada
                    </span>
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-[21px] font-bold tracking-[-0.035em] text-[#0c111b] leading-tight">
                      Convite inválido
                    </h2>
                    <p className="text-[13.5px] text-[#475467] leading-relaxed">
                      Verifique se o endereço foi copiado integralmente ou solicite um novo link
                      exclusivo ao administrador.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <Link
                      to="/homepage"
                      className="w-full min-h-[54px] px-6 rounded-full bg-[#0c111b] hover:bg-black !text-white font-bold text-[14px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all !no-underline"
                    >
                      <span>Conhecer o Nexus Focus</span>
                      <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                    <Link
                      to="/login"
                      className="w-full min-h-[48px] px-5 rounded-full bg-white hover:bg-[#f6f8fb] border border-[#dfe6ee] !text-[#0c111b] text-[13px] font-semibold flex items-center justify-center transition-colors !no-underline"
                    >
                      Entrar na minha conta
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </main>

      {/* Rodapé limpo alinhado à LoginScreen */}
      <footer className="w-full relative z-10 pb-5 px-5 sm:px-8 text-center">
        <p className="text-[#667085] text-xs max-w-md mx-auto leading-relaxed">
          Nexus Focus ·{' '}
          <Link to="/termos" className="font-semibold !text-[#0c111b] hover:underline">
            Termos de Uso
          </Link>{' '}
          e{' '}
          <Link to="/privacidade" className="font-semibold !text-[#0c111b] hover:underline">
            Política de Privacidade
          </Link>
        </p>
      </footer>
    </div>
  );
}
