import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
  expandLayout,
  layoutCapacity,
  parseSeatId,
  seatLabel,
  singleSeatGaps,
  VenueLayoutSchema,
} from "../src/layout.ts";

const layout = {
  sections: [
    {
      id: "ORCH",
      name: "Orchestra",
      rows: [
        { label: "A", seats: 3 },
        { label: "B", seats: 2 },
      ],
    },
    { id: "BAL", name: "Balcony", rows: [{ label: "1", seats: 4 }] },
  ],
};

describe("venue layout", () => {
  it("expands every seat in order", () => {
    const seats = expandLayout(layout);
    expect(seats.map((s) => s.seatId)).toEqual([
      "ORCH-A-1",
      "ORCH-A-2",
      "ORCH-A-3",
      "ORCH-B-1",
      "ORCH-B-2",
      "BAL-1-1",
      "BAL-1-2",
      "BAL-1-3",
      "BAL-1-4",
    ]);
    expect(layoutCapacity(layout)).toBe(9);
  });

  it("parses seat ids and rejects malformed ones", () => {
    expect(parseSeatId("ORCH-A-12")).toEqual({ section: "ORCH", row: "A", number: 12 });
    for (const bad of ["orch-A-1", "ORCH-A-0", "ORCH-A", "ORCH-A-1-2", "ORCH--1", "ORCH-A-1000"]) {
      expect(parseSeatId(bad)).toBeNull();
    }
  });

  it("labels seats with section names when the layout is known", () => {
    expect(seatLabel("BAL-1-3", layout)).toBe("Balcony, Row 1, Seat 3");
    expect(seatLabel("BAL-1-3")).toBe("BAL, Row 1, Seat 3");
    expect(seatLabel("nonsense")).toBe("nonsense");
  });

  it("rejects duplicate sections and rows", () => {
    const dupSection = { sections: [layout.sections[0], layout.sections[0]] };
    expect(v.safeParse(VenueLayoutSchema, dupSection).success).toBe(false);
    const dupRow = {
      sections: [
        {
          id: "X",
          name: "X",
          rows: [
            { label: "A", seats: 1 },
            { label: "A", seats: 2 },
          ],
        },
      ],
    };
    expect(v.safeParse(VenueLayoutSchema, dupRow).success).toBe(false);
    expect(v.safeParse(VenueLayoutSchema, layout).success).toBe(true);
  });

  it("rejects venues over the capacity limit", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ label: `R${i}`, seats: 200 }));
    const huge = {
      sections: [
        { id: "A", name: "A", rows },
        { id: "B", name: "B", rows },
      ],
    };
    const result = v.safeParse(VenueLayoutSchema, huge);
    expect(result.success).toBe(false);
  });
});

describe("singleSeatGaps", () => {
  it("flags a lone seat left between the selection and a taken seat", () => {
    expect(singleSeatGaps(6, new Set([1]), new Set([3, 4]))).toEqual([2]);
  });

  it("flags a lone seat at the row edge", () => {
    expect(singleSeatGaps(5, new Set(), new Set([2, 3]))).toEqual([1]);
  });

  it("ignores gaps that already existed", () => {
    expect(singleSeatGaps(5, new Set([1, 3]), new Set([5]))).toEqual([4]);
    expect(singleSeatGaps(5, new Set([1, 3]), new Set())).toEqual([]);
  });

  it("returns nothing for contiguous selections", () => {
    expect(singleSeatGaps(6, new Set(), new Set([1, 2, 3]))).toEqual([]);
  });
});
