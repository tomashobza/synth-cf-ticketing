import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from "@cf-ticketing/shared";
import { ApiError } from "../http/errors.ts";

export interface Cursor {
  createdAt: string;
  id: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export function encodeCursor(cursor: Cursor): string {
  return toBase64Url(utf8(JSON.stringify([cursor.createdAt, cursor.id])));
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  const bytes = fromBase64Url(raw);
  try {
    const parsed: unknown = bytes ? JSON.parse(fromUtf8(bytes)) : null;
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { createdAt: parsed[0], id: parsed[1] };
    }
  } catch {
    // fall through to the error below
  }
  throw new ApiError(400, "invalid_cursor", "cursor is malformed");
}

/** Callers fetch `limit + 1` rows; the extra row only signals that another page exists. */
export function toPage<R extends { created_at: string; id: string }, T>(
  rows: R[],
  limit: number,
  map: (row: R) => T,
): Page<T> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.at(-1);
  return {
    items: pageRows.map(map),
    nextCursor: hasMore && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null,
  };
}
