import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from 'ai';
import { useEffect, useRef, useState, type FormEvent } from 'react';

type Part = UIMessage['parts'][number];
type Approve = (response: { id: string; approved: boolean }) => void;

interface Appointment {
  id: number;
  status: 'scheduled' | 'confirmed' | 'rescheduled' | 'canceled' | 'no_show';
  startsAt: string;
  professional: { name: string };
  specialty: string;
  patient: { name: string };
}

const TIME_ZONE = 'America/Sao_Paulo';

const TOOL_ACTIVITY: Record<string, string> = {
  find_available_slots: 'Consultando horários disponíveis',
  search_patient: 'Buscando seu cadastro',
  book_appointment: 'Agendando sua consulta',
  reschedule_appointment: 'Remarcando sua consulta',
  cancel_appointment: 'Cancelando sua consulta',
  confirm_appointment: 'Confirmando sua presença',
};

const TICKET_TITLE: Record<Appointment['status'], string> = {
  scheduled: 'Consulta agendada',
  rescheduled: 'Consulta remarcada',
  confirmed: 'Presença confirmada',
  canceled: 'Consulta cancelada',
  no_show: 'Consulta não realizada',
};

const SUGGESTIONS = ['Quero marcar uma consulta', 'Preciso remarcar minha consulta', 'Quero confirmar minha consulta'];

export function App({ embed = false }: { embed?: boolean }) {
  const { messages, sendMessage, status, error, addToolApprovalResponse } = useChat({
    transport: new DefaultChatTransport({ api: '/chat' }),
    // After the patient answers a confirmation card, continue the turn automatically.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });
  const approve: Approve = (r) => void addToolApprovalResponse(r);
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const busy = status === 'submitted' || status === 'streaming';

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, status]);

  const send = (text: string) => {
    if (!text.trim() || busy) return;
    void sendMessage({ text: text.trim() });
    setInput('');
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  // Between the stream starting and the first words (or between a tool result and the next reply) the screen would
  // otherwise look idle for many seconds on a slow model.
  const lastPart = messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.parts.at(-1) : undefined;
  const showingSomething =
    (lastPart?.type === 'text' && lastPart.text.trim() !== '') ||
    (lastPart?.type === 'dynamic-tool' && ['input-streaming', 'input-available', 'approval-requested'].includes(lastPart.state));
  const thinking = status === 'submitted' || (status === 'streaming' && !showingSomething);

  return (
    <div className="mx-auto flex h-full max-w-[40rem] flex-col">
      <header className={`flex items-center gap-3 border-b border-mist px-5 py-4 ${embed ? 'hidden' : ''}`}>
        <HorizonMark />
        <div>
          <h1 className="text-lg leading-tight font-bold">Clínica Horizonte</h1>
          <p className="text-sm text-slate">Assistente de agendamento</p>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto px-5 py-6" aria-live="polite">
        {messages.length === 0 ? (
          <Welcome onPick={send} />
        ) : (
          <ol className="flex flex-col gap-4">
            {messages.map((m) => (
              <li key={m.id} className={m.role === 'user' ? 'flex flex-col items-end' : 'flex flex-col items-start gap-2'}>
                {m.parts.map((part, i) => (
                  <MessagePart key={i} part={part} fromPatient={m.role === 'user'} approve={approve} />
                ))}
              </li>
            ))}
            {thinking && <Activity label="Digitando" />}
          </ol>
        )}
        {error && (
          <p role="alert" className="mt-4 rounded-lg border border-mist bg-white px-4 py-3 text-sm">
            {error.message.includes('daily_limit')
              ? 'Esta demonstração atingiu o limite de mensagens de hoje. Volte amanhã!'
              : error.message.includes('too_many_requests')
                ? 'Muitas mensagens em pouco tempo. Espere alguns minutos e envie de novo.'
                : 'A assistente está indisponível no momento. Envie a mensagem de novo em alguns instantes.'}
          </p>
        )}
        <div ref={endRef} />
      </main>

      <form onSubmit={onSubmit} className="border-t border-mist px-4 pt-3 pb-4">
        <div className="flex gap-2">
          <label htmlFor="message" className="sr-only">
            Sua mensagem
          </label>
          <input
            id="message"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Escreva sua mensagem"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-full border border-mist bg-white px-4 py-3 text-base outline-none focus-visible:border-ink focus-visible:ring-2 focus-visible:ring-ink/20"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="rounded-full bg-ink px-5 py-3 font-bold text-white transition-opacity focus-visible:ring-2 focus-visible:ring-sun focus-visible:outline-none disabled:opacity-40"
          >
            Enviar
          </button>
        </div>
        <p className="mt-2 px-2 text-xs text-slate">
          Demonstração com dados fictícios. Em caso de emergência, ligue 192.
        </p>
      </form>
    </div>
  );
}

function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="pt-6">
      <p className="text-2xl leading-snug font-bold">Olá! Posso marcar, remarcar, cancelar ou confirmar sua consulta.</p>
      <p className="mt-2 text-slate">Para começar, me diga o que precisa. Vou pedir seu telefone e sua data de nascimento para encontrar seu cadastro.</p>
      <p className="mt-4 rounded-lg border-l-4 border-sun bg-white px-4 py-3 text-sm">
        Paciente de teste (dados fictícios): telefone <strong>(11) 90000-0001</strong>, nascimento <strong>01/01/1960</strong>.
        Qualquer outro número vira primeira consulta.
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-full border border-ink/30 bg-white px-4 py-2 text-sm hover:border-ink focus-visible:ring-2 focus-visible:ring-ink/30 focus-visible:outline-none"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function MessagePart({ part, fromPatient, approve }: { part: Part; fromPatient: boolean; approve: Approve }) {
  if (part.type === 'text') {
    if (!part.text.trim()) return null;
    return (
      <p
        className={
          fromPatient
            ? 'max-w-[85%] rounded-2xl rounded-br-sm bg-ink px-4 py-2.5 whitespace-pre-wrap text-white'
            : 'max-w-[85%] rounded-2xl rounded-bl-sm border border-mist bg-white px-4 py-2.5 whitespace-pre-wrap'
        }
      >
        {part.text}
      </p>
    );
  }

  if (part.type === 'tool-transfer_to_human') {
    return part.state === 'output-available' ? (
      <p className="max-w-[85%] border-l-4 border-sun bg-white px-4 py-2.5 text-sm">
        Conversa encaminhada para a equipe da clínica. Alguém vai continuar o atendimento por aqui.
      </p>
    ) : null;
  }

  if (part.type === 'dynamic-tool') {
    if (part.state === 'approval-requested' && !part.approval.isAutomatic) {
      return <Confirmation text={part.approval.requestReason ?? 'Confirmar esta alteração?'} onAnswer={(approved) => approve({ id: part.approval.id, approved })} />;
    }
    if (part.state === 'input-streaming' || part.state === 'input-available') {
      return <Activity label={TOOL_ACTIVITY[part.toolName] ?? 'Consultando a agenda'} />;
    }
    const output = part.state === 'output-available' ? (part.output as { isError?: boolean; structuredContent?: { appointment?: Appointment } }) : undefined;
    if (output && !output.isError && output.structuredContent?.appointment) {
      return <Ticket appointment={output.structuredContent.appointment} />;
    }
  }
  return null;
}

/** Shown before any change to the schedule; nothing is booked, moved or canceled until the patient confirms. */
function Confirmation({ text, onAnswer }: { text: string; onAnswer: (approved: boolean) => void }) {
  return (
    <div role="group" aria-label="Confirmação" className="w-full max-w-sm rounded-xl border-2 border-ink bg-white px-4 py-3">
      <p className="font-bold">Confere os dados?</p>
      <p className="mt-1">{text}</p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => onAnswer(true)}
          className="rounded-full bg-ink px-5 py-2 font-bold text-white focus-visible:ring-2 focus-visible:ring-sun focus-visible:outline-none"
        >
          Confirmar
        </button>
        <button
          type="button"
          onClick={() => onAnswer(false)}
          className="rounded-full border border-ink/30 px-5 py-2 hover:border-ink focus-visible:ring-2 focus-visible:ring-ink/30 focus-visible:outline-none"
        >
          Voltar
        </button>
      </div>
    </div>
  );
}

function Activity({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-slate">
      <span className="pulse-dot inline-block size-2 rounded-full bg-sun" aria-hidden />
      {label}…
    </p>
  );
}

/** The appointment as a tear-off ticket: the one bold element of the interface. */
function Ticket({ appointment: a }: { appointment: Appointment }) {
  const start = new Date(a.startsAt);
  const part = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, ...opts }).format(start);
  const canceled = a.status === 'canceled';

  return (
    <article
      className={`flex w-full max-w-sm overflow-hidden rounded-xl border border-ink/15 bg-white ${canceled ? 'opacity-70' : ''}`}
      aria-label={`${TICKET_TITLE[a.status]}: ${part({ dateStyle: 'full' })} às ${part({ timeStyle: 'short' })}`}
    >
      <div className="flex-1 px-4 py-3">
        <p className="text-sm font-bold text-slate">{TICKET_TITLE[a.status]}</p>
        <p className={`mt-1 text-2xl leading-tight font-bold ${canceled ? 'line-through' : ''}`}>
          {part({ weekday: 'short', day: '2-digit', month: 'short' })}
        </p>
        <p className="text-sm">
          {a.professional.name}, {a.specialty}
        </p>
        <p className="text-sm text-slate">{a.patient.name}</p>
      </div>
      <div className="perforation w-3 shrink-0 bg-sun" aria-hidden />
      <div className={`flex w-24 shrink-0 flex-col items-center justify-center ${canceled ? 'bg-mist' : 'bg-sun'}`}>
        <span className="text-3xl leading-none font-bold tabular-nums">{part({ hour: '2-digit', minute: '2-digit' })}</span>
      </div>
    </article>
  );
}

function HorizonMark() {
  return (
    <svg viewBox="0 0 40 40" className="size-10 shrink-0" aria-hidden>
      <rect width="40" height="40" rx="10" fill="var(--color-ink)" />
      <circle cx="20" cy="24" r="8" fill="var(--color-sun)" />
      <rect x="6" y="24" width="28" height="10" fill="var(--color-ink)" />
      <rect x="9" y="24" width="22" height="2" rx="1" fill="var(--color-paper)" />
    </svg>
  );
}
