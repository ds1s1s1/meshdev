/**
 * Zero-dependency POSIX-normalized repo path & glob overlap utilities.
 * Rejects path traversal segments (`..`).
 */

export function normalizeRepoPath(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Path must be a string');
  }
  if (input.includes('\0')) {
    throw new Error('Path cannot contain null bytes');
  }
  if (input.length > 256) {
    throw new Error('Path exceeds maximum length (256)');
  }
  const trimmed = input.trim();
  if (/^[A-Za-z]:/.test(trimmed)) {
    throw new Error(`Absolute Windows drive path is not allowed: "${input}"`);
  }
  if (/^(?:\\\\|\/\/|\/\\|\\\/)/.test(trimmed)) {
    throw new Error(`UNC or device path is not allowed: "${input}"`);
  }
  let p = trimmed.replace(/\\/g, '/');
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
  const normalized = segments.filter((s) => s !== '.').join('/');
  if (!normalized) {
    throw new Error('Path cannot be empty');
  }
  return normalized;
}

export function isGlobPattern(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? '\\' + ch : ch;
}

type GlobToken =
  | { kind: 'lit'; ch: string }
  | { kind: 'qmark' }
  | { kind: 'star' }
  | { kind: 'globstar' }
  | { kind: 'globstar_slash' };

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        while (pattern[i + 1] === '*') i++;
        if (pattern[i + 1] === '/') {
          tokens.push({ kind: 'globstar_slash' });
          i += 2;
          continue;
        }
        tokens.push({ kind: 'globstar' });
        i++;
        continue;
      }
      tokens.push({ kind: 'star' });
      i++;
      continue;
    }
    if (ch === '?') {
      tokens.push({ kind: 'qmark' });
      i++;
      continue;
    }
    tokens.push({ kind: 'lit', ch });
    i++;
  }
  return tokens;
}

/**
 * Linear-time O(m*n) DP glob matcher with zero regex backtracking (immune to ReDoS).
 */
function matchGlobLinear(rawPattern: string, rawTarget: string, caseInsensitive = true): boolean {
  const pattern = caseInsensitive ? rawPattern.toLowerCase() : rawPattern;
  const target = caseInsensitive ? rawTarget.toLowerCase() : rawTarget;
  const tokens = tokenizeGlob(pattern);
  const n = target.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (const tok of tokens) {
    curr.fill(0);
    if (tok.kind === 'globstar') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = true;
        curr[j] = seen ? 1 : 0;
      }
    } else if (tok.kind === 'globstar_slash') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        curr[j] = prev[j] || (seen && j > 0 && target[j - 1] === '/') ? 1 : 0;
        if (prev[j]) seen = true;
      }
    } else if (tok.kind === 'star') {
      curr[0] = prev[0];
      for (let j = 1; j <= n; j++) {
        curr[j] = prev[j] || (curr[j - 1] && target[j - 1] !== '/') ? 1 : 0;
      }
    } else if (tok.kind === 'qmark') {
      for (let j = 1; j <= n; j++) {
        curr[j] = prev[j - 1] && target[j - 1] !== '/' ? 1 : 0;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        curr[j] = prev[j - 1] && target[j - 1] === tok.ch ? 1 : 0;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n] === 1;
}

export function globToRegex(rawPattern: string, caseInsensitive = true): RegExp {
  const pattern = normalizeRepoPath(rawPattern);
  let starGroupsInSeg = 0;
  let regex = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '/') {
      starGroupsInSeg = 0;
      regex += '/';
      i++;
      continue;
    }
    if (ch === '*') {
      starGroupsInSeg++;
      if (starGroupsInSeg > 3) {
        throw new Error(`Glob pattern has too many wildcards in one segment: "${rawPattern}"`);
      }
      if (pattern[i + 1] === '*') {
        // Consume any extra consecutive stars
        while (pattern[i + 1] === '*') i++;
        if (pattern[i + 1] === '/') {
          // `**/` matches zero or more directory prefixes
          starGroupsInSeg = 0;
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
  return new RegExp(regex, caseInsensitive ? 'i' : '');
}

export function matchesGlob(rawPattern: string, rawPath: string, caseInsensitive = true): boolean {
  const pattern = normalizeRepoPath(rawPattern);
  const target = normalizeRepoPath(rawPath);
  if (matchGlobLinear(pattern, target, caseInsensitive)) {
    return true;
  }
  // If pattern is a plain directory path (no glob chars), match descendants too
  if (!isGlobPattern(pattern)) {
    const pCmp = caseInsensitive ? pattern.toLowerCase() : pattern;
    const tCmp = caseInsensitive ? target.toLowerCase() : target;
    if (tCmp.startsWith(pCmp + '/')) return true;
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
function segmentsMayOverlap(a: string, b: string, caseInsensitive = true): boolean {
  if (a === b) return true;
  if (!isGlobPattern(a) && !isGlobPattern(b)) {
    return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
  if (isGlobPattern(a) && !isGlobPattern(b)) {
    return matchGlobLinear(a, b, caseInsensitive);
  }
  if (!isGlobPattern(a) && isGlobPattern(b)) {
    return matchGlobLinear(b, a, caseInsensitive);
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

/** `src` becomes `src/**` when `glob` can match files inside it. A name with a dot is taken for a file. */
function folderContentGlob(plain: string, glob: string): string {
  const segments = plain.split('/');
  if (isGlobPattern(plain) || segments[segments.length - 1].includes('.')) return plain;
  const reachesInside = glob.includes('**') || glob.split('/').length > segments.length;
  return reachesInside ? `${plain}/**` : plain;
}

/**
 * Conservative overlap check between two repo path/glob patterns.
 * Returns true if there could exist a file matched by both `patternA` and `patternB`.
 */
export function pathsOverlap(rawA: string, rawB: string, caseInsensitive = true): boolean {
  const normA = normalizeRepoPath(rawA);
  const normB = normalizeRepoPath(rawB);
  let a = caseInsensitive ? normA.toLowerCase() : normA;
  let b = caseInsensitive ? normB.toLowerCase() : normB;

  if (a === b) return true;

  // Direct match either way (handles exact file vs glob and dir prefix vs child)
  if (matchesGlob(a, b, caseInsensitive) || matchesGlob(b, a, caseInsensitive)) {
    return true;
  }

  // Exact-vs-exact (non-glob): already covered by equality and dir-prefix check above
  if (!isGlobPattern(a) && !isGlobPattern(b)) {
    return false;
  }

  // A folder covers everything below it, so compare its content with a glob that can reach that deep.
  a = folderContentGlob(a, b);
  b = folderContentGlob(b, a);

  // Disjoint static prefixes mean they can never overlap (unless one starts with wildcard)
  const preA = staticPrefixSegments(a);
  const preB = staticPrefixSegments(b);
  const minPreLen = Math.min(preA.length, preB.length);
  for (let i = 0; i < minPreLen; i++) {
    if (preA[i] !== preB[i]) {
      return false;
    }
  }

  // If either contains `**` (even inside a segment like `a**`) and static prefixes are compatible,
  // treat as overlapping when leading/trailing literal segments don't contradict.
  const segsA = a.split('/');
  const segsB = b.split('/');
  const idxDoubleA = segsA.findIndex((s) => s.includes('**'));
  const idxDoubleB = segsB.findIndex((s) => s.includes('**'));
  const hasDoubleStarA = idxDoubleA >= 0;
  const hasDoubleStarB = idxDoubleB >= 0;

  if (hasDoubleStarA || hasDoubleStarB) {
    const leadA = segsA.slice(0, hasDoubleStarA ? idxDoubleA : segsA.length);
    const leadB = segsB.slice(0, hasDoubleStarB ? idxDoubleB : segsB.length);
    const minLead = Math.min(leadA.length, leadB.length);
    for (let i = 0; i < minLead; i++) {
      if (!segmentsMayOverlap(leadA[i], leadB[i], caseInsensitive)) {
        return false;
      }
    }
    const lastA = segsA[segsA.length - 1];
    const lastB = segsB[segsB.length - 1];
    if (!lastA.includes('**') && !lastB.includes('**') && !segmentsMayOverlap(lastA, lastB, caseInsensitive)) {
      return false;
    }
    return true;
  }

  // Neither has `**`: segment counts must match and each segment pair must overlap
  if (segsA.length !== segsB.length) {
    return false;
  }
  for (let i = 0; i < segsA.length; i++) {
    if (!segmentsMayOverlap(segsA[i], segsB[i], caseInsensitive)) {
      return false;
    }
  }
  return true;
}
