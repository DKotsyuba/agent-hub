/** Bounded projection helpers shared by the Agent Memory readers: every producer string is cleaned before it leaves the server. */

/** Bounds on projected producer prose. */
export const TEXT_LIMIT = 300;
/** Bound of one displayed source line. */
export const LINE_LIMIT = 200;

/** Drops control characters, URL credentials and excess length from producer prose. */
export function clean(value: string, limit = TEXT_LIMIT): string {
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/(\w+:\/\/)[^\s/@]+@/g, '$1').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
}

/** A source line bounded for display: control characters become spaces and leading indentation is kept. */
export function code(value: string): string {
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trimEnd();
  return flat.length > LINE_LIMIT ? flat.slice(0, LINE_LIMIT - 1) + '…' : flat;
}

/** A nonnegative safe integer, or null for anything else. */
export function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A finite number, or null. */
export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A nonempty string, or null. */
export function str(value: unknown): string | null {
  return typeof value === 'string' && value ? clean(value) : null;
}

/** A plain JSON object, or an empty one. */
export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Multi-line producer prose such as a note body: control characters other than line breaks go, URL credentials go, runs of blank lines collapse. */
export function block(value: string, limit: number): string {
  const flat = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/(\w+:\/\/)[^\s/@]+@/g, '$1')
    .replace(/\n{3,}/g, '\n\n').trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + '…' : flat;
}
