import { describe, expect, it } from "vitest";
import { call, createPublishedEvent, holdSeats } from "./helpers.ts";

describe("smoke", () => {
  it("serves health", async () => {
    const res = await call("/health");
    expect(res.status).toBe(200);
  });

  it("publishes and holds", async () => {
    const { event } = await createPublishedEvent();
    const { hold } = await holdSeats(event.id, ["FLOOR-A-1", "BAL-1-1"]);
    expect(hold.amountCents).toBe(7000);
  });
});
