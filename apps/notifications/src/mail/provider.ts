export interface OutgoingEmail {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  /** Providers dedupe on this so a redelivered queue message can't send twice. */
  idempotencyKey: string;
}

export type SendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; retryable: boolean; code: string; message: string };

export interface MailProvider {
  send(email: OutgoingEmail): Promise<SendResult>;
}
