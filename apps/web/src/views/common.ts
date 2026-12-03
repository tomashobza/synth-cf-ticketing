import { type ApiClient, ApiClientError } from "../api.ts";
import { h } from "../dom.ts";
import type { OrderTokenStore } from "../state/order-tokens.ts";

export interface AppContext {
  api: ApiClient;
  orders: OrderTokenStore;
  navigate(hash: string): void;
  now(): number;
  setInterval(fn: () => void, ms: number): () => void;
}

/** A view renders into `root` and returns a cleanup for timers and listeners. */
export type View = (root: HTMLElement, ctx: AppContext) => () => void;

export function loading(label = "Loading…"): HTMLElement {
  return h("p", { class: "loading", role: "status" }, label);
}

export function errorBox(error: unknown): HTMLElement {
  const message = error instanceof ApiClientError ? error.message : "Something went wrong.";
  return h("div", { class: "error", role: "alert" }, message);
}

export function formatDateTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
