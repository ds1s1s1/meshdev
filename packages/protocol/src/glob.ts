/**
 * Zero-dependency POSIX-normalized repo path & glob overlap utilities.
 * Rejects path traversal segments (`..`).
 */

export function normalizeRepoPath(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Path must be a string');
  }
  let p = input.trim().replace(/\\/g, '/');
  // Strip Windows drive letter prefix if accidentally passed? Only relative repo paths are expected,
  // but collapse duplicate slashes and strip leading `./` or `/`
  p = p.replace(/\/+/g, '/');
  while (p.startsWith('./')) {
    p = p.slice(2);
  }
  p = p.replace(/^\/+/, '');
  // Remove trailing slash unless empty
  if (p.length > 1 && p.endsWith('/')) {
    p = p.slice(0, -1);
  }
  if (!p) {
    throw new Error('Path cannot be empty');
  }
  const segments = p.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw new Error(`Path traversal is not allowed: "${input}"`);
    }
  }
  return segments.filter((s) => s !== '.').join('/');
}

export function isGlobPattern(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? '\\' + ch : ch;
}

export function globToRegex(rawPattern: string): RegExp {
  const pattern = normalizeRepoPath(rawPattern);
  let regex = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        // Consume any extra consecutive stars
        while (pattern[i + 1] === '*') i++;
        if (pattern[i + 1] === '/') {
          // `**/` matches zero or more directory prefixes
          regex += '(?:.*/)?';
          i += 2;
          continue;
        }
        // Trailing or standalone `**` matches everything including slashes
        regex += '.*';
        i++;
        continue;
      }
      // Single `*` matches anything except `/`
      regex += '[^/]*';
      i++;
      continue;
    }
    if (ch === '?') {
      regex += '[^/]';
      i++;
      continue;
    }
    regex += escapeRegexChar(ch);
    i++;
  }
  regex += '$';
  return new RegExp(regex);
}

export function matchesGlob(rawPattern: string, rawPath: string): boolean {
  const pattern = normalizeRepoPath(rawPattern);
  const target = normalizeRepoPath(rawPath);
  if (globToRegex(pattern).test(target)) {
    return true;
  }
  // If pattern is a plain directory path (no glob chars), match descendants too
  if (!isGlobPattern(pattern) && target.startsWith(pattern + '/')) {
    return true;
  }
  return false;
}

/**
 * Returns the literal static directory prefix before any wildcard character.
 */
function staticPrefixSegments(normalized: string): string[] {
  const segs = normalized.split('/');
  const prefix: string[] = [];
  for (const s of segs) {
    if (isGlobPattern(s)) break;
    prefix.push(s);
  }
  return prefix;
}

/**
 * Tokenize a single glob segment into a small match test against another segment.
 * Used conservatively for glob-vs-glob overlap checks.
 */
function segmentsMayOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (!isGlobPattern(a) && !isGlobPattern(b)) return a === b;
  if (isGlobPattern(a) && !isGlobPattern(b)) {
    return globToRegex(a).test(b);
  }
  if (!isGlobPattern(a) && isGlobPattern(b)) {
    return globToRegex(b).test(a);
  }
  // Both have wildcards: check literal prefix and suffix compatibility
  const aFirstWild = a.search(/[*?]/);
  const bFirstWild = b.search(/[*?]/);
  const aPre = a.slice(0, aFirstWild);
  const bPre = b.slice(0, bFirstWild);
  const minPre = Math.min(aPre.length, bPre.length);
  if (aPre.slice(0, minPre) !== bPre.slice(0, minPre)) {
    return false;
  }
  const aLastWild = Math.max(a.lastIndexOf('*'), a.lastIndexOf('?'));
  const bLastWild = Math.max(b.lastIndexOf('*'), b.lastIndexOf('?'));
  const aSuf = a.slice(aLastWild + 1);
  const bSuf = b.slice(bLastWild + 1);
  const minSuf = Math.min(aSuf.length, bSuf.length);
  if (aSuf.slice(aSuf.length - minSuf) !== bSuf.slice(bSuf.length - minSuf)) {
    return false;
  }
  return true;
}

/**
 * Conservative overlap check between two repo path/glob patterns.
 * Returns true if there could exist a file matched by both `patternA` and `patternB`.
 */
export function pathsOverlap(rawA: string, rawB: string): boolean {
  const a = normalizeRepoPath(rawA);
  const b = normalizeRepoPath(rawB);

  if (a === b) return true;

  // Direct match either way (handles exact file vs glob and dir prefix vs child)
  if (matchesGlob(a, b) || matchesGlob(b, a)) {
    return true;
  }

  // Exact-vs-exact (non-glob): already covered by equality and dir-prefix check above
  if (!isGlobPattern(a) && !isGlobPattern(b)) {
    return false;
  }

  // Disjoint static prefixes mean they can never overlap (unless one starts with wildcard)
  const preA = staticPrefixSegments(a);
  const preB = staticPrefixSegments(b);
  const minPreLen = Math.min(preA.length, preB.length);
  for (let i = 0; i < minPreLen; i++) {
    if (preA[i] !== preB[i]) {
      return false;
    }
  }

  // If either contains `**` and static prefixes are compatible, treat as overlapping
  // when neither has a contradictory trailing literal segment.
  const segsA = a.split('/');
  const segsB = b.split('/');
  const hasDoubleStarA = segsA.includes('**');
  const hasDoubleStarB = segsB.includes('**');

  if (hasDoubleStarA || hasDoubleStarB) {
    // Check leading literal segments before any `**`
    const leadA = segsA.slice(0, hasDoubleStarA ? segsA.indexOf('**') : segsA.length);
    const leadB = segsB.slice(0, hasDoubleStarB ? segsB.indexOf('**') : segsB.length);
    const minLead = Math.min(leadA.length, leadB.length);
    for (let i = 0; i < minLead; i++) {
      if (!segmentsMayOverlap(leadA[i], leadB[i])) {
        return false;
      }
    }
    // Check trailing literal segments after last `**` (if both end with a non-`**` segment)
    const lastA = segsA[segsA.length - 1];
    const lastB = segsB[segsB.length - 1];
    if (lastA !== '**' && lastB !== '**' && !segmentsMayOverlap(lastA, lastB)) {
      return false;
    }
    return true;
  }

  // Neither has `**`: segment counts must match and each segment pair must overlap
  if (segsA.length !== segsB.length) {
    return false;
  }
  for (let i = 0; i < segsA.length; i++) {
    if (!segmentsMayOverlap(segsA[i], segsB[i])) {
      return false;
    }
  }
  return true;
}
