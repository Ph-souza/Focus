import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Copy,
  Key,
  Link2,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  X,
  AlertCircle,
} from 'lucide-react';
import {
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { User } from '../types';

interface McpConnectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
}

interface StoredMcpTokenMeta {
  id: string;
  name: string;
  displayPrefix: string;
  scopes: ('mcp:read' | 'mcp:write')[];
  revoked?: boolean;
  revokedAt?: any;
  createdAt?: any;
  lastUsedAt?: any;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256HexBrowser(raw: string): Promise<string> {
  const encoded = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return bytesToHex(new Uint8Array(digest));
}

export function McpConnectorModal({ isOpen, onClose, user }: McpConnectorModalProps) {
  const [tokens, setTokens] = useState<StoredMcpTokenMeta[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [allowWrite, setAllowWrite] = useState(true);
  const [newlyCreatedRawToken, setNewlyCreatedRawToken] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'token' | 'url' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mcpServerUrl = (
    (import.meta as any).env?.VITE_MCP_SERVER_URL ||
    'https://nexus-focus-mcp.onrender.com/mcp'
  ).trim();

  useEffect(() => {
    if (!isOpen) {
      setNewlyCreatedRawToken(null);
      setErrorMsg(null);
      return;
    }

    const activeUid = auth.currentUser?.uid || user?.id;
    if (!activeUid) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    const colRef = collection(db, 'users', activeUid, 'mcp_tokens');
    const unsub = onSnapshot(
      colRef,
      (snap) => {
        const list: StoredMcpTokenMeta[] = [];
        snap.forEach((d) => {
          const data = d.data() || {};
          if (data.revoked || data.revokedAt) return;
          list.push({
            id: d.id,
            name: String(data.name || 'Token MCP'),
            displayPrefix: String(data.displayPrefix || 'nfmcp_****'),
            scopes: Array.isArray(data.scopes) ? data.scopes : ['mcp:read'],
            createdAt: data.createdAt,
            lastUsedAt: data.lastUsedAt,
          });
        });
        setTokens(list);
        setIsLoading(false);
      },
      () => {
        setIsLoading(false);
      }
    );

    return () => unsub();
  }, [isOpen, user?.id]);

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const activeUid = auth.currentUser?.uid || user?.id;
    if (!activeUid) {
      setErrorMsg('Faça login novamente para gerar um token.');
      return;
    }

    setIsCreating(true);
    setErrorMsg(null);

    try {
      const b64Uid = toBase64UrlUtf8(activeUid);
      const tokenId = bytesToHex(crypto.getRandomValues(new Uint8Array(6)));
      const secret = bytesToHex(crypto.getRandomValues(new Uint8Array(24)));
      const rawToken = `nfmcp_${b64Uid}.${tokenId}.${secret}`;
      const tokenHash = await sha256HexBrowser(rawToken);
      const displayPrefix = `nfmcp_...${tokenId.slice(-4)}_${secret.slice(0, 4)}****`;
      const scopes: ('mcp:read' | 'mcp:write')[] = allowWrite
        ? ['mcp:read', 'mcp:write']
        : ['mcp:read'];

      await setDoc(doc(db, 'users', activeUid, 'mcp_tokens', tokenId), {
        id: tokenId,
        uid: activeUid,
        name: tokenName.trim() || 'Assistente IA Pessoal',
        displayPrefix,
        tokenHash, // Apenas o hash SHA-256 é armazenado!
        scopes,
        revoked: false,
        revokedAt: null,
        createdAt: serverTimestamp(),
      });

      setNewlyCreatedRawToken(rawToken);
      setTokenName('');
    } catch (err: any) {
      console.error('[McpConnectorModal] Erro ao criar token MCP:', err);
      setErrorMsg('Não foi possível criar o token MCP. Tente novamente.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    const activeUid = auth.currentUser?.uid || user?.id;
    if (!activeUid) return;

    try {
      await setDoc(
        doc(db, 'users', activeUid, 'mcp_tokens', tokenId),
        {
          revoked: true,
          revokedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (err) {
      console.error('[McpConnectorModal] Erro ao revogar token:', err);
      setErrorMsg('Falha ao revogar o token.');
    }
  };

  const copyText = async (value: string, field: 'token' | 'url') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Silencioso
    }
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 10 }}
          className="w-full max-w-lg rounded-2xl bg-[#161618] border border-white/15 p-5 sm:p-6 text-white shadow-2xl max-h-[90vh] overflow-y-auto space-y-5"
        >
          {/* Cabeçalho */}
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
                <Link2 size={20} className="text-white" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-bold leading-tight">
                  Conectar sua própria IA (MCP)
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Use Claude, ChatGPT, Cursor ou VS Code para atualizar o Focus sem custo extra.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              aria-label="Fechar modal"
            >
              <X size={18} />
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* URL Remota OAuth 2.1 (Claude / ChatGPT) */}
          <div className="p-3.5 rounded-xl bg-[#111113] border border-white/10 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                Conector Remoto OAuth 2.1 (Claude &amp; ChatGPT)
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 font-semibold">
                Streamable HTTP
              </span>
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs bg-black/50 border border-white/10 rounded-lg px-3 py-2 text-zinc-200 truncate">
                {mcpServerUrl}
              </code>
              <button
                type="button"
                onClick={() => copyText(mcpServerUrl, 'url')}
                className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {copiedField === 'url' ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                <span>{copiedField === 'url' ? 'Copiado' : 'Copiar'}</span>
              </button>
            </div>
          </div>

          {/* Novo token recém-gerado (exibido apenas 1 vez) */}
          {newlyCreatedRawToken && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
              <div className="flex items-center gap-2 text-amber-300 text-xs font-bold">
                <ShieldCheck size={16} />
                <span>Copie seu token agora — por segurança ele não será exibido novamente!</span>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] bg-black/60 border border-amber-500/30 rounded-lg px-3 py-2 text-amber-100 break-all">
                  {newlyCreatedRawToken}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(newlyCreatedRawToken, 'token')}
                  className="px-3 py-2 rounded-lg bg-amber-400 text-black text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedField === 'token' ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedField === 'token' ? 'Copiado!' : 'Copiar'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Formulário Gerar Token Pessoal (Cursor / VS Code / CLI) */}
          <form onSubmit={handleCreateToken} className="p-4 rounded-xl bg-[#111113] border border-white/10 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-zinc-200">
              <Key size={14} className="text-zinc-400" />
              <span>Gerar Token Pessoal (Cursor, VS Code ou CLI)</span>
            </div>

            <input
              type="text"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              placeholder="Identificação (ex: Cursor Notebook, VS Code Trabalho)"
              maxLength={60}
              className="w-full px-3 py-2 rounded-lg bg-black/50 border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-white/30"
            />

            <label className="flex items-center gap-2.5 text-xs text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allowWrite}
                onChange={(e) => setAllowWrite(e.target.checked)}
                className="rounded border-white/20"
              />
              <span>
                Permitir escrita (<strong>mcp:write</strong>) além de leitura (<strong>mcp:read</strong>)
              </span>
            </label>

            <button
              type="submit"
              disabled={isCreating}
              className="w-full py-2.5 px-4 rounded-xl bg-white text-black hover:bg-zinc-200 font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isCreating ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
              <span>Gerar Token com Hash Seguro</span>
            </button>
          </form>

          {/* Lista de Tokens Ativos & Revogação */}
          <div className="space-y-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
              Tokens Pessoais Ativos ({tokens.length})
            </span>

            {isLoading ? (
              <div className="py-4 text-center text-xs text-zinc-500 flex items-center justify-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                <span>Carregando tokens...</span>
              </div>
            ) : tokens.length === 0 ? (
              <p className="text-xs text-zinc-500 py-2">
                Nenhum token pessoal ativo. Gere um acima para usar no Cursor ou VS Code.
              </p>
            ) : (
              <div className="space-y-2">
                {tokens.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#111113] border border-white/10"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{t.name}</p>
                      <p className="text-[11px] text-zinc-400 font-mono truncate">
                        {t.displayPrefix} • {t.scopes.join(', ')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRevokeToken(t.id)}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Trash2 size={13} />
                      <span>Revogar</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
