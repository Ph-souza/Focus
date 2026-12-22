# Nexus Focus — Servidor MCP Oficial (`nexus-focus-mcp`)

Servidor **Model Context Protocol (MCP)** isolado para o **Nexus Focus**, permitindo que cada usuário conecte sua própria IA (**Claude**, **ChatGPT**, **Cursor**, **VS Code / GitHub Copilot**, **Gemini CLI**, etc.) para ler e atualizar tarefas, projetos, agenda e finanças conversando — **com custo zero de API de IA para o Nexus Focus**.

---

## Sumário

1. [Arquitetura & Isolamento](#1-arquitetura--isolamento)
2. [Catálogo Completo (21 Tools, 3 Resources, 3 Prompts)](#2-catálogo-completo-21-tools-3-resources-3-prompts)
3. [Modelo de Segurança](#3-modelo-de-segurança)
4. [Como Rodar Localmente & Testar com MCP Inspector](#4-como-rodar-localmente--testar-com-mcp-inspector)
5. [Deploy no Render (Plano Gratuito) & Impacto do Cold Start](#5-deploy-no-render-plano-gratuito--impacto-do-cold-start)
6. [Passo a Passo de Conexão (Claude, ChatGPT, Cursor e VS Code)](#6-passo-a-passo-de-conexão-claude-chatgpt-cursor-e-vs-code)
7. [O Que Ficou de Fora & Riscos Conhecidos](#7-o-que-ficou-de-fora--riscos-conhecidos)

---

## 1. Arquitetura & Isolamento

- **Serviço 100% separado (`mcp-server/`):** Possui `package.json`, `tsconfig.json` e processo Node próprios. Uma queda, reinício ou pico de uso no MCP **nunca derruba** o site (`nexusfocus.web.app`) nem o backend de pagamentos/WhatsApp (`server.ts`).
- **Zero chamadas de IA:** Não depende de `@google/genai`, `@google/generative-ai` nem `openai`. Quem raciocina e consome tokens é exclusivamente o cliente de IA do usuário.
- **Transporte Duplo (Padrão Vigente):**
  - **Remoto:** **Streamable HTTP** (`POST /mcp`) em modo *stateless* (sem usar o transporte legado `HTTP+SSE`).
  - **Local (Dev):** **stdio** (`--stdio`) para execução direta via Cursor / VS Code / MCP Inspector.

---

## 2. Catálogo Completo (21 Tools, 3 Resources, 3 Prompts)

Todas as tools possuem validação Zod de entrada (`inputSchema`), saída estruturada (`outputSchema` / `structuredContent`) e anotações oficiais (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`).

### Tools

| Categoria | Tool | Escopo | `readOnly` | `destructive` | Confirmação | Resumo |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Tarefas** | `list_tasks` | `mcp:read` | `true` | `false` | — | Lista tarefas com filtros de status, prioridade, projeto, prazo e busca textual. |
| **Tarefas** | `create_task` | `mcp:write` | `false` | `false` | — | Cria tarefa sincronizando `deadline` e `dueDate` (Web + WhatsApp). |
| **Tarefas** | `update_task` | `mcp:write` | `false` | `false` | — | Edita título, descrição, prioridade, prazo ou vínculo de projeto. |
| **Tarefas** | `complete_task` | `mcp:write` | `false` | `false` | — | Conclui tarefa por `taskId` ou `titleMatch` (retorna candidatos se ambíguo). |
| **Tarefas** | `delete_task` | `mcp:write` | `false` | `true` | `confirm: true` | Exclui tarefa permanentemente. |
| **Tarefas** | `bulk_update_tasks` | `mcp:write` | `false` | `true` | `confirm: true` | Conclui, reagenda ou apaga até 25 tarefas de uma vez. |
| **Projetos** | `list_projects` | `mcp:read` | `true` | `false` | — | Lista projetos e percentual de progresso (`todo`/`doing`/`done`). |
| **Projetos** | `create_project` | `mcp:write` | `false` | `false` | — | Cria projeto (`Geral`, `Pessoal`, `Trabalho`, `Estudos`). |
| **Projetos** | `update_project` | `mcp:write` | `false` | `false` | — | Atualiza nome, descrição, categoria, prazo ou tags do projeto. |
| **Projetos** | `get_project_tasks` | `mcp:read` | `true` | `false` | — | Lista tarefas Kanban (`project_tasks`) e tarefas gerais vinculadas ao projeto. |
| **Agenda** | `list_events` | `mcp:read` | `true` | `false` | — | Lista eventos por período (`rotinas` + `appointments` legados). |
| **Agenda** | `create_event` | `mcp:write` | `false` | `false` | — | Agenda compromisso com data (`YYYY-MM-DD`), horário (`HH:mm`) e duração. |
| **Agenda** | `update_event` | `mcp:write` | `false` | `false` | — | Reagenda ou edita compromisso existente. |
| **Agenda** | `delete_event` | `mcp:write` | `false` | `true` | `confirm: true` | Remove compromisso da agenda. |
| **Agenda** | `find_free_slots` | `mcp:read` | `true` | `false` | — | Calcula janelas de horários livres descontando compromissos marcados. |
| **Finanças** | `list_transactions` | `mcp:read` | `true` | `false` | — | Lista receitas/despesas por período, categoria e cofre (`personal` ou `family`). |
| **Finanças** | `create_transaction` | `mcp:write` | `false` | `false` | — | Registra receita ou despesa em BRL no cofre pessoal ou familiar verificado. |
| **Finanças** | `update_transaction` | `mcp:write` | `false` | `false` | — | Edita título, valor, tipo, categoria ou data de um lançamento. |
| **Finanças** | `delete_transaction` | `mcp:write` | `false` | `true` | `confirm: true` | Apaga lançamento financeiro. |
| **Finanças** | `get_financial_summary` | `mcp:read` | `true` | `false` | — | Retorna receitas, despesas, saldo líquido, breakdown por categoria e metas (`goals`). |
| **Resumo** | `get_agenda_and_day_summary` | `mcp:read` | `true` | `false` | — | Responde *"como está meu dia/semana?"* (agenda + tarefas + Pomodoro + saldo do mês). |

### Resources (`mcp:read`)
- `focus://categories` — Categorias válidas de despesas, receitas, agenda e projetos.
- `focus://projects` — Snapshot de projetos ativos e estatísticas do usuário.
- `focus://ledgers` — Cofres financeiros habilitados para o usuário (`personal` e eventual `family`).

### Prompts Prontos
- `plan_week` — Planejamento guiado da semana cruzando `get_agenda_and_day_summary`, `find_free_slots` e projetos.
- `review_monthly_finances` — Revisão financeira mensal por categorias, recorrências e metas.
- `daily_briefing` — Briefing matinal objetivo do dia.

---

## 3. Modelo de Segurança

1. **Isolamento estrito por usuário autenticado:** Nenhuma tool aceita `userId` vindo do cliente. O `uid` vem exclusivamente do token autenticado. No Cofre Familiar (`ledger: "family"`), o servidor confere no Firestore se `uid` pertence a `ledgers/{ledgerId}.members`.
2. **Duas formas de autenticação seguras:**
   - **OAuth 2.1 + PKCE (`S256`) com login do Focus (Firebase Auth):** Implementa `/.well-known/oauth-protected-resource` (RFC 9728), `/.well-known/oauth-authorization-server` (RFC 8414), Dynamic Client Registration `/oauth/register` (RFC 7591), autorização `/oauth/authorize` com seleção de escopos (`mcp:read` / `mcp:write`) e rotação de refresh token em `/oauth/token`.
   - **Personal API Token com Hash SHA-256 (`nfmcp_...`):** Gerado e revogável dentro do app Focus (**Mais > Conectar IA (MCP)**). Apenas o hash `SHA-256` é salvo em `users/{uid}/mcp_tokens/{tokenId}` e validado com `crypto.timingSafeEqual`.
3. **Rate Limiting, Validação de Origin & Logs de Auditoria:**
   - Validação estrita do header `Origin` contra ataques de DNS rebinding (`403 Forbidden`) e bloqueio de tokens em query string (`400 Bad Request`).
   - Limite por minuto separado para leituras e escritas por `uid`.
   - Auditoria de cada escrita em `users/{uid}/mcp_audit_logs` registrando *quem, qual tool, qual coleção, qual ID e quando* — **sem gravar valores financeiros, títulos pessoais ou tokens**.
4. **Mitigação contra Prompt Injection Indireto:** Conteúdos vindos de tarefas, notas ou planilhas importadas são sanitizados e encapsulados em `<untrusted_focus_data>` com aviso explícito (`_dataOrigin: "untrusted_user_records"`).

---

## 4. Como Rodar Localmente & Testar com MCP Inspector

```bash
cd mcp-server
cp .env.example .env
# Preencha FIREBASE_SERVICE_ACCOUNT_KEY, FIREBASE_WEB_API_KEY e MCP_JWT_SECRET no .env

npm install
npm run build

# Rodar suíte automatizada (unitários + isolamento + OAuth 2.1 + Streamable HTTP — usa banco em memória, não toca em produção)
npm test

# Rodar servidor local em Streamable HTTP (http://localhost:3001/mcp)
npm run dev:http

# Testar ponta a ponta com o MCP Inspector oficial (CLI ou UI visual)
npx @modelcontextprotocol/inspector --cli node --import tsx tests/inspector-stdio-harness.ts --method tools/list
```

---

## 5. Deploy no Render (Plano Gratuito) & Impacto do Cold Start

O arquivo [`render.yaml`](./render.yaml) já está pronto para deploy isolado no plano **Free** do Render:

1. No painel do Render, clique em **New + > Web Service** (ou **Blueprint**) apontando para este repositório com **Root Directory** = `mcp-server`.
2. Configure as variáveis secretas no painel do Render:
   - `MCP_PUBLIC_URL`: `https://nexus-focus-mcp.onrender.com` (URL pública gerada pelo Render, sem barra no final)
   - `FIREBASE_SERVICE_ACCOUNT_KEY`: JSON da Service Account do projeto `planner-com-ia-assistant`
   - `FIREBASE_WEB_API_KEY`: `apiKey` pública web do Firebase (usada na tela `/oauth/authorize`)
   - `MCP_JWT_SECRET`: gerado automaticamente pelo Render (`generateValue: true`) ou string aleatória de 64 caracteres hex.

### Impacto do Cold Start no Plano Gratuito (Importante!)
- **Como funciona:** No plano gratuito do Render, o container adormece após **15 minutos sem tráfego** e leva cerca de **25 a 50 segundos** para acordar na primeira chamada.
- **Por que nossa arquitetura resiste bem a isso:**
  1. **Streamable HTTP Stateless:** Não guardamos sessões MCP em RAM (`sessionIdGenerator: undefined`). Quando o container dorme e acorda horas depois, o Claude/ChatGPT/Cursor **não recebe erro `404 Session Not Found`** — a chamada seguinte funciona direto.
  2. **Boot ultraleve (< 400 ms de Node):** Sem SDKs pesados de gateway de pagamento nem SDKs de IA, o tempo gasto é apenas a alocação de container da Render.
- **Sintoma esperado na 1ª mensagem do dia:** Se o servidor estiver dormindo, a primeira chamada de tool no Claude ou ChatGPT pode demorar ~35s (ou dar timeout na 1ª tentativa e responder instantaneamente na 2ª tentativa). Se quiser eliminar o cold start sem pagar plano pago, basta apontar um monitor gratuito de uptime (ex.: UptimeRobot a cada 14 min em `GET /health`), respeitando a franquia mensal de 750h gratuitas do Render (1 serviço ligado 24/7 consome ~720h/mês, cabendo dentro das 750h caso seja seu único serviço Free ou dividindo horas caso haja outro serviço Free na mesma conta!).

---

## 6. Passo a Passo de Conexão (Claude, ChatGPT, Cursor e VS Code)

Substitua `https://nexus-focus-mcp.onrender.com` pela URL real do seu serviço no Render, e `<SEU_TOKEN_NFMCP>` pelo token gerado no app (**Nexus Focus > Mais > Conectar IA (MCP)**).

### 6.1. Claude (Web / Desktop / Mobile — Conector Customizado via OAuth 2.1)
1. No Claude (`claude.ai` ou Claude Desktop), abra **Settings > Integrations (ou Connectors) > Add custom connector**.
2. Preencha:
   - **Name:** `Nexus Focus`
   - **Remote MCP Server URL:** `https://nexus-focus-mcp.onrender.com/mcp`
3. Clique em **Connect**. O Claude descobrirá automaticamente o OAuth 2.1 (`/.well-known/oauth-protected-resource`), abrirá a tela do **Nexus Focus**, você fará login com sua conta (Google ou E-mail/Senha) e aprovará os escopos `mcp:read` / `mcp:write`.
4. Pronto! Pergunte no chat: *"Como está meu dia no Nexus Focus?"*.

### 6.2. ChatGPT (Modo Desenvolvedor / Conectores Customizados MCP)
1. No ChatGPT Web, acesse **Settings > Connectors (ou Apps & Connectors) > Advanced / Developer Mode** e clique em **Create / Add custom MCP server**.
2. Preencha:
   - **Name:** `Nexus Focus`
   - **Description:** `Gerencia tarefas, projetos, agenda e finanças pessoais no Nexus Focus.`
   - **MCP Server URL:** `https://nexus-focus-mcp.onrender.com/mcp`
   - **Authentication:** Selecione **OAuth** (deixe Client ID/Secret em branco para registro dinâmico automático via DCR).
3. Conclua o login na janela do Nexus Focus e ative o conector na conversa.

### 6.3. Cursor (`~/.cursor/mcp.json` ou `.cursor/mcp.json`)

**Opção A — Conectando ao servidor remoto (Recomendado para uso diário):**
```json
{
  "mcpServers": {
    "nexus-focus": {
      "url": "https://nexus-focus-mcp.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <SEU_TOKEN_NFMCP>"
      }
    }
  }
}
```

**Opção B — Rodando localmente via `stdio` (Durante desenvolvimento):**
```json
{
  "mcpServers": {
    "nexus-focus-local": {
      "command": "node",
      "args": [
        "C:/caminho/completo/para/Focus/mcp-server/dist/index.js",
        "--stdio"
      ],
      "env": {
        "FIREBASE_PROJECT_ID": "planner-com-ia-assistant",
        "FIREBASE_SERVICE_ACCOUNT_KEY": "{...json-da-service-account...}",
        "NEXUS_MCP_TOKEN": "<SEU_TOKEN_NFMCP>"
      }
    }
  }
}
```

### 6.4. VS Code / GitHub Copilot (`.vscode/mcp.json`)

Crie ou edite `.vscode/mcp.json` usando `inputs` para nunca salvar o token em texto puro no arquivo:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "nexus-mcp-token",
      "description": "Token Pessoal do Nexus Focus (nfmcp_...)",
      "password": true
    }
  ],
  "servers": {
    "nexus-focus": {
      "type": "http",
      "url": "https://nexus-focus-mcp.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer ${input:nexus-mcp-token}"
      }
    }
  }
}
```

---

## 7. O Que Ficou de Fora & Riscos Conhecidos

### O que ficou de fora nesta versão (v1.0)
- **Upload binário direto de arquivos Excel/CSV ou imagens de comprovantes via MCP:** Clientes como Claude e ChatGPT já leem planilhas `.xlsx`/`.csv` e fotos de recibos nativamente na janela do chat; basta anexar a planilha/foto na sua IA e pedir para ela registrar os lançamentos no Nexus Focus via `create_transaction`!
- **Controle em tempo real do cronômetro Pomodoro ativo no navegador:** O timer ativo roda offline-first no `localStorage` do dispositivo (`FocusPage.tsx`); o MCP lê o histórico consolidado de sessões concluídas (`focus_sessions`) no resumo do dia/semana, mas não dá play/pause remoto no navegador aberto.
- **Notas rápidas (`nexus_quick_notes`) e avisos diários da agenda (`nexus_calendar_daily_notes`):** Permanecem apenas no armazenamento local do navegador por ora (diferente de Projetos, que agora sincronizam com o Firestore na branch `feat/mcp-server`).
- **Remoção das rotas antigas de Gemini em `server.ts`:** Mantidas intactas por segurança para não interromper o bot do WhatsApp nem os Atalhos da Siri enquanto você valida o fluxo MCP.

### Riscos conhecidos e cuidados operacionais
1. **Cold Start no Render Free (~30–50s):** Se você já possui o backend principal (`nexus-focus`) no plano Free da mesma conta Render, lembre-se de que a Render soma as horas de todos os Web Services gratuitos (limite de **750h/mês** por workspace). Dois serviços Free acordados 24/7 consumiriam ~1.440h/mês; portanto, deixe o `nexus-focus-mcp` hibernar naturalmente por inatividade (sem pinger 24/7) se compartilhar a mesma cota gratuita.
2. **Domínio autorizado no Firebase Auth para Login Google no OAuth:** Para que o botão *"Entrar com Google"* dentro de `https://<seu-mcp>.onrender.com/oauth/authorize` funcione sem erro `auth/unauthorized-domain`, adicione o domínio `<seu-mcp>.onrender.com` em **Firebase Console > Authentication > Settings > Authorized domains** (o login por E-mail/Senha já funciona imediatamente).
3. **Leitura de coleções por usuário sem paginação por cursor Firestore:** As tools limitam o retorno entre 50 e 250 itens e filtram em memória para evitar exigir criação manual de dezenas de índices compostos no Firestore. Para contas com mais de ~5.000 transações históricas, recomenda-se futuramente adicionar índice composto `(date DESC)` e filtro `.where("date", ">=", startDate)` direto na query.
