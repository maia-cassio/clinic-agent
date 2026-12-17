# CLAUDE.md — clinic-agent

> Contexto do projeto para o Claude Code. Leia este arquivo inteiro antes de qualquer tarefa.

## O que é

Projeto open-source de portfólio do Cassio Maia Novaes (AI Builder — agentes, integrações e automação).
Um **agente de atendimento para clínicas** que agenda, confirma, remarca e cancela consultas por conversa
(web chat → WhatsApp → voz), usando um **MCP server** próprio sobre uma **API de clínica fictícia**.

Objetivo: chamar atenção de recrutadores/contratantes (Brasil, Portugal e remoto). Por isso o repositório
precisa ser fácil de rodar (`docker compose up`), bem testado e bem documentado.

## Decisões já tomadas

- **Sem API real e sem clínica real.** Usamos uma API própria que imita um ERP de clínica, com dados 100% fictícios.
- **Padrão adapter:** o agente depende de uma interface `ScheduleProvider`. A API fictícia é a primeira implementação;
  Google Calendar pode ser a segunda. O README deve explicar como plugar um ERP real.
- **Nada de código, prompts, dados ou nomes de clientes do trabalho do Cassio.** Tudo genérico.
- **LGPD:** só dados fictícios; o README terá a seção "LGPD considerations".
- **Stack:** TypeScript no projeto todo, monorepo com pnpm + Turborepo, Postgres em Docker.
- **Idiomas:** código, identificadores, commits e README em inglês (README também com versão PT-BR).
  O agente conversa com pacientes em português do Brasil.
- **Licença:** MIT.
- **LLM agnóstico de provedor** (Anthropic, OpenAI ou Google via `LLM_PROVIDER`).

## Estrutura alvo

```
clinic-agent/
├── apps/
│   ├── api/          # API da clínica fictícia (REST)
│   ├── agent/        # orquestrador do agente + canais (web chat, WhatsApp, voz)
│   └── dashboard/    # painel React + Tailwind
├── packages/
│   ├── mcp-server/   # MCP server (será publicado no npm)
│   └── evals/        # casos de teste YAML + runner
├── docker-compose.yml
├── .env.example
└── README.md
```

## Domínio (modelo de dados)

- `patients` — nome, telefone, data de nascimento, convênio (fictícios)
- `professionals` — nome, especialidade
- `specialties`
- `insurance_plans` — convênios
- `schedule_slots` — grade de horários por profissional (início, fim, disponível)
- `appointments` — paciente, profissional, horário, status (`scheduled`, `confirmed`, `rescheduled`, `canceled`, `no_show`)

## Ferramentas do MCP server

- `search_patient` — por telefone ou nome, com data de nascimento opcional (obrigatória no chat web)
- `find_available_slots` — por profissional/especialidade e data/período
- `book_appointment`
- `reschedule_appointment`
- `cancel_appointment`
- `confirm_appointment`

## Regras do agente (guardrails)

- Nunca dar orientação médica; oferecer transferência para humano quando for o caso.
- Confirmar dados (paciente, profissional, data e hora) antes de agendar ou alterar.
- Nunca inventar horários: sempre consultar via ferramenta.
- No chat web, identificar o paciente por telefone + data de nascimento; no WhatsApp, só pelo número do remetente.
- No WhatsApp, só uma resposta que seja inteira um "sim" aprova uma alteração.

## Roadmap

- **Marco 1 (semana 1) — ✅ concluído:** monorepo, Postgres no Docker, schema + seed, API com `GET /slots`, MCP server com
  `find_available_slots` testado no Claude Desktop / MCP Inspector.
- **Marco 2 — ✅ concluído:** agente + web chat com fluxo completo de agendamento.
- **Marco 3 — ✅ concluído:** confirmação ativa D-1 (job agendado) + adaptador WhatsApp (Evolution API).
- **Marco 4 — ✅ concluído:** dashboard (conversas, agenda, taxa de confirmação, custo por atendimento), evals no GitHub Actions,
  deploy, README com GIF de demo.
- **v2:** voz, multi-clínica, lembretes de retorno, adapter Google Calendar.

## Convenções

- Testes para toda regra de negócio da API e para cada ferramenta do MCP.
- `.env.example` sempre atualizado; nunca commitar segredos.
- Commits pequenos, no padrão Conventional Commits.
- Ao terminar um marco, atualizar o README e este arquivo (seção Roadmap).
