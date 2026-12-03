import { type SeatState, singleSeatGaps, sumCents, type VenueLayout } from "@cf-ticketing/shared";

export interface RowGroup {
  section: string;
  row: string;
  seats: SeatState[];
}

export interface PickerState {
  seats: ReadonlyMap<string, SeatState>;
  selected: readonly string[];
  max: number;
}

export type ToggleError = "unavailable" | "limit";

export function createPicker(seats: SeatState[], max: number): PickerState {
  return { seats: new Map(seats.map((s) => [s.seatId, s])), selected: [], max };
}

export function toggleSeat(
  state: PickerState,
  seatId: string,
): { state: PickerState; error?: ToggleError } {
  if (state.selected.includes(seatId)) {
    return { state: { ...state, selected: state.selected.filter((id) => id !== seatId) } };
  }
  const seat = state.seats.get(seatId);
  if (seat?.status !== "available") return { state, error: "unavailable" };
  if (state.selected.length >= state.max) return { state, error: "limit" };
  return { state: { ...state, selected: [...state.selected, seatId] } };
}

/** Applies fresh availability, dropping selected seats someone else took meanwhile. */
export function refreshSeats(
  state: PickerState,
  seats: SeatState[],
): { state: PickerState; lost: string[] } {
  const map = new Map(seats.map((s) => [s.seatId, s]));
  const lost = state.selected.filter((id) => map.get(id)?.status !== "available");
  return {
    state: { ...state, seats: map, selected: state.selected.filter((id) => !lost.includes(id)) },
    lost,
  };
}

export function selectionTotal(state: PickerState): number {
  return sumCents(state.selected.map((id) => state.seats.get(id)?.priceCents ?? 0));
}

/** Groups seats by row; with a layout, rows follow the venue's order (nearest the stage first). */
export function groupRows(seats: Iterable<SeatState>, layout?: VenueLayout): RowGroup[] {
  const groups = new Map<string, RowGroup>();
  for (const seat of seats) {
    const key = `${seat.section}-${seat.row}`;
    let group = groups.get(key);
    if (!group) {
      group = { section: seat.section, row: seat.row, seats: [] };
      groups.set(key, group);
    }
    group.seats.push(seat);
  }
  for (const group of groups.values()) group.seats.sort((a, b) => a.number - b.number);
  const result = [...groups.values()];
  if (!layout) return result;
  const order = new Map<string, number>();
  for (const section of layout.sections) {
    for (const row of section.rows) order.set(`${section.id}-${row.label}`, order.size);
  }
  const rank = (g: RowGroup) => order.get(`${g.section}-${g.row}`) ?? Number.MAX_SAFE_INTEGER;
  return result.sort((a, b) => rank(a) - rank(b));
}

/** Seat ids that the current selection would strand as single empty seats. */
export function strandedSeats(state: PickerState): string[] {
  const stranded: string[] = [];
  const selected = new Set(state.selected);
  for (const group of groupRows(state.seats.values())) {
    const picked = new Set(group.seats.filter((s) => selected.has(s.seatId)).map((s) => s.number));
    if (picked.size === 0) continue;
    const taken = new Set(group.seats.filter((s) => s.status !== "available").map((s) => s.number));
    const length = Math.max(...group.seats.map((s) => s.number));
    for (const n of singleSeatGaps(length, taken, picked))
      stranded.push(`${group.section}-${group.row}-${n}`);
  }
  return stranded;
}
