import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  ArrowRight,
  CalendarClock,
  FolderKanban,
  Wallet,
  Cpu,
  ShieldCheck,
} from 'lucide-react';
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

const PILLARS = [
  {
    icon: CalendarClock,
    title: 'Agenda & Foco Zen',
    description:
      'Organize sua rotina diária e execute blocos profundos com Pomodoro Zen sem distrações.',
    badge: null as string | null,
  },
  {
    icon: FolderKanban,
    title: 'Projetos & Metas',
    description:
      'Centralize projetos pessoais e profissionais sem perder prioridades de vista.',
    badge: null as string | null,
  },
  {
    icon: Wallet,
    title: 'Gestão Financeira & Cofres',
    description:
      'Acompanhe receitas, despesas, cartões e cofres em um só painel integrado.',
    badge: null as string | null,
  },
  {
    icon: Cpu,
    title: 'Conecte sua própria IA via MCP',
    description:
      'Conecte os chats de IA que você já utiliza diretamente aos seus dados do Focus via protocolo MCP.',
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

  // Busca leve de perfil para exibir nome e selo Elite Vitalício mesmo em revisitas diretas pela URL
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
        // Mantém fallback silencioso caso leitura demore ou falhe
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
    <div className="min-h-[100dvh] w-full bg-[#09090B] text-white flex flex-col items-center justify-center px-4 py-5 sm:py-8 relative overflow-hidden selection:bg-[#2879FF]/30 selection:text-white">
      {/* Iluminação arquitetônica sutil (Dark Zen UI + Aura Nexus Cobalt) */}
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
        className="w-full max-w-[560px] relative z-10 flex flex-col items-center"
      >
        {/* Header oficial Nexus Focus (usa div role="banner" para isolar de CSS global legado) */}
        <div role="banner" className="w-full flex flex-col items-center text-center mb-4 sm:mb-5">
          <div className="inline-flex items-center gap-3 mb-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-b from-white/[0.11] to-white/[0.02] border border-white/[0.15] shadow-[0_10px_28px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.2)] flex items-center justify-center">
              <NexusFocusLogo className="w-7 h-7" variant="default" />
            </div>
            <div className="text-left leading-none">
              <div className="text-[15px] tracking-[0.22em] uppercase">
                <span className="font-extrabold !text-white">NEXUS</span>{' '}
                <span className="font-normal !text-[#AFAFAF]">FOCUS</span>
              </div>
              <p className="text-[10px] tracking-[0.16em] uppercase !text-[#7A8494] mt-1 font-medium">
                Produtividade · Projetos · Finanças
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-[#AFAFAF]/20 backdrop-blur-md">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isLifetime
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                  : 'bg-[#2879FF] shadow-[0_0_8px_rgba(40,121,255,0.9)]'
              }`}
            />
            <span className="text-[10px] font-semibold tracking-[0.16em] uppercase text-[#D4D8E1]">
              {isLifetime
                ? 'ACESSO ELITE VITALÍCIO ATIVADO'
                : 'BEM-VINDO AO NEXUS FOCUS'}
            </span>
          </div>
        </div>

        {/* Card Principal em Glassmorphism com borda metálica translúcida */}
        <div className="w-full p-[1px] rounded-[26px] bg-gradient-to-b from-white/[0.22] via-[#AFAFAF]/[0.11] to-white/[0.04] shadow-[0_28px_80px_rgba(0,0,0,0.78),0_0_52px_rgba(40,121,255,0.07)]">
          <div className="relative rounded-[25px] bg-gradient-to-b from-[#14161C]/95 via-[#0F1116]/96 to-[#0B0C10]/98 backdrop-blur-2xl overflow-hidden">
            {/* Reflexo platina sutil no topo */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-[radial-gradient(ellipse_85%_100%_at_50%_0%,rgba(255,255,255,0.065),transparent_72%)]"
            />

            <div className="relative px-5 pt-5 pb-5 sm:px-7 sm:pt-6 sm:pb-6 space-y-5">
              {/* Hero compacto */}
              <div className="text-center space-y-2">
                {routeState?.fromInvite && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/[0.11] border border-emerald-400/25 text-emerald-300 text-[11px] font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Acesso Vitalício ativado com sucesso</span>
                  </div>
                )}

                <h1 className="!m-0 !text-[23px] sm:!text-[27px] !font-bold !tracking-[-0.03em] !text-white !leading-tight">
                  {greetingName ? `Tudo pronto, ${greetingName}.` : 'Tudo pronto para começar.'}
                </h1>
                <p className="text-[13px] sm:text-[14px] text-[#AFAFAF] leading-relaxed max-w-md mx-auto">
                  Seu centro de comando pessoal já está liberado. Conheça os pilares do seu espaço:
                </p>
              </div>

              {/* Grid compacto dos 4 pilares */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-3">
                {PILLARS.map(({ icon: Icon, title, description, badge }) => (
                  <div
                    key={title}
                    className="rounded-2xl bg-white/[0.028] border border-white/[0.08] p-3.5 flex items-start gap-3 transition-colors hover:border-white/[0.14]"
                  >
                    <div className="w-9 h-9 rounded-xl bg-gradient-to-b from-white/[0.09] to-white/[0.02] border border-white/[0.11] flex items-center justify-center text-[#8AB7FF] shrink-0 mt-0.5">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="text-[13px] font-semibold text-zinc-100 leading-tight">
                          {title}
                        </p>
                        {badge && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#2879FF]/15 border border-[#2879FF]/30 text-[#8AB7FF] font-mono text-[9px] uppercase tracking-[0.1em]">
                            {badge}
                          </span>
                        )}
                      </div>
                      <p className="text-[11.5px] text-[#98A2B3] leading-snug mt-1">
                        {description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Ações finais */}
              <div className="pt-1 space-y-2.5">
                <button
                  type="button"
                  onClick={handleEnterDashboard}
                  className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-b from-[#3382FF] to-[#2366E5] hover:from-[#408BFF] hover:to-[#2970F5] text-white font-semibold text-[14px] flex items-center justify-center gap-2 shadow-[0_12px_32px_rgba(40,121,255,0.34),inset_0_1px_0_rgba(255,255,255,0.24)] transition-all duration-200 active:scale-[0.99] cursor-pointer"
                >
                  <span>Começar no Nexus Focus</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleEnterDashboard}
                  className="w-full py-2 text-[12px] font-medium text-[#8E98A8] hover:text-zinc-200 transition-colors cursor-pointer"
                >
                  Pular
                </button>
              </div>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
