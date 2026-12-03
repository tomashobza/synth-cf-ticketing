export const ID_PREFIXES = {
  venue: "ven",
  event: "evt",
  hold: "hld",
  order: "ord",
  ticket: "tkt",
  charge: "ch",
  refund: "re",
  message: "msg",
} as const;

export type IdKind = keyof typeof ID_PREFIXES;

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function isId(kind: IdKind, value: string): boolean {
  return new RegExp(`^${ID_PREFIXES[kind]}_[0-9a-f]{32}$`).test(value);
}
