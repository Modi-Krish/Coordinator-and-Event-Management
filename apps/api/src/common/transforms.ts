import { Transform } from 'class-transformer';

/** Removes control characters except tab / newline / carriage return. */
export function stripControlChars(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) out += ch;
  }
  return out;
}

/**
 * Free text: strips control characters and surrounding whitespace.
 * `blankToUndefined` lets optional fields be sent as '' (the web forms do).
 * Non-strings are passed through untouched so the validators can reject them.
 */
export function CleanText(options: { blankToUndefined?: boolean } = {}) {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const cleaned = stripControlChars(value).trim();
    return options.blankToUndefined && cleaned === '' ? undefined : cleaned;
  });
}

/** Optional identifiers / enums / dates sent as '' by forms become "absent". */
export function BlankToUndefined() {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  );
}

/** Emails: trimmed and lower-cased so duplicates cannot differ by case. */
export function Lowercase() {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );
}

/** Upper-cases every string of an array (designations are stored upper-case). */
export function UppercaseEach() {
  return Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v))
      : value,
  );
}

/** Upper-cases a single string (enum-like inputs such as call types). */
export function Uppercase() {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  );
}
