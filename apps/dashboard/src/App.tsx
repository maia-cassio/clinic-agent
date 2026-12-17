import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';

const TZ = 'America/Sao_Paulo';
const KEY = 'clinic-dashboard-password';

type Line = { from: 'patient' | 'agent'; text: string; tools: string[] };
type ConversationRow = {
  channel: 'web' | 'whatsapp';
  contact: string;
  updatedAt: string;
  turns: number;
  cost: number | null;
  lines: number;
  lastLine: Line | null;
};
type Summary = {
  conversations: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  costPerConversation: number | null;
  unpriced: number;
  errors: number;
  handoffs: number;
  confirmations: { reminded: number; confirmed: number; rescheduled: number; canceled: number; noAnswer: number; rate: number | null };
};
type Appointment = {
  id: number;
  status: string;
  startsAt: string;
  specialty: string;
  professional: { name: string };
  patient: { name: string };
};
type Detail = { transcript: Line[]; turns: { at: string; cost: number | null; tools: string[]; error: boolean }[] };

const localDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const daysFrom = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
const usd = (v: number | null, digits = 4) => (v === null ? '—' : `US$ ${v.toFixed(digits)}`);
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
const fmt = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString('pt-BR', { timeZone: TZ, ...opts });
const contactLabel = (c: ConversationRow) =>
  c.channel === 'whatsapp' ? `WhatsApp +${c.contact}` : `Chat web ${c.contact.slice(0, 6)}`;

class Unauthorized extends Error {}

function useApi(password: string, onUnauthorized: () => void) {
  return useCallback(
    async <T,>(path: string): Promise<T> => {
      const res = await fetch(`/admin/api${path}`, { headers: { authorization: `Bearer ${password}` } });
      if (res.status === 401) {
        onUnauthorized();
        throw new Unauthorized();
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json() as Promise<T>;
    },
    [password, onUnauthorized],
  );
}

export function App() {
  const [password, setPassword] = useState(() => sessionStorage.getItem(KEY) ?? '');
  const [rejected, setRejected] = useState(false);
  const logout = useCallback(() => {
    sessionStorage.removeItem(KEY);
    setPassword('');
  }, []);
  const unauthorized = useCallback(() => {
    logout();
    setRejected(true);
  }, [logout]);

  if (!password) {
    return (
      <Login
        rejected={rejected}
        onSubmit={(p) => {
          sessionStorage.setItem(KEY, p);
          setRejected(false);
          setPassword(p);
        }}
      />
    );
  }
  return <Dashboard password={password} onLogout={logout} onUnauthorized={unauthorized} />;
}

function Login({ rejected, onSubmit }: { rejected: boolean; onSubmit: (password: string) => void }) {
  const [value, setValue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value) onSubmit(value);
  };
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-lg border border-mist bg-white p-6">
        <h1 className="text-xl font-bold">Painel da recepção</h1>
        <p className="mt-1 text-sm text-slate">Clínica Horizonte. Acesso restrito à equipe.</p>
        <label htmlFor="password" className="mt-5 block text-sm font-bold">
          Senha
        </label>
        <input
          id="password"
          type="password"
          autoFocus
          autoComplete="current-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="mt-1 w-full rounded-md border border-mist px-3 py-2 focus:outline-2 focus:outline-ink"
        />
        {rejected && (
          <p role="alert" className="mt-2 text-sm text-[#b42318]">
            Senha incorreta. Confira o valor de DASHBOARD_PASSWORD.
          </p>
        )}
        <button className="mt-4 w-full rounded-md bg-ink py-2 font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
          Entrar
        </button>
      </form>
    </main>
  );
}

const PERIODS = [
  { days: 1, label: 'Hoje' },
  { days: 7, label: '7 dias' },
  { days: 30, label: '30 dias' },
];

function Dashboard({ password, onLogout, onUnauthorized }: { password: string; onLogout: () => void; onUnauthorized: () => void }) {
  const api = useApi(password, onUnauthorized);
  const [days, setDays] = useState(7);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [agenda, setAgenda] = useState<Appointment[]>([]);
  const [selected, setSelected] = useState<ConversationRow | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const from = daysFrom(-(days - 1));
      const [s, c, a] = await Promise.all([
        api<Summary>(`/summary?from=${from}&to=${daysFrom(0)}`),
        api<{ conversations: ConversationRow[] }>('/conversations'),
        api<{ appointments: Appointment[] }>(`/agenda?from=${daysFrom(0)}&to=${daysFrom(6)}`),
      ]);
      setSummary(s);
      setConversations(c.conversations);
      setAgenda(a.appointments);
      setError('');
    } catch (err) {
      if (!(err instanceof Unauthorized)) setError('Não foi possível carregar os dados. O agente e a API da clínica estão rodando?');
    }
  }, [api, days]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center gap-4">
        <div className="mr-auto">
          <h1 className="text-2xl font-bold">Painel da recepção</h1>
          <p className="text-sm text-slate">Clínica Horizonte · atendimento do agente</p>
        </div>
        <div role="group" aria-label="Período" className="flex rounded-md border border-mist bg-white p-0.5">
          {PERIODS.map((p) => (
            <button
              key={p.days}
              aria-pressed={days === p.days}
              onClick={() => setDays(p.days)}
              className="rounded px-3 py-1 text-sm aria-pressed:bg-ink aria-pressed:font-bold aria-pressed:text-white focus-visible:outline-2 focus-visible:outline-ink"
            >
              {p.label}
            </button>
          ))}
        </div>
        <button onClick={onLogout} className="text-sm text-slate underline underline-offset-2 hover:text-ink">
          Sair
        </button>
      </header>

      {error && (
        <p role="alert" className="mt-4 rounded-md border border-[#f04438] bg-white p-3 text-sm">
          {error}
        </p>
      )}

      {summary && <Figures summary={summary} />}

      <section className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Panel title="Conversas recentes">
          {conversations.length === 0 ? (
            <Empty>Nenhuma conversa ainda. Abra o chat em / ou o simulador em /simulador e fale com o agente.</Empty>
          ) : (
            <ul className="divide-y divide-mist">
              {conversations.map((c) => {
                const active = selected?.channel === c.channel && selected.contact === c.contact;
                return (
                  <li key={`${c.channel}:${c.contact}`}>
                    <button
                      onClick={() => setSelected(c)}
                      aria-current={active}
                      className="w-full px-4 py-3 text-left hover:bg-paper aria-[current=true]:bg-mist/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-bold">{contactLabel(c)}</span>
                        <span className="text-xs text-slate">{fmt(c.updatedAt, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-slate">
                        {c.lastLine ? `${c.lastLine.from === 'agent' ? 'Agente: ' : ''}${c.lastLine.text || c.lastLine.tools.join(', ')}` : '—'}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate">
                        {c.turns} {c.turns === 1 ? 'turno' : 'turnos'} · {usd(c.cost)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title={selected ? contactLabel(selected) : 'Transcrição'}>
          {selected ? <Transcript key={`${selected.channel}:${selected.contact}`} api={api} row={selected} /> : <Empty>Escolha uma conversa para ler o que o paciente e o agente disseram.</Empty>}
        </Panel>
      </section>

      <Agenda appointments={agenda} />
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex max-h-[32rem] flex-col overflow-hidden rounded-lg border border-mist bg-white">
      <h2 className="border-b border-mist px-4 py-3 font-bold">{title}</h2>
      <div className="overflow-y-auto">{children}</div>
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="p-4 text-sm text-slate">{children}</p>;

function Figures({ summary: s }: { summary: Summary }) {
  const costNote =
    s.cost === null
      ? 'Modelo sem preço cadastrado, como o Gemini grátis. Veja LLM_PRICE no README para estimar.'
      : s.unpriced > 0
        ? `${s.unpriced} turnos sem preço ficaram fora da conta.`
        : `Total no período: ${usd(s.cost)} · ${(s.inputTokens + s.outputTokens).toLocaleString('pt-BR')} tokens`;
  return (
    <section aria-label="Resumo do período" className="mt-6 grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Confirmations c={s.confirmations} />
      <dl className="grid grid-cols-2 gap-4">
        <Stat label="Atendimentos" value={s.conversations.toLocaleString('pt-BR')} note={`${s.turns} mensagens respondidas`} />
        <Stat label="Custo por atendimento" value={usd(s.costPerConversation)} note={costNote} />
        <Stat label="Passados para a equipe" value={s.handoffs.toLocaleString('pt-BR')} note="Dúvidas médicas, urgências e pedidos de falar com alguém" />
        <Stat label="Falhas do agente" value={s.errors.toLocaleString('pt-BR')} note="Turnos em que o modelo não respondeu" />
      </dl>
    </section>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-mist bg-white p-4 break-words">
      <dt className="text-sm text-slate">{label}</dt>
      <dd className="mt-1 text-2xl font-bold">{value}</dd>
      <dd className="mt-1 text-xs text-slate">{note}</dd>
    </div>
  );
}

const SEGMENTS = [
  { key: 'confirmed', label: 'Confirmaram', color: 'bg-confirmed' },
  { key: 'rescheduled', label: 'Remarcaram', color: 'bg-rescheduled' },
  { key: 'canceled', label: 'Cancelaram', color: 'bg-canceled' },
  { key: 'noAnswer', label: 'Sem resposta', color: 'bg-unanswered' },
] as const;

/** The D-1 outcome as one segmented bar: the whole is "reminders sent", each part an answer. */
function Confirmations({ c }: { c: Summary['confirmations'] }) {
  return (
    <div className="rounded-lg border border-mist bg-white p-5">
      <h2 className="text-sm text-slate">Confirmação pelo lembrete do dia anterior (lembretes enviados no período)</h2>
      <p className="mt-1 flex items-baseline gap-3">
        <span className="text-5xl font-bold">{pct(c.rate)}</span>
        <span className="text-sm text-slate">
          {c.reminded === 0 ? 'nenhum lembrete enviado no período' : `de ${c.reminded} pacientes lembrados confirmaram presença`}
        </span>
      </p>
      {c.reminded > 0 && (
        <>
          <div className="mt-4 flex h-4 gap-0.5" role="img" aria-label={SEGMENTS.map((s) => `${s.label}: ${c[s.key]}`).join(', ')}>
            {SEGMENTS.filter((s) => c[s.key] > 0).map((s) => (
              <div
                key={s.key}
                title={`${s.label}: ${c[s.key]} (${pct(c[s.key] / c.reminded)})`}
                className={`${s.color} first:rounded-l last:rounded-r`}
                style={{ flexGrow: c[s.key] }}
              />
            ))}
          </div>
          <table className="mt-3 w-full text-sm">
            <caption className="sr-only">Respostas ao lembrete</caption>
            <tbody>
              {SEGMENTS.map((s) => (
                <tr key={s.key}>
                  <th scope="row" className="py-0.5 text-left font-normal">
                    <span className={`mr-2 inline-block size-2.5 rounded-sm ${s.color}`} aria-hidden />
                    {s.label}
                  </th>
                  <td className="text-right font-bold">{c[s.key]}</td>
                  <td className="w-14 text-right text-slate">{pct(c[s.key] / c.reminded)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Transcript({ api, row }: { api: <T>(path: string) => Promise<T>; row: ConversationRow }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  useEffect(() => {
    api<Detail>(`/conversations/${row.channel}/${encodeURIComponent(row.contact)}`).then(setDetail, () => setDetail(null));
  }, [api, row.channel, row.contact, row.updatedAt]);
  if (!detail) return <Empty>Carregando…</Empty>;
  return (
    <ol className="space-y-3 p-4">
      {detail.transcript.map((l, i) => (
        <li key={i} className={l.from === 'patient' ? 'flex justify-end' : ''}>
          <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${l.from === 'patient' ? 'bg-mist/60' : 'border border-mist'}`}>
            <p className="text-xs font-bold text-slate">{l.from === 'patient' ? 'Paciente' : 'Agente'}</p>
            {l.text && <p className="whitespace-pre-wrap">{l.text}</p>}
            {l.tools.length > 0 && <p className="mt-1 text-xs text-slate">Usou: {l.tools.join(', ')}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

const STATUS: Record<string, string> = {
  scheduled: 'Agendada',
  rescheduled: 'Remarcada',
  confirmed: 'Confirmada',
  canceled: 'Cancelada',
  no_show: 'Faltou',
  completed: 'Realizada',
};

function Agenda({ appointments }: { appointments: Appointment[] }) {
  const byDay = new Map<string, Appointment[]>();
  for (const a of appointments) {
    const day = localDate(new Date(a.startsAt));
    byDay.set(day, [...(byDay.get(day) ?? []), a]);
  }
  return (
    <section className="mt-6 rounded-lg border border-mist bg-white">
      <h2 className="border-b border-mist px-4 py-3 font-bold">Agenda dos próximos 7 dias</h2>
      {byDay.size === 0 ? (
        <Empty>Nenhuma consulta marcada nos próximos 7 dias.</Empty>
      ) : (
        <div className="divide-y divide-mist">
          {[...byDay].map(([day, list]) => (
            <div key={day} className="grid gap-2 px-4 py-3 sm:grid-cols-[9rem_1fr]">
              <h3 className="font-bold first-letter:uppercase">{fmt(`${day}T12:00:00Z`, { weekday: 'long', day: '2-digit', month: '2-digit' })}</h3>
              <ul className="space-y-1 text-sm">
                {list.map((a) => (
                  <li key={a.id} className={`flex flex-wrap gap-x-3 ${a.status === 'canceled' ? 'text-slate line-through' : ''}`}>
                    <span className="w-12 font-bold">{fmt(a.startsAt, { hour: '2-digit', minute: '2-digit' })}</span>
                    <span className="min-w-0 flex-1">
                      {a.patient.name} · {a.specialty} com {a.professional.name}
                    </span>
                    <span className={a.status === 'confirmed' ? 'font-bold' : 'text-slate'}>{STATUS[a.status] ?? a.status}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
