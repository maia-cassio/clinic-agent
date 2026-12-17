import { useEffect, useRef, useState, type FormEvent } from 'react';

type Message = { from: 'patient' | 'clinic'; text: string; at: string };

const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/**
 * Development stand-in for WhatsApp: you play the patient on a given number, and the agent answers exactly as it
 * would through the Evolution API. Also triggers the D-1 reminder run on demand.
 */
export function Simulator({ embed = false }: { embed?: boolean }) {
  const [phone, setPhone] = useState('(11) 90000-0001');
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const bottom = useRef<HTMLLIElement>(null);

  const load = async (p = phone) => {
    const res = await fetch(`/simulator/messages?phone=${encodeURIComponent(p)}`);
    if (res.ok) setMessages((await res.json()).messages);
  };

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 4000); // replies from the reminder run arrive without a request
    return () => clearInterval(timer);
  }, [phone]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    setNotice('');
    setMessages((m) => [...m, { from: 'patient', text, at: new Date().toISOString() }]);
    setBusy(true);
    try {
      const res = await fetch('/simulator/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone, text }),
      });
      if (res.status === 429) setNotice('Limite de mensagens da demonstração atingido. Espere alguns minutos.');
      else if (!res.ok) setNotice('Mensagem não enviada. Confira o número e tente de novo.');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const runReminders = async () => {
    setNotice('Enviando lembretes…');
    const res = await fetch('/simulator/reminders', { method: 'POST' });
    if (!res.ok) return setNotice('Não foi possível enviar os lembretes. A API da clínica está rodando?');
    const { sent } = (await res.json()) as { sent: number };
    setNotice(
      sent === 0
        ? 'Nenhum lembrete pendente para amanhã.'
        : `${sent} ${sent === 1 ? 'lembrete enviado' : 'lembretes enviados'}. Troque o número para ver a conversa de cada paciente.`,
    );
    await load();
  };

  return (
    <div className="mx-auto grid h-full max-w-[64rem] gap-6 px-5 py-6 md:grid-cols-[18rem_1fr]">
      <aside className="flex flex-col gap-5">
        <div>
          <h1 className="text-lg font-bold">Simulador de WhatsApp</h1>
          <p className="mt-1 text-sm text-slate">
            Você faz o papel do paciente. O agente responde como responderia pelo WhatsApp: já sabe o seu número e pede SIM
            antes de mudar a agenda.
          </p>
        </div>

        <div>
          <label htmlFor="phone" className="text-sm font-bold">
            Número do paciente
          </label>
          <input
            id="phone"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            className="mt-1 w-full rounded-lg border border-mist bg-white px-3 py-2 tabular-nums outline-none focus-visible:border-ink focus-visible:ring-2 focus-visible:ring-ink/20"
          />
          <p className="mt-1 text-xs text-slate">Pacientes de teste: (11) 90000-0001 a (11) 90000-0020.</p>
        </div>

        <div>
          <button
            type="button"
            onClick={runReminders}
            className="w-full rounded-full bg-sun px-4 py-2.5 font-bold text-ink focus-visible:ring-2 focus-visible:ring-ink focus-visible:outline-none"
          >
            Enviar lembretes de amanhã
          </button>
          <p className="mt-1 text-xs text-slate">Todo dia às 09:00 isso roda sozinho. O botão adianta a rodada de hoje.</p>
        </div>

        {notice && (
          <p role="status" className="border-l-4 border-sun bg-white px-3 py-2 text-sm">
            {notice}
          </p>
        )}

        {!embed && (
          <a href="/" className="mt-auto text-sm text-slate underline underline-offset-4 hover:text-ink">
            Voltar ao chat web
          </a>
        )}
      </aside>

      <section aria-label={`Conversa com ${phone}`} className="flex min-h-0 flex-col rounded-2xl border border-mist bg-white">
        <header className="border-b border-mist px-5 py-3">
          <p className="font-bold">Clínica Horizonte</p>
          <p className="text-sm text-slate tabular-nums">conversando com {phone}</p>
        </header>
        <ol className="flex flex-1 flex-col gap-3 overflow-y-auto bg-paper px-4 py-5" aria-live="polite">
          {messages.length === 0 && <li className="text-center text-sm text-slate">Nenhuma mensagem ainda com este número.</li>}
          {messages.map((m, i) => (
            <li key={i} className={m.from === 'patient' ? 'flex justify-end' : 'flex'}>
              <p
                className={`max-w-[80%] rounded-2xl px-4 py-2.5 whitespace-pre-line ${
                  m.from === 'patient' ? 'rounded-br-sm bg-ink text-white' : 'rounded-bl-sm border border-mist bg-white'
                }`}
              >
                {m.text}
                <span className={`mt-1 block text-right text-xs ${m.from === 'patient' ? 'text-white/70' : 'text-slate'}`}>
                  {time(m.at)}
                </span>
              </p>
            </li>
          ))}
          {busy && (
            <li className="flex items-center gap-2 text-sm text-slate">
              <span className="pulse-dot inline-block size-2 rounded-full bg-sun" aria-hidden /> digitando…
            </li>
          )}
          <li ref={bottom} aria-hidden />
        </ol>
        <form onSubmit={send} className="flex gap-2 border-t border-mist p-3">
          <label htmlFor="sim-message" className="sr-only">
            Mensagem do paciente
          </label>
          <input
            id="sim-message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Escreva como paciente"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-full border border-mist bg-white px-4 py-2.5 outline-none focus-visible:border-ink focus-visible:ring-2 focus-visible:ring-ink/20"
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            className="rounded-full bg-ink px-5 py-2.5 font-bold text-white focus-visible:ring-2 focus-visible:ring-sun focus-visible:outline-none disabled:opacity-40"
          >
            Enviar
          </button>
        </form>
      </section>
    </div>
  );
}
