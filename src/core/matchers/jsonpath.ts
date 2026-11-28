/**
 * Minimal, dependency-free JSON path extractor. Supports dotted segments and
 * bracket accessors:
 *   foo.bar          → { foo: { bar } }
 *   foo.bar[0]       → array index
 *   foo["a.b"]       → quoted key containing a dot
 *   foo['a']         → single-quoted key
 *   $.foo.bar        → optional leading `$` root
 *
 * This is intentionally a practical subset — not the full JSONPath query
 * language (no wildcards, filters, or recursive descent).
 */

export interface PathLookup {
  found: boolean;
  value?: unknown;
}

/** Tokenize a path string into a list of property/index segments. */
export function tokenizePath(path: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const s = path.trim();

  // Optional leading root marker.
  if (s.startsWith('$')) {
    i = 1;
  }

  while (i < s.length) {
    const ch = s[i];
    if (ch === '.') {
      i++;
      continue;
    }
    if (ch === '[') {
      const close = s.indexOf(']', i);
      if (close === -1) {
        throw new Error(`Unterminated '[' in JSON path: ${path}`);
      }
      let inner = s.slice(i + 1, close).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        inner = inner.slice(1, -1);
      }
      tokens.push(inner);
      i = close + 1;
      continue;
    }
    // Bare dotted segment: read until the next '.' or '['.
    let j = i;
    while (j < s.length && s[j] !== '.' && s[j] !== '[') {
      j++;
    }
    const segment = s.slice(i, j);
    if (segment.length > 0) {
      tokens.push(segment);
    }
    i = j;
  }

  return tokens;
}

/** Walk `root` following `path`; report whether the leaf exists and its value. */
export function getPath(root: unknown, path: string): PathLookup {
  const tokens = tokenizePath(path);
  let current: unknown = root;

  for (const token of tokens) {
    if (Array.isArray(current)) {
      // Array index must be a non-negative integer within bounds.
      if (!/^\d+$/.test(token)) {
        return { found: false };
      }
      const idx = Number(token);
      if (idx >= current.length) {
        return { found: false };
      }
      current = current[idx];
      continue;
    }
    if (current !== null && typeof current === 'object') {
      const obj = current as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(obj, token)) {
        return { found: false };
      }
      current = obj[token];
      continue;
    }
    // Cannot descend into a primitive/null.
    return { found: false };
  }

  return { found: true, value: current };
}
