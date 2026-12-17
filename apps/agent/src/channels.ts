import { phoneKey } from './approval.js';

/** A text message a patient sent. `from` is the phone in digits with the country code (5511...). */
export interface InboundMessage {
  from: string;
  text: string;
}

/** Outbound side of a messaging channel. WhatsApp via Evolution API today; the official Cloud API could be another. */
export interface Channel {
  send(to: string, text: string): Promise<void>;
  /** False when `send` would drop messages to this number (e.g. outside WHATSAPP_ALLOWED_NUMBERS). Default: true. */
  canSend?(to: string): boolean;
}

export interface EvolutionConfig {
  url: string;
  instance: string;
  apiKey: string;
  /**
   * Numbers the agent may message. The seed's fictitious phones could belong to real people, so nothing is sent to a
   * number outside this list.
   */
  allowedNumbers: Set<string>;
}

/** WhatsApp through a self-hosted Evolution API instance (unofficial, Baileys-based). */
export class EvolutionChannel implements Channel {
  constructor(
    private readonly cfg: EvolutionConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  canSend(to: string) {
    return this.cfg.allowedNumbers.has(phoneKey(to));
  }

  async send(to: string, text: string) {
    const number = phoneKey(to);
    if (!this.canSend(number)) {
      console.warn(`[whatsapp] not sending to ${number.slice(0, 4)}…: not in WHATSAPP_ALLOWED_NUMBERS`);
      return;
    }
    const res = await this.fetchFn(`${this.cfg.url}/message/sendText/${encodeURIComponent(this.cfg.instance)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: this.cfg.apiKey },
      body: JSON.stringify({ number, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Evolution sendText failed: HTTP ${res.status}`);
  }

  /**
   * Extracts a patient's text message from an Evolution webhook body; anything else (our own messages, groups,
   * status updates, media) gives null.
   */
  static parseWebhook(body: unknown): InboundMessage | null {
    const b = body as {
      event?: string;
      data?: {
        key?: { remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
        message?: { conversation?: string; extendedTextMessage?: { text?: string } };
      };
    };
    if (b?.event?.toLowerCase().replace('_', '.') !== 'messages.upsert') return null;
    const key = b.data?.key;
    if (!key || key.fromMe) return null;
    const jid = [key.remoteJid, key.remoteJidAlt].find((j) => j?.endsWith('@s.whatsapp.net'));
    const text = (b.data?.message?.conversation ?? b.data?.message?.extendedTextMessage?.text)?.trim();
    if (!jid || !text) return null;
    // shortcut: audio, images and documents are ignored; reply asking for text once the channel sees real use.
    return { from: jid.split('@')[0]!, text: text.slice(0, 2000) };
  }
}

export interface SimulatedMessage {
  from: 'patient' | 'clinic';
  text: string;
  at: string;
}

/** Stand-in for WhatsApp in development and demos: messages live in memory and the /simulador page shows them. */
export class SimulatorChannel implements Channel {
  private readonly threads = new Map<string, SimulatedMessage[]>();

  async send(to: string, text: string) {
    this.push(to, 'clinic', text);
  }

  received(from: string, text: string) {
    this.push(from, 'patient', text);
  }

  thread(phone: string) {
    return this.threads.get(phoneKey(phone)) ?? [];
  }

  private push(phone: string, from: SimulatedMessage['from'], text: string) {
    const key = phoneKey(phone);
    this.threads.set(key, [...this.thread(key), { from, text, at: new Date().toISOString() }]);
  }
}
