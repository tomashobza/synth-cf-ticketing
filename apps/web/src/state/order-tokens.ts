const KEY = "cf-ticketing:orders";

export interface SavedOrder {
  orderId: string;
  token: string;
  eventName: string;
  savedAt: string;
}

/** Order tokens live only in the buyer's browser; losing them means asking support for access. */
export class OrderTokenStore {
  private readonly storage: Storage;

  constructor(storage: Storage) {
    this.storage = storage;
  }

  all(): SavedOrder[] {
    try {
      const parsed: unknown = JSON.parse(this.storage.getItem(KEY) ?? "[]");
      return Array.isArray(parsed) ? (parsed as SavedOrder[]) : [];
    } catch {
      return [];
    }
  }

  get(orderId: string): SavedOrder | undefined {
    return this.all().find((o) => o.orderId === orderId);
  }

  save(order: Omit<SavedOrder, "savedAt">, now = new Date()): void {
    // keep the 20 most recent orders so storage can't grow without bound
    const rest = this.all().filter((o) => o.orderId !== order.orderId);
    const next = [{ ...order, savedAt: now.toISOString() }, ...rest].slice(0, 20);
    this.storage.setItem(KEY, JSON.stringify(next));
  }
}
