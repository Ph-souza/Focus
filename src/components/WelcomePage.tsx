import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowUpRight } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { useAccountStorage } from '../hooks/useAccountStorage';
import { db } from '../lib/firebase';
import { NexusFocusLogo } from './AuraLogo';

interface WelcomeLocationState {
  fromInvite?: boolean;
  partnerName?: string;
}

const WELCOME_SEEN_KEY = 'nexus_welcome_seen';

const MONO_STYLE: React.CSSProperties = {
  fontFamily: '"DM Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
};

const PILLARS = [
  {
    index: '01',
    title: 'Agenda & Foco Zen',
    description:
      'Organize sua rotina diária e execute blocos profundos com Pomodoro Zen sem distrações.',
    badge: null as string | null,
  },
  {
    index: '02',
    title: 'Projetos & Metas',
    description:
      'Centralize projetos pessoais e profissionais sem perder prioridades de vista.',
    badge: null as string | null,
  },
  {
    index: '03',
    title: 'Gestão Financeira & Cofres',
    description:
      'Acompanhe receitas, despesas, cartões e cofres compartilhados em um só painel.',
    badge: null as string | null,
  },
  {
    index: '04',
    title: 'Conecte sua própria IA via MCP',
    description:
      'Conecte os chats que você já utiliza diretamente aos seus dados do Focus via protocolo MCP.',
    badge: 'Em breve',
  },
] as const;

function extractFirstName(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = raw.trim();
  if (!cleaned) return '';
  if (cleaned.includes('@')) {
    const prefix = cleaned.split('@')[0].split(/[._-]/)[0] || '';
    return prefix ? prefix.charAt(0).toUpperCase() + prefix.slice(1) : '';
  }
  const first = cleaned.split(/\s+/)[0] || '';
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : '';
}

export function WelcomePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser } = useAuth();
  const accountStorage = useAccountStorage();
  const routeState = (location.state as WelcomeLocationState | null) || null;

  const [profileName, setProfileName] = useState<string>(routeState?.partnerName || '');
  const [isLifetime, setIsLifetime] = useState<boolean>(Boolean(routeState?.fromInvite));

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Boas-vindas • Nexus Focus';
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const uid = currentUser?.uid;
    if (!uid) return;

    void getDoc(doc(db, 'users', uid))
      .then((snap) => {
        if (!active || !snap.exists()) return;
        const data = snap.data() || {};
        if (!routeState?.partnerName) {
          const resolved =
            data.invitePartnerName ||
            data.name ||
            data.displayName ||
            currentUser?.displayName ||
            '';
          if (resolved) setProfileName(String(resolved));
        }
        if (
          data.lifetimeAccess === true ||
          data.billingStatus === 'lifetime' ||
          data.paymentMethod === 'invite_link'
        ) {
          setIsLifetime(true);
        }
      })
      .catch(() => {
        // Mantém fallback silencioso
      });

    return () => {
      active = false;
    };
  }, [currentUser, routeState?.partnerName]);

  const greetingName = useMemo(() => {
    return (
      extractFirstName(routeState?.partnerName) ||
      extractFirstName(profileName) ||
      extractFirstName(currentUser?.displayName) ||
      extractFirstName(currentUser?.email)
    );
  }, [routeState?.partnerName, profileName, currentUser?.displayName, currentUser?.email]);

  const handleEnterDashboard = () => {
    try {
      localStorage.setItem(WELCOME_SEEN_KEY, 'true');
      accountStorage.setItem(WELCOME_SEEN_KEY, 'true');
    } catch {
      // Ignora restrições de storage privado
    }
    navigate('/dashboard', { replace: true });
  };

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
          <div className="inline-flex items-center gap-3.5">
            <div className="w-11 h-11 sm:w-12 sm:h-12 bg-white/95 rounded-2xl border border-white shadow-[0_12px_32px_rgba(0,0,0,0.07),0_2px_8px_rgba(0,0,0,0.04)] flex items-center justify-center">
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
                PRODUTIVIDADE · PROJETOS · FINANÇAS
              </span>
            </div>
          </div>

          <div className="inline-flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full bg-[#2879ff] shadow-[0_0_0_6px_rgba(40,121,255,0.12)]" />
            <span
              style={MONO_STYLE}
              className="text-[10.5px] sm:text-[11px] tracking-[0.1em] uppercase text-[#344054]"
            >
              {isLifetime ? 'ACESSO ELITE VITALÍCIO ATIVADO' : 'BOAS-VINDAS'}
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
          className="w-full max-w-[1098px] mx-auto grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-8 lg:gap-14 xl:gap-20 items-center"
        >
          {/* ================= COLUNA ESQUERDA: SAUDAÇÃO EDITORIAL ================= */}
          <div className="text-left">
            <div className="flex items-center gap-3 mb-4 sm:mb-5">
              <span className="w-[30px] h-px bg-[#98a2b3] shrink-0" aria-hidden="true" />
              <span
                style={MONO_STYLE}
                className="text-[11px] sm:text-[12px] tracking-[0.08em] uppercase text-[#667085]"
              >
                Seu novo centro de comando
              </span>
            </div>

            <h1 className="!m-0 !text-[40px] sm:!text-[54px] lg:!text-[64px] !font-bold !leading-[0.95] !tracking-[-0.06em] !text-[#0c111b]">
              Tudo pronto,
              <br />
              <span className="text-[#2879ff]">
                {greetingName ? `${greetingName}.` : 'vamos começar.'}
              </span>
            </h1>

            <p className="mt-5 sm:mt-6 text-[15.5px] sm:text-[17px] leading-[1.68] text-[#475467] max-w-[490px]">
              Seu acesso completo ao{' '}
              <strong className="font-semibold text-[#0c111b]">Nexus Focus</strong> já está
              liberado. Rotina, projetos e vida financeira reunidos em uma única experiência limpa e
              sem distrações.
            </p>

            {/* Ações no Desktop (ficam abaixo da lista no Mobile para leitura natural) */}
            <div className="hidden lg:flex items-center gap-5 mt-8">
              <button
                type="button"
                onClick={handleEnterDashboard}
                className="min-h-[56px] px-7 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14.5px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] hover:-translate-y-0.5 transition-all duration-200 active:translate-y-0 inline-flex items-center justify-center gap-3 cursor-pointer"
              >
                <span>Começar no Nexus Focus</span>
                <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </span>
              </button>

              <button
                type="button"
                onClick={handleEnterDashboard}
                className="py-2 px-3 text-[13.5px] font-semibold text-[#667085] hover:text-[#0c111b] transition-colors cursor-pointer"
              >
                Pular
              </button>
            </div>
          </div>

          {/* ================= COLUNA DIREITA: PILARES EM SUPERFÍCIE PLATINA ================= */}
          <div className="w-full">
            <div className="w-full bg-white/82 backdrop-blur-xl border border-white/95 rounded-[28px] p-6 sm:p-8 shadow-[0_22px_63px_rgba(16,24,40,0.09),0_1px_3px_rgba(16,24,40,0.04)]">
              <div className="flex items-center justify-between pb-4 border-b border-[#dfe6ee]">
                <span
                  style={MONO_STYLE}
                  className="text-[10.5px] tracking-[0.1em] uppercase text-[#667085]"
                >
                  O que está liberado na sua conta
                </span>
                <span
                  style={MONO_STYLE}
                  className="text-[10.5px] tracking-[0.08em] uppercase text-[#344054]"
                >
                  01 — 04
                </span>
              </div>

              <div className="divide-y divide-[#dfe6ee]">
                {PILLARS.map((item) => (
                  <div key={item.index} className="py-4 first:pt-4 last:pb-1 flex items-start gap-4">
                    <span
                      style={MONO_STYLE}
                      className="text-[11px] tracking-[0.08em] text-[#98a2b3] w-6 shrink-0 pt-0.5"
                    >
                      {item.index}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <strong className="text-[15px] font-semibold text-[#0c111b] tracking-[-0.02em]">
                          {item.title}
                        </strong>
                        {item.badge && (
                          <span
                            style={MONO_STYLE}
                            className="text-[9.5px] tracking-[0.08em] uppercase text-[#2879ff] bg-[#eef5ff] px-2.5 py-0.5 rounded-full"
                          >
                            {item.badge}
                          </span>
                        )}
                      </div>
                      <p className="text-[13.5px] text-[#475467] leading-[1.6] mt-1">
                        {item.description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Ações no Mobile */}
              <div className="lg:hidden mt-6 pt-5 border-t border-[#dfe6ee] space-y-2.5">
                <button
                  type="button"
                  onClick={handleEnterDashboard}
                  className="w-full min-h-[56px] px-6 rounded-full bg-[#0c111b] hover:bg-black text-white font-bold text-[14.5px] shadow-[0_12px_28px_rgba(12,17,27,0.18)] flex items-center justify-center gap-3 transition-all cursor-pointer"
                >
                  <span>Começar no Nexus Focus</span>
                  <span className="w-6 h-6 rounded-full bg-white/14 grid place-items-center">
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleEnterDashboard}
                  className="w-full py-2 text-[13px] font-semibold text-[#667085] hover:text-[#0c111b] transition-colors cursor-pointer"
                >
                  Pular
                </button>
              </div>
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
