import React, { useState, useEffect, useCallback } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { Shield, AlertCircle, Loader2, Sparkles, Mail } from 'lucide-react';
import { doc, getDoc } from 'firebase/firestore';
import { User as FirebaseUser } from 'firebase/auth';
import { useAuth } from '../contexts/AuthContext';
import { db, loginWithEmail, registerWithEmail, mapAuthError } from '../lib/firebase';
import {
  consumePendingInviteRedirect,
  peekPendingInviteRedirect,
  savePendingInviteRedirect,
} from '../lib/inviteRedirect';
import { NexusFocusLogo } from './AuraLogo';
import { ENABLE_MENTOR_FOCUS } from '../config/features';

export function LoginScreen() {
  const { currentUser, isLoading, loginWithGoogle, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const isCheckoutIntent = searchParams.get('intent') === 'checkout';

  const queryRedirectParam = searchParams.get('redirect');
  const locationFromPathname = (location.state as any)?.from?.pathname as string | undefined;
  const initialModeParam = searchParams.get('mode');

  const pendingInvitePath = peekPendingInviteRedirect(queryRedirectParam, locationFromPathname);

  const [showEmailForm, setShowEmailForm] = useState<boolean>(
    initialModeParam === 'register' || initialModeParam === 'email'
  );
  const [isRegisterMode, setIsRegisterMode] = useState<boolean>(initialModeParam === 'register');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isVerifyingUserDoc, setIsVerifyingUserDoc] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Persiste o destino `/convite/:code` no sessionStorage caso venha via URL/state (resiliente a signInWithRedirect)
  useEffect(() => {
    if (queryRedirectParam) {
      savePendingInviteRedirect(queryRedirectParam);
    } else if (locationFromPathname) {
      savePendingInviteRedirect(locationFromPathname);
    }
  }, [queryRedirectParam, locationFromPathname]);

  const navigateAfterAuthenticated = useCallback(
    async (user: FirebaseUser) => {
      const inviteTarget = consumePendingInviteRedirect(queryRedirectParam, locationFromPathname);
      if (inviteTarget) {
        navigate(inviteTarget, { replace: true });
        return;
      }

      const userDocRef = doc(db, 'users', user.uid);
      const userDocSnap = await getDoc(userDocRef);
      const data = userDocSnap.data();
      const hasPaidAccess =
        userDocSnap.exists() &&
        Boolean(
          data?.isPremium === true ||
            data?.status === 'active' ||
            data?.role === 'admin_pro'
        );

      if (hasPaidAccess) {
        navigate('/dashboard', { replace: true });
      } else {
        navigate('/checkout', { replace: true });
      }
    },
    [queryRedirectParam, locationFromPathname, navigate]
  );

  // Redirecionamento e verificação caso o usuário já esteja autenticado
  useEffect(() => {
    let isMounted = true;

    async function checkExistingAuth() {
      if (!isLoading && currentUser) {
        setIsVerifyingUserDoc(true);
        try {
          await navigateAfterAuthenticated(currentUser);
        } catch (err) {
          console.error('[LoginScreen] Erro ao verificar documento existente:', err);
          if (!isMounted) return;
          const fallbackInvite = consumePendingInviteRedirect(queryRedirectParam, locationFromPathname);
          navigate(fallbackInvite || '/checkout', { replace: true });
        } finally {
          if (isMounted) {
            setIsVerifyingUserDoc(false);
          }
        }
      }
    }

    checkExistingAuth();

    return () => {
      isMounted = false;
    };
  }, [isLoading, currentUser, navigateAfterAuthenticated, queryRedirectParam, locationFromPathname, navigate]);

  // Pós-Login com Google Auth
  const handleGoogleClick = async () => {
    try {
      setErrorMsg(null);
      setIsSubmitting(true);
      if (pendingInvitePath) {
        savePendingInviteRedirect(pendingInvitePath);
      }
      if (currentUser) {
        await logout();
      }
      const user = await loginWithGoogle();

      if (user) {
        await navigateAfterAuthenticated(user);
        return;
      }
    } catch (err: any) {
      console.error('Login error:', err);
      const mapped = mapAuthError(err);
      setErrorMsg(mapped.message || 'Erro ao autenticar com o Google. Tente novamente.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Pós-Login ou Cadastro (Signup) com E-mail e Senha
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setErrorMsg('Informe seu e-mail e senha para continuar.');
      return;
    }
    if (isRegisterMode && !fullName.trim()) {
      setErrorMsg('Informe seu nome para criar a conta.');
      return;
    }

    try {
      setErrorMsg(null);
      setIsSubmitting(true);
      if (pendingInvitePath) {
        savePendingInviteRedirect(pendingInvitePath);
      }

      const result = isRegisterMode
        ? await registerWithEmail(email, password, fullName)
        : await loginWithEmail(email, password);

      if (result?.user) {
        await navigateAfterAuthenticated(result.user);
      }
    } catch (err: any) {
      console.error('Email auth error:', err);
      const mapped = mapAuthError(err);
      setErrorMsg(mapped.message || 'Falha na autenticação por e-mail. Verifique os dados.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading || isVerifyingUserDoc) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#09090b] text-white">
        <div className="w-10 h-10 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-zinc-400 text-sm font-medium tracking-wide">Validando acesso...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col justify-between items-center px-4 sm:px-6 py-6 sm:py-8 relative overflow-x-hidden bg-[url('/login-desktop-bg.jpg')] bg-cover bg-center bg-no-repeat selection:bg-zinc-900 selection:text-white">
      {/* Soft Ambient Light Glow Overlay */}
      <div className="absolute inset-0 bg-radial-[circle_at_center_top] from-white/30 via-transparent to-transparent pointer-events-none" />

      <div className="h-2 sm:h-6 w-full shrink-0" />

      {/* Main Center Container */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-xl flex flex-col items-center text-center relative z-10 my-auto py-2 sm:py-4"
      >
        {/* Logo Card */}
        <Link to="/homepage" className="w-20 h-20 sm:w-24 sm:h-24 bg-white/95 rounded-2xl sm:rounded-3xl shadow-[0_12px_32px_rgba(0,0,0,0.07),0_2px_8px_rgba(0,0,0,0.04)] border border-white flex items-center justify-center mb-5 sm:mb-6 transition-transform duration-300 hover:scale-[1.03]">
          <NexusFocusLogo className="w-12 h-12 sm:w-14 sm:h-14" variant="dark" />
        </Link>

        {/* Brand Title */}
        <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-[0.25em] text-zinc-950 uppercase mb-6 sm:mb-8">
          NEXUS FOCUS
        </h1>

        {/* Impact Section / Contextual Rendering */}
        <div className="flex flex-col items-center mb-6 sm:mb-8">
          {pendingInvitePath ? (
            <>
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50/95 backdrop-blur-md border border-blue-200 text-blue-700 text-xs font-semibold mb-3.5 shadow-sm">
                <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                <span>Convite Elite Vitalício pronto para resgate</span>
              </div>
              <h2 className="text-xl sm:text-2xl lg:text-[28px] font-bold tracking-tight text-zinc-900 mb-2 sm:mb-2.5 leading-snug">
                Identifique-se para ativar seu convite
              </h2>
              <p className="text-zinc-600 text-sm sm:text-base max-w-md leading-relaxed">
                Entre ou crie sua conta gratuita para vincular seu <strong className="text-zinc-800">Acesso Vitalício</strong> e voltar automaticamente ao resgate.
              </p>
            </>
          ) : isCheckoutIntent ? (
            <>
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50/90 backdrop-blur-md border border-blue-200/80 text-blue-700 text-xs font-semibold mb-3.5 shadow-sm">
                <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                <span>Passo 1 de 2: Autenticação</span>
              </div>
              <h2 className="text-xl sm:text-2xl lg:text-[28px] font-bold tracking-tight text-zinc-900 mb-2 sm:mb-2.5 leading-snug">
                Quase lá! Crie sua conta para assinar
              </h2>
              <p className="text-zinc-600 text-sm sm:text-base max-w-md leading-relaxed">
                Autentique-se com sua conta Google para vincular com segurança sua assinatura de <strong className="text-zinc-800">R$ 19,90/mês</strong>.
              </p>
            </>
          ) : (
            <>
              <h2 className="text-xl sm:text-2xl lg:text-[28px] font-bold tracking-tight text-zinc-800 mb-2 sm:mb-2.5 leading-snug">
                Sua rotina, mais inteligente.
              </h2>
              <p className="text-zinc-600 text-sm sm:text-base max-w-md leading-relaxed">
                {ENABLE_MENTOR_FOCUS
                  ? 'Seu assistente pessoal para organização, produtividade e controle financeiro em uma única experiência.'
                  : 'Seu espaço integrado para produtividade, projetos, rotina e controle financeiro em uma única experiência.'}
              </p>
            </>
          )}
        </div>

        {/* Login Card */}
        <div className="w-full max-w-[430px] bg-white/80 backdrop-blur-xl border border-white/90 rounded-[28px] p-5 sm:p-7 shadow-[0_20px_50px_rgba(0,0,0,0.06),0_1px_3px_rgba(0,0,0,0.04)]">
          {errorMsg && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200/80 text-red-600 text-xs flex items-start gap-2.5 text-left"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <span>{errorMsg}</span>
            </motion.div>
          )}

          {/* Google Sign-In Button */}
          <button
            type="button"
            onClick={handleGoogleClick}
            disabled={isSubmitting || isLoading}
            className="w-full bg-white hover:bg-zinc-50 text-zinc-900 font-bold py-3.5 px-5 rounded-2xl border border-zinc-200/80 shadow-[0_4px_16px_rgba(0,0,0,0.05)] hover:shadow-[0_6px_22px_rgba(0,0,0,0.09)] transition-all duration-200 active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-3 cursor-pointer"
          >
            {isSubmitting && !showEmailForm ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin text-zinc-700" />
                <span className="text-sm sm:text-base font-bold text-zinc-800">
                  Conectando ao Google...
                </span>
              </>
            ) : (
              <>
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.17z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.93H1.25v3.15C3.26 21.36 7.33 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.27c-.25-.72-.38-1.49-.38-2.27s.14-1.55.38-2.27V6.58H1.25C.45 8.18 0 10.03 0 12s.45 3.82 1.25 5.42l4.03-3.15z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.33 0 3.26 2.64 1.25 6.58l4.03 3.15c.95-2.83 3.6-4.98 6.72-4.98z"
                  />
                </svg>
                <span className="text-[15px] sm:text-base font-bold text-zinc-900 tracking-normal">
                  {pendingInvitePath
                    ? 'Continuar com Google'
                    : isCheckoutIntent
                    ? 'Começar com Google'
                    : 'Entrar com o Google'}
                </span>
              </>
            )}
          </button>

          {/* Alternativa com E-mail e Senha (Login e Criação de Conta) */}
          {!showEmailForm ? (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setShowEmailForm(true);
              }}
              className="mt-3 w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100/80 transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Usar e-mail e senha (entrar ou criar conta)</span>
            </button>
          ) : (
            <form onSubmit={handleEmailSubmit} className="mt-4 pt-4 border-t border-zinc-200/80 space-y-2.5 text-left">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-bold text-zinc-800">
                  {isRegisterMode ? 'Criar nova conta' : 'Entrar com e-mail'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setIsRegisterMode(!isRegisterMode);
                  }}
                  className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                >
                  {isRegisterMode ? 'Já tenho conta' : 'Criar conta nova'}
                </button>
              </div>

              {isRegisterMode && (
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Seu nome"
                  autoComplete="name"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-blue-500"
                />
              )}

              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Seu e-mail"
                autoComplete="email"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-blue-500"
              />

              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Sua senha (mín. 6 caracteres)"
                autoComplete={isRegisterMode ? 'new-password' : 'current-password'}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-blue-500"
              />

              <button
                type="submit"
                disabled={isSubmitting || isLoading}
                className="w-full py-3 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white font-bold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{isRegisterMode ? 'Criando conta...' : 'Entrando...'}</span>
                  </>
                ) : (
                  <span>{isRegisterMode ? 'Criar conta e continuar' : 'Entrar com e-mail'}</span>
                )}
              </button>
            </form>
          )}

          {isCheckoutIntent && !pendingInvitePath && (
            <p className="text-[11px] sm:text-xs text-zinc-500 text-center mt-3.5 leading-relaxed">
              Você será redirecionado para o pagamento seguro após criar a conta
            </p>
          )}

          {currentUser?.email && (
            <div className="mt-3.5 px-3 py-2 rounded-xl bg-zinc-100/90 border border-zinc-200/80 text-center w-full">
              <p className="text-xs text-zinc-600">
                Sessão ativa como: <strong className="text-zinc-800">{currentUser.email}</strong>
              </p>
              <button
                type="button"
                onClick={async () => {
                  await logout();
                }}
                className="mt-1 text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
              >
                Trocar de conta / Desconectar
              </button>
            </div>
          )}

          {/* Security Badge with Horizontal Dividers */}
          <div className="flex items-center gap-3 mt-5 w-full">
            <div className="h-px flex-1 bg-zinc-200/80" />
            <div className="flex items-center gap-1.5 text-zinc-500 text-[11px] sm:text-xs shrink-0 font-normal">
              <Shield className="w-3.5 h-3.5 text-zinc-500 stroke-[1.75]" />
              <span>Autenticação criptografada via Firebase Auth</span>
            </div>
            <div className="h-px flex-1 bg-zinc-200/80" />
          </div>
        </div>
      </motion.div>

      {/* Footer Terms */}
      <footer className="w-full relative z-10 pb-2 sm:pb-3 text-center shrink-0">
        <p className="text-zinc-500 text-xs text-center max-w-md mx-auto leading-relaxed">
          Ao continuar, você concorda com nossos{' '}
          <a href="https://nexusfocus.web.app/termos" target="_blank" rel="noopener noreferrer" className="font-semibold text-zinc-800 hover:underline cursor-pointer">Termos de Uso</a>{' '}
          e{' '}
          <a href="https://nexusfocus.web.app/privacidade" target="_blank" rel="noopener noreferrer" className="font-semibold text-zinc-800 hover:underline cursor-pointer">Política de Privacidade</a>.
        </p>
      </footer>
    </div>
  );
}
