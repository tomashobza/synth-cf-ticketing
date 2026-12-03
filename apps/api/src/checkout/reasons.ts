/**
 * Step error messages are `<reason>` or `<reason>: <detail>`; the prefix is what we store on the order.
 * The Workflows runtime may re-wrap errors as "NonRetryableError: <message>", so class prefixes are stripped.
 */
export function reasonOf(error: unknown, fallback: string): string {
  const message = (error instanceof Error ? error.message : String(error)).replace(
    /^(?:\w*Error: )+/,
    "",
  );
  const match = /^([a-z0-9_]+(?::[a-z0-9_]+)?)/.exec(message);
  return match?.[1] ?? fallback;
}
