import type { TokenClaims } from "@cf-ticketing/shared";

export interface AppEnv {
  Bindings: Env;
  Variables: {
    requestId: string;
    auth: TokenClaims | null;
  };
}
