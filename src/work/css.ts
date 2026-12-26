// CSS a work brings, read as CSS and written out again for den-kit's page. The text
// is tokenized the way a browser does it (CSS Syntax Level 3) and never reaches the
// page itself: `scopedCss` writes a new text from the tokens, and only what it knows.
//
// What the written text holds, however the input was spelled:
// - every string, bracket, function and block is closed, so the `@scope` rule around
//   it cannot be closed from inside and no rule applies outside `root`;
// - a URL only where `url` returned one; every other url() is `none`;
// - only the functions in FUNCTIONS and the at-rules in AT_RULES. The others are left
//   out, which covers everything else that loads a file (image-set(), @import,
//   @font-face) and everything that declares for the whole page (@property);
// - @keyframes names with `prefix` in front, so they cannot replace the page's own.
//   The same names in animations, and in the custom properties an animation reads, follow.
//
// The page limits how far a rule inside `root` can paint (src/screen/PluginWindow.vue).

type NameToken = { t: 'ident' | 'at' | 'str' | 'url' | 'delim'; v: string };
type Token =
  | { t: 'ws' }
  | NameToken
  | { t: 'fn'; v: string }
  | { t: 'hash'; v: string; id: boolean }
  | { t: 'num' | 'pct'; r: string }
  | { t: 'dim'; r: string; unit: string }
  /** One of : ; , ( ) [ ] { } */
  | { t: 'p'; v: string };
type Node =
  | Exclude<Token, { t: 'fn' }>
  | { t: 'fn'; v: string; body: Node[] }
  | { t: 'block'; open: '(' | '[' | '{'; body: Node[] };

/** Blocks and functions nested deeper than this are left out. */
const MAX_DEPTH = 32;
const CLOSER = { '(': ')', '[': ']', '{': '}' } as const;

/** At-rules a work's CSS may use; each one only groups or animates rules inside the scope. */
const AT_RULES = new Set(['media', 'supports', 'container', 'keyframes']);
/** Properties whose value names @keyframes: the shorthands also take the keywords below. */
const ANIMATION = new Map<string, 'names' | 'shorthand'>([
  ['animation', 'shorthand'],
  ['-webkit-animation', 'shorthand'],
  ['animation-name', 'names'],
  ['-webkit-animation-name', 'names'],
]);
/**
 * Keywords of the animation shorthand, by the property each sets. In one animation, the
 * first word that can be a property's keyword is that keyword; the same word again is a name.
 */
const ANIMATION_KEYWORDS = new Map<string, string>();
for (const [property, words] of Object.entries({
  timing: 'linear ease ease-in ease-out ease-in-out step-start step-end',
  iteration: 'infinite',
  direction: 'normal reverse alternate alternate-reverse',
  fill: 'none forwards backwards both',
  state: 'running paused',
}))
  for (const word of words.split(' ')) ANIMATION_KEYWORDS.set(word, property);
const TIMING_FUNCTIONS = new Set(['linear', 'cubic-bezier', 'steps']);
/**
 * How a value names keyframes: `names` (every word is a name), `shorthand` (words by their
 * place), or `loose`, where the place is not known: the value of a custom property that an
 * animation reads through var(), or a var() fallback in a shorthand. There a word that
 * can be a keyword is taken as the keyword.
 */
type Naming = 'names' | 'shorthand' | 'loose';
const VAR_NAMING = { names: 'names', shorthand: 'loose', loose: 'loose' } as const;
/** Functions a work's CSS may use: none of them loads a file. url() is handled apart. */
const FUNCTIONS = new Set(
  [
    'var env attr',
    'calc min max clamp round mod rem sin cos tan asin acos atan atan2 pow sqrt hypot log exp abs sign',
    'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark',
    'linear-gradient radial-gradient conic-gradient',
    'repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient',
    'translate translatex translatey translatez translate3d scale scalex scaley scalez scale3d',
    'rotate rotatex rotatey rotatez rotate3d skew skewx skewy matrix matrix3d perspective',
    'blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia',
    'polygon circle ellipse inset path rect xywh',
    'cubic-bezier steps linear minmax repeat fit-content counter counters',
    'is where not has nth-child nth-last-child nth-of-type nth-last-of-type part state dir lang',
    'selector style',
  ]
    .join(' ')
    .split(' '),
);

// ---- reading --------------------------------------------------------------------------
const isDigit = (c: string) => c >= '0' && c <= '9';
const isHex = (c: string) => /^[0-9a-f]$/i.test(c);
const isSpace = (c: string) => c === ' ' || c === '\n' || c === '\t';
const isNameStart = (c: string) => /^[a-z_]$/i.test(c) || c >= '\u0080';
const isName = (c: string) => isNameStart(c) || isDigit(c) || c === '-';
/** A control character (U+0000 to U+001F, U+007F). */
const isControl = (c: string) => c < ' ' || c === '\x7f';
const isNonPrintable = (c: string) => isControl(c) && c !== '\t' && c !== '\n';

function tokenize(
  source: string,
  span?: (token: Token, start: number, end: number) => void,
): Token[] {
  const s = source.replace(/\r\n?|\f/g, '\n').replaceAll('\0', '\ufffd');
  const out: Token[] = [];
  let i = 0;
  const at = (k: number) => s[k] ?? '';
  const escapeAt = (k: number) => at(k) === '\\' && at(k + 1) !== '\n' && at(k + 1) !== '';
  const identAt = (k: number) =>
    at(k) === '-'
      ? isNameStart(at(k + 1)) || at(k + 1) === '-' || escapeAt(k + 1)
      : isNameStart(at(k)) || escapeAt(k);
  const numberAt = (k: number) => {
    if (at(k) === '+' || at(k) === '-') k++;
    return isDigit(at(k)) || (at(k) === '.' && isDigit(at(k + 1)));
  };
  /** The character an escape stands for; `i` is after the backslash. */
  const escaped = () => {
    if (!isHex(at(i))) return s[i++]!;
    let hex = '';
    while (hex.length < 6 && isHex(at(i))) hex += s[i++];
    if (isSpace(at(i))) i++;
    const code = parseInt(hex, 16);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
      ? '\ufffd'
      : String.fromCodePoint(code);
  };
  const name = () => {
    let v = '';
    for (;;) {
      if (isName(at(i))) v += s[i++];
      else if (escapeAt(i)) {
        i++;
        v += escaped();
      } else return v;
    }
  };
  const number = () => {
    const from = i;
    if (at(i) === '+' || at(i) === '-') i++;
    while (isDigit(at(i))) i++;
    if (at(i) === '.' && isDigit(at(i + 1))) {
      i += 2;
      while (isDigit(at(i))) i++;
    }
    if (/^e$/i.test(at(i))) {
      const sign = at(i + 1) === '+' || at(i + 1) === '-' ? 1 : 0;
      if (isDigit(at(i + 1 + sign))) {
        i += 2 + sign;
        while (isDigit(at(i))) i++;
      }
    }
    return s.slice(from, i);
  };
  /** A quoted string; null when a line ends inside it (the browser drops it too). */
  const string = (quote: string): string | null => {
    let v = '';
    for (;;) {
      const c = at(i);
      if (c === '') return v;
      i++;
      if (c === quote) return v;
      if (c === '\n') {
        i--;
        return null;
      }
      if (c !== '\\') v += c;
      else if (at(i) === '\n') i++;
      else if (at(i) !== '') v += escaped();
    }
  };
  /** An unquoted url( … ); null when it is malformed. `i` is after the bracket. */
  const url = (): string | null => {
    let v = '';
    while (isSpace(at(i))) i++;
    for (;;) {
      const c = at(i);
      if (c === '') return v;
      i++;
      if (c === ')') return v;
      if (isSpace(c)) {
        while (isSpace(at(i))) i++;
        if (at(i) === ')' || at(i) === '') {
          i++;
          return v;
        }
        break;
      }
      if (c === '"' || c === "'" || c === '(' || isNonPrintable(c)) break;
      if (c === '\\') {
        if (!escapeAt(i - 1)) break;
        v += escaped();
      } else v += c;
    }
    // Malformed: skip to its end.
    while (at(i) !== '' && at(i) !== ')') {
      if (escapeAt(i)) {
        i++;
        escaped();
      } else i++;
    }
    i++;
    return null;
  };
  while (i < s.length) {
    const start = i;
    const count = out.length;
    const c = s[i]!;
    if (c === '/' && at(i + 1) === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 2;
    } else if (isSpace(c)) {
      while (isSpace(at(i))) i++;
      out.push({ t: 'ws' });
    } else if (c === '"' || c === "'") {
      i++;
      const v = string(c);
      if (v !== null) out.push({ t: 'str', v });
    } else if (c === '#' && (isName(at(i + 1)) || escapeAt(i + 1))) {
      i++;
      const id = identAt(i);
      out.push({ t: 'hash', v: name(), id });
    } else if (numberAt(i)) {
      const r = number();
      if (identAt(i)) out.push({ t: 'dim', r, unit: name() });
      else if (at(i) === '%') {
        i++;
        out.push({ t: 'pct', r });
      } else out.push({ t: 'num', r });
    } else if (s.startsWith('-->', i)) i += 3;
    else if (identAt(i)) {
      const v = name();
      if (at(i) !== '(') out.push({ t: 'ident', v });
      else {
        i++;
        let k = i;
        while (isSpace(at(k))) k++;
        if (v.toLowerCase() !== 'url' || at(k) === '"' || at(k) === "'") out.push({ t: 'fn', v });
        else {
          const target = url();
          if (target !== null) out.push({ t: 'url', v: target });
        }
      }
    } else if (c === '@' && identAt(i + 1)) {
      i++;
      out.push({ t: 'at', v: name() });
    } else if (s.startsWith('<!--', i)) i += 4;
    else {
      i++;
      // A backslash here escapes nothing.
      if (':;,()[]{}'.includes(c)) out.push({ t: 'p', v: c });
      else if (c !== '\\') out.push({ t: 'delim', v: c });
    }
    if (span && out.length > count) span(out[count]!, start, i);
  }
  return out;
}

/** Tokens as a tree: every bracket and function with its contents. A closer with no opener is left out. */
function parse(tokens: Token[]): Node[] {
  const root: Node[] = [];
  const stack: Array<{ close: string; into: Node[] }> = [{ close: '', into: root }];
  const top = () => stack[stack.length - 1]!;
  const open = (close: string, node: Node & { body: Node[] }) => {
    // Too deep: read, to stay balanced, and left out.
    if (stack.length <= MAX_DEPTH) top().into.push(node);
    stack.push({ close, into: node.body });
  };
  for (const tok of tokens) {
    if (tok.t === 'fn') open(')', { t: 'fn', v: tok.v, body: [] });
    else if (tok.t === 'p' && (tok.v === '(' || tok.v === '[' || tok.v === '{'))
      open(CLOSER[tok.v], { t: 'block', open: tok.v, body: [] });
    else if (tok.t === 'p' && (tok.v === ')' || tok.v === ']' || tok.v === '}')) {
      if (stack.length > 1 && top().close === tok.v) stack.pop();
    } else top().into.push(tok);
  }
  return root;
}

// ---- writing --------------------------------------------------------------------------
const hexEscape = (c: string) => `\\${c.charCodeAt(0).toString(16)} `;
/** A name's characters, escaped where they are not plain name characters; `<` never appears as itself. */
const nameText = (v: string) =>
  v.replace(/[^-_0-9a-z\u0080-\uffff]/gi, c =>
    isControl(c) || c === '<' ? hexEscape(c) : `\\${c}`,
  );
/** An identifier (CSSOM "serialize an identifier"). */
function identText(v: string): string {
  if (v === '-') return '\\-';
  const lead = /^-?[0-9]/.exec(v);
  if (!lead) return nameText(v);
  const k = lead[0].length - 1;
  return v.slice(0, k) + hexEscape(v[k]!) + nameText(v.slice(k + 1));
}
/** A string in double quotes, with nothing that could end it or the style element. */
const stringText = (v: string) =>
  `"${[...v]
    .map(c => (c === '"' || c === '\\' ? `\\${c}` : isControl(c) || c === '<' ? hexEscape(c) : c))
    .join('')}"`;
/** A unit after a number: an `e` that would read as an exponent is escaped. */
const unitText = (unit: string) =>
  /^e[-+]?[0-9]/i.test(unit) ? hexEscape(unit[0]!) + nameText(unit.slice(1)) : identText(unit);

/** What two tokens written next to each other must read back as. */
const reads = (tokens: Token[]) => JSON.stringify(tokens);

class Writer {
  private parts: string[] = [];
  private last = '';
  /** One token's text. A comment keeps it apart from the one before when the two would read as something else. */
  put(text: string) {
    if (this.last === '<' && (text === '/' || text === '!')) this.parts.push(' ');
    else if (
      this.last &&
      reads(tokenize(this.last + text)) !== reads([...tokenize(this.last), ...tokenize(text)])
    )
      this.parts.push('/**/');
    this.parts.push(text);
    this.last = text;
  }
  space() {
    if (this.last) this.parts.push(' ');
    this.last = '';
  }
  text() {
    return this.parts.join('');
  }
}

export interface ScopedCssOptions {
  /** The selector of the element the CSS applies inside. den-kit's own text: it is written as it is. */
  root: string;
  /** Goes in front of every @keyframes name. */
  prefix: string;
  /** The URL to load for the target of a url(), or null for none. */
  url: (target: string) => string | null;
}

/** The first url() target or string of a url( … ) function's contents. */
const urlTarget = (body: Node[]) => {
  const first = body.find(n => n.t !== 'ws');
  return first?.t === 'str' ? first : null;
};
const isCurly = (n: Node | undefined) => n?.t === 'block' && n.open === '{';
const isPunct = (n: Node | undefined, v: string) => n?.t === 'p' && n.v === v;
/** The end of the statement that starts at `from`: the index of its `;` or `{}` block, or the list's length. */
function statementEnd(nodes: Node[], from: number): number {
  let j = from;
  while (j < nodes.length && !isPunct(nodes[j], ';') && !isCurly(nodes[j])) j++;
  return j;
}
/** The name an @keyframes prelude gives. */
function keyframesName(prelude: Node[]): string | null {
  const first = prelude.find(n => n.t !== 'ws');
  return first?.t === 'ident' || first?.t === 'str' ? first.v : null;
}
/** Every @keyframes name the CSS defines. */
function keyframesNames(nodes: Node[], names = new Set<string>()): Set<string> {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.t === 'at' && n.v.toLowerCase() === 'keyframes') {
      const name = keyframesName(nodes.slice(i + 1, statementEnd(nodes, i + 1)));
      if (name !== null) names.add(name);
    } else if (n.t === 'block') keyframesNames(n.body, names);
  }
  return names;
}

/** The custom properties a value reads through var(), at any depth. */
function variablesRead(nodes: Node[], into = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (n.t === 'fn' && n.v.toLowerCase() === 'var') {
      const first = n.body.find(c => c.t !== 'ws');
      if (first?.t === 'ident') into.add(first.v);
    }
    if (n.t === 'fn' || n.t === 'block') variablesRead(n.body, into);
  }
  return into;
}
/** Visit declarations with their values, including those inside nested rules. */
function declarations(tree: Node[], visit: (name: string, value: Node[]) => void) {
  let start = true;
  for (let i = 0; i < tree.length; i++) {
    const n = tree[i]!;
    if (n.t === 'block' && n.open === '{') declarations(n.body, visit);
    if (start && n.t === 'ident') {
      let k = i + 1;
      while (tree[k]?.t === 'ws') k++;
      if (isPunct(tree[k], ':')) {
        const end = statementEnd(tree, k + 1);
        if (!isCurly(tree[end])) visit(n.v, tree.slice(k + 1, end));
      }
    }
    if (n.t !== 'ws') start = isPunct(n, ';') || isCurly(n);
  }
}

/** The custom properties the named properties read, directly or through other custom properties. */
function variablesOf(
  tree: Node[],
  properties: Pick<ReadonlySet<string>, 'has'>,
  implicit: readonly string[] = [],
) {
  const used = new Set(implicit);
  const reads = new Map<string, Set<string>>();
  declarations(tree, (name, value) => {
    if (properties.has(name.toLowerCase())) variablesRead(value, used);
    else if (name.startsWith('--'))
      variablesRead(value, reads.get(name) ?? reads.set(name, new Set()).get(name)!);
  });
  for (const property of used) for (const read of reads.get(property) ?? []) used.add(read);
  return used;
}

const FONT_PROPERTIES = new Set(['font', 'font-family']);

function cssFonts(tree: Node[], fontVariables: readonly string[], visit: (n: NameToken) => void) {
  const variables = variablesOf(tree, FONT_PROPERTIES, fontVariables);
  const scan = (value: Node[], shorthand: boolean) => {
    const nodes = value.filter(n => n.t !== 'ws');
    for (const [i, n] of nodes.entries()) {
      if (n.t === 'fn' && n.v.toLowerCase() === 'var') {
        const comma = n.body.findIndex(v => isPunct(v, ','));
        if (comma >= 0) scan(n.body.slice(comma + 1), shorthand);
      }
      if (n.t !== 'str' && n.t !== 'ident') continue;
      // Unquoted words separated by spaces make one family name. A shorthand
      // may start the family after a named size or a line height.
      const previous = nodes[i - 1],
        slash = nodes[i - 2];
      const followsSize =
        shorthand &&
        previous?.t === 'ident' &&
        ((slash?.t === 'delim' && slash.v === '/') ||
          /^(?:xx?-small|small|medium|large|x{1,3}-large|smaller|larger|math)$/i.test(previous.v));
      if (
        n.t === 'ident' &&
        (nodes[i + 1]?.t === 'ident' || (previous?.t === 'ident' && !followsSize))
      )
        continue;
      visit(n);
    }
  };
  declarations(tree, (name, value) => {
    if (FONT_PROPERTIES.has(name.toLowerCase()) || variables.has(name))
      scan(value, name.toLowerCase() !== 'font-family');
  });
}

/** Family names in font declarations, including the variables they use. */
export function cssFontFamilies(css: string, fontVariables: readonly string[]): Set<string> {
  const families = new Set<string>();
  cssFonts(parse(tokenize(css)), fontVariables, n => families.add(n.v.toLowerCase()));
  return families;
}

/** Retarget exact url() and font references and preserve all other source text. */
export function renameCssAsset(
  css: string,
  from: string,
  to: string,
  families: ReadonlyMap<string, string>,
  fontVariables: readonly string[],
): string {
  const spans = new Map<NameToken, [number, number]>();
  const tree = parse(
    tokenize(css, (token, start, end) => {
      if (token.t === 'url' || token.t === 'ident' || token.t === 'str')
        spans.set(token, [start, end]);
    }),
  );
  const edits = new Map<NameToken, string>();
  visitUrls(tree, n => {
    if (n.v.trim() === `asset:${from}`) edits.set(n, `asset:${to}`);
  });
  if (families.size)
    cssFonts(tree, fontVariables, n => {
      const next = families.get(n.v.toLowerCase());
      if (next) edits.set(n, next);
    });
  if (!edits.size) return css;
  // Token positions count a CRLF as one character. Keep the author's line endings in the edit.
  const offsets = css.includes('\r\n')
    ? Array.from(css.matchAll(/\r\n|[\s\S]/g), m => m.index).concat(css.length)
    : null;
  let out = '',
    copied = 0;
  for (const [token, span] of spans) {
    const next = edits.get(token);
    if (!next) continue;
    const start = offsets?.[span[0]] ?? span[0],
      end = offsets?.[span[1]] ?? span[1];
    // A filename may acquire spaces. Quote the argument of a bare url().
    const quote = token.t === 'str' ? css[start]! : '';
    out +=
      css.slice(copied, start + quote.length) +
      (token.t === 'url' ? `url(${stringText(next)})` : next);
    copied = quote && css[end - 1] === quote ? end - 1 : end;
  }
  return out + css.slice(copied);
}

/**
 * A work's CSS as a rule that applies only inside `options.root`, made of what the
 * header of this file lists.
 */
export function scopedCss(css: string, options: ScopedCssOptions): string {
  const tree = parse(tokenize(css));
  const names = keyframesNames(tree);
  const animated = variablesOf(tree, ANIMATION);
  const out = new Writer();
  const renamed = (name: string) => identText(`${options.prefix}-${name}`);
  const writeUrl = (target: string | null) => {
    const to = target === null ? null : options.url(target);
    out.put(to === null ? 'none' : `url(${stringText(to)})`);
  };
  /** `statements`: the list holds rules and declarations (the whole text, or a `{}` block). */
  const write = (nodes: Node[], statements: boolean, fallback: Naming | null = null) => {
    let start = true,
      animation: Naming | null = null;
    /** The shorthand properties whose keyword the animation being read already has. */
    const taken = new Set<string>();
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (n.t === 'at') {
        // An at-rule runs to its `;` or its block; one that is not allowed is left out whole.
        if (!statements || !start) continue;
        const end = statementEnd(nodes, i + 1);
        const prelude = nodes.slice(i + 1, end);
        const kind = n.v.toLowerCase();
        const name = kind === 'keyframes' ? keyframesName(prelude) : null;
        if (AT_RULES.has(kind) && (kind !== 'keyframes' || name !== null)) {
          out.put(`@${kind}`);
          if (name === null) write(prelude, false);
          else {
            out.space();
            out.put(renamed(name));
          }
          if (end < nodes.length) writeNode(nodes[end]!, false);
        }
        i = end;
        continue;
      }
      if (statements && start && n.t === 'ident') {
        let k = i + 1;
        while (nodes[k]?.t === 'ws') k++;
        animation = !isPunct(nodes[k], ':')
          ? null
          : animated.has(n.v)
            ? 'loose'
            : (ANIMATION.get(n.v.toLowerCase()) ?? null);
        taken.clear();
        writeNode(n, false);
        start = false;
        continue;
      }
      // A name of the CSS's own keyframes, as an identifier or a string, unless it stands as a keyword.
      let name = !!animation && (n.t === 'ident' || n.t === 'str') && names.has(n.v);
      // The word of `!important` is no name.
      let before = i - 1;
      while (nodes[before]?.t === 'ws') before--;
      const marked = nodes[before];
      if (marked?.t === 'delim' && marked.v === '!') name = false;
      if (animation === 'loose')
        name &&= n.t !== 'ident' || !ANIMATION_KEYWORDS.has(n.v.toLowerCase());
      // A var() fallback starts after the variable's name.
      if (fallback && !animation && isPunct(n, ',')) animation = fallback;
      if (animation === 'shorthand') {
        if (isPunct(n, ',')) taken.clear();
        else if (n.t === 'fn' && TIMING_FUNCTIONS.has(n.v.toLowerCase())) taken.add('timing');
        else if (n.t === 'ident') {
          const property = ANIMATION_KEYWORDS.get(n.v.toLowerCase());
          if (property && !taken.has(property)) {
            taken.add(property);
            name = false;
          }
        }
      }
      writeNode(n, name, animation);
      if (n.t === 'ws') continue;
      start = isPunct(n, ';') || isCurly(n);
      if (start) animation = null;
    }
  };
  /** `name`: the node names keyframes of this CSS. `animation`: how names are read where the node stands. */
  const writeNode = (n: Node, name: boolean, animation: Naming | null = null) => {
    switch (n.t) {
      case 'ws':
        out.space();
        break;
      case 'ident':
        out.put(name ? renamed(n.v) : identText(n.v));
        break;
      case 'fn': {
        const kind = n.v.toLowerCase();
        if (kind === 'url') writeUrl(urlTarget(n.body)?.v ?? null);
        else if (FUNCTIONS.has(kind)) {
          out.put(`${kind}(`);
          write(n.body, false, kind === 'var' && animation ? VAR_NAMING[animation] : null);
          out.put(')');
        }
        break;
      }
      case 'block':
        out.put(n.open);
        write(n.body, n.open === '{');
        out.put(CLOSER[n.open]);
        break;
      case 'url':
        writeUrl(n.v);
        break;
      case 'str':
        out.put(name ? renamed(n.v) : stringText(n.v));
        break;
      case 'hash':
        out.put(`#${n.id ? identText(n.v) : nameText(n.v)}`);
        break;
      case 'num':
        out.put(n.r);
        break;
      case 'pct':
        out.put(`${n.r}%`);
        break;
      case 'dim':
        out.put(n.r + unitText(n.unit));
        break;
      case 'delim':
      case 'p':
        out.put(n.v);
        break;
      case 'at':
        break;
    }
  };
  write(tree, true);
  return `@scope (${options.root}) {\n${out.text()}\n}`;
}

function visitUrls(nodes: Node[], visit: (n: NameToken) => void) {
  for (const n of nodes) {
    if (n.t === 'url') visit(n);
    else if (n.t === 'fn' && n.v.toLowerCase() === 'url') {
      const target = urlTarget(n.body);
      if (target) visit(target);
    } else if (n.t === 'fn' || n.t === 'block') visitUrls(n.body, visit);
  }
}

/** The targets of url() and, for project stylesheets, quoted @imports. */
export function cssUrls(css: string, includeImports = false): string[] {
  const found: string[] = [];
  const tree = parse(tokenize(css));
  visitUrls(tree, n => found.push(n.v));
  if (includeImports) {
    let importing = false;
    for (const n of tree) {
      if (n.t === 'ws') continue;
      if (importing && n.t === 'str') found.push(n.v);
      importing = n.t === 'at' && n.v.toLowerCase() === 'import';
    }
  }
  return found;
}
