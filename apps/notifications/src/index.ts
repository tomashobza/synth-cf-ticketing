import { app } from "./app.ts";
import { DEAD_LETTER_QUEUE, handleBatch, handleDeadLetters } from "./consumer.ts";
import { mailProvider } from "./mail/index.ts";

export default {
  fetch: app.fetch,
  async queue(batch, env, _ctx) {
    if (batch.queue === DEAD_LETTER_QUEUE) {
      await handleDeadLetters(batch, env.DB);
      return;
    }
    await handleBatch(batch, {
      db: env.DB,
      mailer: mailProvider(env),
      from: env.MAIL_FROM,
      publicBaseUrl: env.PUBLIC_BASE_URL,
    });
  },
} satisfies ExportedHandler<Env>;
