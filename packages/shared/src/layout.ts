import * as v from "valibot";

export const MAX_SEATS_PER_ROW = 200;
export const MAX_VENUE_CAPACITY = 20_000;

const SectionIdSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Z0-9]{1,8}$/, "section id must be 1-8 of A-Z0-9"),
);
const RowLabelSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Z0-9]{1,4}$/, "row label must be 1-4 of A-Z0-9"),
);

export const RowSchema = v.object({
  label: RowLabelSchema,
  seats: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_SEATS_PER_ROW)),
});

export const SectionSchema = v.pipe(
  v.object({
    id: SectionIdSchema,
    name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60)),
    rows: v.pipe(v.array(RowSchema), v.minLength(1), v.maxLength(100)),
  }),
  v.check(
    (s) => new Set(s.rows.map((r) => r.label)).size === s.rows.length,
    "row labels must be unique within a section",
  ),
);

export const VenueLayoutSchema = v.pipe(
  v.object({ sections: v.pipe(v.array(SectionSchema), v.minLength(1), v.maxLength(50)) }),
  v.check(
    (l) => new Set(l.sections.map((s) => s.id)).size === l.sections.length,
    "section ids must be unique",
  ),
  v.check(
    (l) => layoutCapacity(l) <= MAX_VENUE_CAPACITY,
    `venue capacity must not exceed ${MAX_VENUE_CAPACITY}`,
  ),
);

export type VenueLayout = v.InferOutput<typeof VenueLayoutSchema>;
export type Section = VenueLayout["sections"][number];

export interface SeatDefinition {
  seatId: string;
  section: string;
  row: string;
  number: number;
}

export function layoutCapacity(layout: {
  sections: readonly { rows: readonly { seats: number }[] }[];
}): number {
  let total = 0;
  for (const section of layout.sections) for (const row of section.rows) total += row.seats;
  return total;
}

export function seatId(section: string, row: string, number: number): string {
  return `${section}-${row}-${number}`;
}

export function parseSeatId(id: string): Omit<SeatDefinition, "seatId"> | null {
  const match = /^([A-Z0-9]{1,8})-([A-Z0-9]{1,4})-([1-9][0-9]{0,2})$/.exec(id);
  if (!match) return null;
  return { section: match[1] as string, row: match[2] as string, number: Number(match[3]) };
}

export function expandLayout(layout: VenueLayout): SeatDefinition[] {
  const seats: SeatDefinition[] = [];
  for (const section of layout.sections) {
    for (const row of section.rows) {
      for (let n = 1; n <= row.seats; n++) {
        seats.push({
          seatId: seatId(section.id, row.label, n),
          section: section.id,
          row: row.label,
          number: n,
        });
      }
    }
  }
  return seats;
}

export function seatLabel(id: string, layout?: VenueLayout): string {
  const parsed = parseSeatId(id);
  if (!parsed) return id;
  const sectionName = layout?.sections.find((s) => s.id === parsed.section)?.name ?? parsed.section;
  return `${sectionName}, Row ${parsed.row}, Seat ${parsed.number}`;
}

/**
 * Seat numbers in `row` that would be left as a lone free seat between two
 * taken seats (or a taken seat and the row edge) if `selected` were taken.
 * Box offices avoid these because single seats rarely sell.
 */
export function singleSeatGaps(
  rowLength: number,
  taken: ReadonlySet<number>,
  selected: ReadonlySet<number>,
): number[] {
  const edge = (n: number) => n < 1 || n > rowLength;
  const loneFree = (occupied: (n: number) => boolean) => {
    const out: number[] = [];
    for (let n = 1; n <= rowLength; n++) {
      if (!occupied(n) && occupied(n - 1) && occupied(n + 1)) out.push(n);
    }
    return out;
  };
  // only report gaps the selection creates, not ones that already existed
  const existing = new Set(loneFree((n) => edge(n) || taken.has(n)));
  return loneFree((n) => edge(n) || taken.has(n) || selected.has(n)).filter(
    (n) => !existing.has(n),
  );
}
