import { FakeMailProvider } from "./fake.ts";
import type { MailProvider } from "./provider.ts";

export function mailProvider(env: Env): MailProvider {
  switch (env.MAIL_PROVIDER) {
    case "fake":
      return new FakeMailProvider(env.DB);
    default:
      throw new Error(`unsupported MAIL_PROVIDER: ${String(env.MAIL_PROVIDER)}`);
  }
}
