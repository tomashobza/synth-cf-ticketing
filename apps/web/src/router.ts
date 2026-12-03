export type Route =
  | { name: "events" }
  | { name: "event"; eventId: string }
  | { name: "checkout"; eventId: string; holdId: string }
  | { name: "order"; orderId: string }
  | { name: "not_found"; path: string };

const ID = "([a-z]{3}_[0-9a-f]{32})";

const PATTERNS: [RegExp, (m: RegExpExecArray) => Route][] = [
  [/^\/?$/, () => ({ name: "events" })],
  [new RegExp(`^/events/${ID}$`), (m) => ({ name: "event", eventId: m[1] as string })],
  [
    new RegExp(`^/checkout/${ID}/${ID}$`),
    (m) => ({ name: "checkout", eventId: m[1] as string, holdId: m[2] as string }),
  ],
  [new RegExp(`^/orders/${ID}$`), (m) => ({ name: "order", orderId: m[1] as string })],
];

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, "").split("?")[0] ?? "";
  for (const [pattern, build] of PATTERNS) {
    const match = pattern.exec(path);
    if (match) return build(match);
  }
  return { name: "not_found", path };
}

export function href(route: Exclude<Route, { name: "not_found" }>): string {
  switch (route.name) {
    case "events":
      return "#/";
    case "event":
      return `#/events/${route.eventId}`;
    case "checkout":
      return `#/checkout/${route.eventId}/${route.holdId}`;
    case "order":
      return `#/orders/${route.orderId}`;
  }
}
