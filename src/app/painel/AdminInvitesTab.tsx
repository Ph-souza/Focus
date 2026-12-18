import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { getApiUrl } from '../../lib/api';

export interface AdminInviteItem {
  code: string;
  partner_name: string;
  plan: string;
  duration: string;
  max_uses: number;
  uses_count: number;
  status: 'active' | 'used' | 'revoked';
  created_at: string | null;
  created_by: string | null;
  used_at: string | null;
  used_by_uid: string | null;
  used_by_email: string | null;
  inviteUrl?: string;
}

function formatDateTimePtBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(ts);
}

function resolveCopyableInviteUrl(invite: AdminInviteItem): string {
  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin.replace(/\/+$/, '')
      : 'https://nexusfocus.web.app';

  const normalizedCode = invite.code.trim().toUpperCase();

  // Em ambiente local de desenvolvimento, usa window.location.origin para facilitar testes locais
  if (origin.includes('localhost') || origin.includes('127.0.0.1')) {
    return `${origin}/convite/${normalizedCode}`;
  }

  if (
    invite.inviteUrl &&
    !invite.inviteUrl.includes('localhost') &&
    !invite.inviteUrl.includes('127.0.0.1') &&
    !invite.inviteUrl.includes('.onrender.com')
  ) {
    return invite.inviteUrl;
  }

  return `${origin}/convite/${normalizedCode}`;
}

export function AdminInvitesTab() {
  const { currentUser } = useAuth();
  const [invites, setInvites] = useState<AdminInviteItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [partnerName, setPartnerName] = useState<string>('');
  const [isCreating, setIsCreating] = useState<boolean>(false);
  const [newlyCreated, setNewlyCreated] = useState<AdminInviteItem | null>(null);

  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setError(null);

    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(getApiUrl('/api/admin/invites'), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${idToken}`,
          Accept: 'application/json',
        },
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Falha ao listar convites (HTTP ${res.status})`);
      }

      setInvites(Array.isArray(data.invites) ? data.invites : []);
    } catch (err: any) {
      console.error('[AdminInvitesTab] Erro ao carregar convites:', err);
      setError(err?.message || 'Não foi possível carregar os links de convite.');
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    void loadInvites();
  }, [loadInvites]);

  const handleCopyInviteLink = async (invite: AdminInviteItem) => {
    const url = resolveCopyableInviteUrl(invite);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(invite.code);
      setTimeout(() => {
        setCopiedCode((prev) => (prev === invite.code ? null : prev));
      }, 2200);
    } catch {
      window.prompt('Copie o link do convite abaixo:', url);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || isCreating) return;

    const trimmedPartner = partnerName.trim();
    if (!trimmedPartner) {
      setError('Informe o nome do parceiro ou convidado antes de gerar o link.');
      return;
    }

    setIsCreating(true);
    setError(null);

    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(getApiUrl('/api/admin/invites'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          partner_name: trimmedPartner,
          plan: 'elite',
          duration: 'lifetime',
          max_uses: 1,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.invite) {
        throw new Error(data.error || 'Erro ao gerar link de convite.');
      }

      const createdItem: AdminInviteItem = data.invite;
      setInvites((prev) => [createdItem, ...prev.filter((i) => i.code !== createdItem.code)]);
      setNewlyCreated(createdItem);
      setPartnerName('');
    } catch (err: any) {
      console.error('[AdminInvitesTab] Erro ao criar convite:', err);
      setError(err?.message || 'Não foi possível criar o link de convite.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleRevokeInvite = async (invite: AdminInviteItem) => {
    if (!currentUser || invite.status !== 'active' || revokingCode) return;

    const confirmed = window.confirm(
      `Deseja revogar o link de convite "${invite.code}" (${invite.partner_name})? Ele não poderá mais ser utilizado.`
    );
    if (!confirmed) return;

    setRevokingCode(invite.code);
    setError(null);

    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch(
        getApiUrl(`/api/admin/invites/${encodeURIComponent(invite.code)}/revoke`),
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
        }
      );

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Não foi possível revogar o convite.');
      }

      setInvites((prev) =>
        prev.map((item) =>
          item.code === invite.code ? { ...item, status: 'revoked' } : item
        )
      );
      if (newlyCreated?.code === invite.code) {
        setNewlyCreated(null);
      }
    } catch (err: any) {
      console.error('[AdminInvitesTab] Erro ao revogar convite:', err);
      setError(err?.message || 'Erro ao revogar convite.');
    } finally {
      setRevokingCode(null);
    }
  };

  const stats = useMemo(() => {
    const total = invites.length;
    const active = invites.filter((i) => i.status === 'active').length;
    const used = invites.filter((i) => i.status === 'used').length;
    const revoked = invites.filter((i) => i.status === 'revoked').length;
    return { total, active, used, revoked };
  }, [invites]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* KPIs de Convites */}
      <section className="cards" aria-label="Resumo de convites">
        <article className="card primary">
          <div className="card-top">Convites emitidos</div>
          <div className="metric">{stats.total}</div>
          <p>Links exclusivos do plano Elite Vitalício</p>
          <div className="card-bottom">Uso único com resgate transacional</div>
        </article>

        <article className="card">
          <div className="card-top">Disponíveis (Ativos)</div>
          <div className="metric">{stats.active}</div>
          <p>Aguardando resgate pelo destinatário</p>
          <div className="card-bottom">Podem ser revogados a qualquer momento</div>
        </article>

        <article className="card">
          <div className="card-top">Utilizados</div>
          <div className="metric">{stats.used}</div>
          <p>Contas ativadas no plano Elite Vitalício</p>
          <div className="card-bottom">R$ 0,00/mês (isentos de recorrência)</div>
        </article>

        <article className="card">
          <div className="card-top">Revogados</div>
          <div className="metric">{stats.revoked}</div>
          <p>Links cancelados antes do uso</p>
          <div className="card-bottom">Bloqueados permanentemente</div>
        </article>
      </section>

      {error && (
        <div className="demo" role="alert">
          <strong>Atenção</strong>
          <span className="divider">|</span>
          <span>{error}</span>
        </div>
      )}

      {/* Gerador de Novo Link de Convite */}
      <section className="section">
        <div className="section-head" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2>Gerar novo link de convite (Uso Único · Elite Vitalício)</h2>
            <p>
              Crie um link exclusivo para parceiros, criadores ou convidados VIP ativarem o plano Elite Vitalício.
            </p>
          </div>
          <span className="badge active">Plano Elite · Vitalício (max_uses = 1)</span>
        </div>

        <div style={{ padding: '0 24px 24px' }}>
          <form
            onSubmit={handleCreateInvite}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '12px',
              alignItems: 'center',
            }}
          >
            <input
              type="text"
              value={partnerName}
              onChange={(e) => setPartnerName(e.target.value)}
              placeholder="Nome do parceiro ou convidado (ex: João Silva · Parceiro Tech)"
              maxLength={120}
              style={{
                flex: '1 1 300px',
                padding: '11px 14px',
                borderRadius: '9px',
                border: '1px solid #d8e0ec',
                background: '#f8faff',
                color: '#18243b',
                fontSize: '14px',
              }}
            />

            <button
              type="submit"
              disabled={isCreating}
              style={{
                padding: '11px 20px',
                borderRadius: '9px',
                border: 'none',
                background: '#2662eb',
                color: '#ffffff',
                fontWeight: 600,
                fontSize: '14px',
                opacity: isCreating ? 0.65 : 1,
              }}
            >
              {isCreating ? 'Gerando convite...' : '+ Gerar Link de Convite'}
            </button>
          </form>

          {newlyCreated && (
            <div
              style={{
                marginTop: '16px',
                padding: '14px 16px',
                borderRadius: '10px',
                background: '#eef4ff',
                border: '1px solid #bfd3fe',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <strong style={{ display: 'block', fontSize: '13px', color: '#183b8c' }}>
                  Link pronto para {newlyCreated.partner_name}:
                </strong>
                <code
                  style={{
                    display: 'block',
                    fontSize: '13px',
                    color: '#18243b',
                    marginTop: '3px',
                    wordBreak: 'break-all',
                  }}
                >
                  {resolveCopyableInviteUrl(newlyCreated)}
                </code>
              </div>

              <button
                type="button"
                onClick={() => void handleCopyInviteLink(newlyCreated)}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: '1px solid #2662eb',
                  background: copiedCode === newlyCreated.code ? '#197354' : '#ffffff',
                  borderColor: copiedCode === newlyCreated.code ? '#197354' : '#2662eb',
                  color: copiedCode === newlyCreated.code ? '#ffffff' : '#2662eb',
                  fontWeight: 600,
                  fontSize: '13px',
                }}
              >
                {copiedCode === newlyCreated.code ? 'Link copiado!' : 'Copiar link'}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Tabela de Convites */}
      <section className="section">
        <div className="section-head">
          <div>
            <h2>Histórico de links de convite</h2>
            <p>Acompanhe status, data de criação e qual conta resgatou cada código.</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span className="count-label">{invites.length} convites</span>
            <button
              type="button"
              className="details-button"
              onClick={() => void loadInvites()}
              disabled={loading}
              style={{ padding: '7px 12px', fontSize: '13px', fontWeight: 600 }}
            >
              {loading ? 'Carregando...' : 'Recarregar'}
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Parceiro / Código</th>
                <th scope="col">Benefício</th>
                <th scope="col">Status</th>
                <th scope="col">Criado em</th>
                <th scope="col">Resgatado por</th>
                <th scope="col">Ações</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: '#5e6c82' }}>
                    Carregando convites...
                  </td>
                </tr>
              ) : invites.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '28px', color: '#5e6c82' }}>
                    Nenhum link de convite gerado até o momento.
                  </td>
                </tr>
              ) : (
                invites.map((invite) => {
                  const badgeClass =
                    invite.status === 'active'
                      ? 'active'
                      : invite.status === 'used'
                      ? 'none'
                      : 'canceled';

                  const badgeLabel =
                    invite.status === 'active'
                      ? 'Ativo'
                      : invite.status === 'used'
                      ? 'Utilizado'
                      : 'Revogado';

                  return (
                    <tr key={invite.code}>
                      <td>
                        <span className="person-name">{invite.partner_name}</span>
                        <span className="secondary" style={{ fontFamily: 'monospace' }}>
                          {invite.code}
                        </span>
                      </td>

                      <td>
                        <span className="person-name" style={{ textTransform: 'capitalize' }}>
                          {invite.plan} · {invite.duration === 'lifetime' ? 'Vitalício' : invite.duration}
                        </span>
                        <span className="secondary">
                          Usos: {invite.uses_count} / {invite.max_uses}
                        </span>
                      </td>

                      <td>
                        <span className={`badge ${badgeClass}`}>{badgeLabel}</span>
                      </td>

                      <td>
                        <span>{formatDateTimePtBr(invite.created_at)}</span>
                        {invite.created_by && (
                          <span className="secondary">por {invite.created_by}</span>
                        )}
                      </td>

                      <td>
                        {invite.used_by_email || invite.used_by_uid ? (
                          <>
                            <span className="person-name">
                              {invite.used_by_email || invite.used_by_uid}
                            </span>
                            <span className="secondary">
                              em {formatDateTimePtBr(invite.used_at)}
                            </span>
                          </>
                        ) : (
                          <span className="secondary">—</span>
                        )}
                      </td>

                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button
                            type="button"
                            className="details-button"
                            onClick={() => void handleCopyInviteLink(invite)}
                            title="Copiar link completo de resgate"
                            style={{
                              padding: '6px 11px',
                              fontSize: '12px',
                              fontWeight: 600,
                              color: copiedCode === invite.code ? '#197354' : undefined,
                              borderColor: copiedCode === invite.code ? '#197354' : undefined,
                            }}
                          >
                            {copiedCode === invite.code ? 'Copiado!' : 'Copiar link'}
                          </button>

                          {invite.status === 'active' && (
                            <button
                              type="button"
                              className="details-button"
                              onClick={() => void handleRevokeInvite(invite)}
                              disabled={revokingCode === invite.code}
                              title="Revogar convite"
                              style={{
                                padding: '6px 11px',
                                fontSize: '12px',
                                fontWeight: 600,
                                color: '#b42318',
                                borderColor: '#fecdca',
                                background: '#fef3f2',
                              }}
                            >
                              {revokingCode === invite.code ? 'Revogando...' : 'Revogar'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
