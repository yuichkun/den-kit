// A work's CSS written out for den-kit's page (src/work/css.ts): what it keeps, and
// that the text it writes is closed and holds only what it knows. The browser's own
// reading of that text is checked in test/e2e/look-css.test.ts.
import { describe, expect, it } from 'vite-plus/test';
import { cssUrls, scopedCss } from '../../../src/work/css.ts';

const url = (target: string) => (target === 'asset:a.png' ? 'blob:kept' : null);
const scoped = (css: string) => scopedCss(css, { root: '[data-root="r"]', prefix: 'r', url });
/** The text between the scope rule's own braces. */
const inner = (css: string) => {
  const out = scoped(css);
  expect(out.startsWith('@scope ([data-root="r"]) {\n')).toBe(true);
  expect(out.endsWith('\n}')).toBe(true);
  return out.slice('@scope ([data-root="r"]) {\n'.length, -2);
};
/** Brackets left open (positive) or closed without an opener (negative), outside strings and comments. */
function balance(text: string): { open: number; stray: number; string: boolean } {
  const stack: string[] = [];
  let stray = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') i++;
    else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return { open: stack.length, stray, string: true };
      i = end + 1;
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++;
        if (text[i] === '\n') return { open: stack.length, stray, string: true };
      }
      if (i >= text.length) return { open: stack.length, stray, string: true };
    } else if (c === "'") return { open: stack.length, stray, string: true };
    else if ('([{'.includes(c)) stack.push(c);
    else if (')]}'.includes(c)) {
      if (stack.pop() !== { ')': '(', ']': '[', '}': '{' }[c]) stray++;
    }
  }
  return { open: stack.length, stray, string: false };
}

describe("a work's CSS, written out for the page", () => {
  it('keeps ordinary rules as they read', () => {
    expect(
      inner(
        '[data-widget=k1] dk-scope::part(canvas) { clip-path: polygon(0 0, 100% 0, 50% 86.6%); }',
      ),
    ).toBe(
      '[data-widget=k1] dk-scope::part(canvas) { clip-path: polygon(0 0, 100% 0, 50% 86.6%); }',
    );
    expect(
      inner('.a{--dk-key: #1e32d6;margin:-1px +2px 1e3px;width:calc(100% - 2px)!important}'),
    ).toBe('.a{--dk-key: #1e32d6;margin:-1px +2px 1e3px;width:calc(100% - 2px)!important}');
    expect(
      inner('@media (width<=400px){a:hover>b~c+d:nth-child(2n+1){color:rgb(1 2 3/50%)}}'),
    ).toBe('@media (width<=400px){a:hover>b~c+d:nth-child(2n+1){color:rgb(1 2 3/50%)}}');
    expect(inner('#\\31 23 .\\31 a{content:"a\\"b"}')).toBe('#\\31 23 .\\31 a{content:"a\\"b"}');
  });

  it("loads a url() only where the work's own asset stands behind it, however it is spelled", () => {
    expect(inner('.a{background:url(asset:a.png)}')).toBe('.a{background:url("blob:kept")}');
    expect(inner('.a{background:URL( "asset:a.png" )}')).toBe('.a{background:url("blob:kept")}');
    expect(inner(".a{background:u\\72l('asset:a.png')}")).toBe('.a{background:url("blob:kept")}');
    for (const css of [
      '.a{background:url(https://x/p.png)}',
      '.a{background:url("https://x/p.png")}',
      '.a{background:u\\72l(https://x/p.png)}',
      '.a{background:\\75\\72\\6c(https://x/p.png)}',
      '.a{background:\\000075rl( https://x/p.png )}',
      '.a{background:url(//x/p.png)}',
      '.a{background:url(asset:b.png)}',
    ])
      expect(inner(css), css).toBe('.a{background:none}');
    expect(
      cssUrls('.a{background:u\\72l(asset:a.png)} .b{mask:url("x")} .c{d:url(  y  )}'),
    ).toEqual(['asset:a.png', 'x', 'y']);
  });

  it('leaves out every function and at-rule it does not know', () => {
    for (const css of [
      '.a{background:image-set("https://x/p.png" 1x)}',
      '.a{background:-webkit-image-set("https://x/p.png" 1x)}',
      '.a{background:IMAGE-SET("https://x/p.png" 1x)}',
      '.a{background:i\\6d age-set("https://x/p.png" 1x)}',
      '.a{background:image("https://x/p.png")}',
      '.a{background:cross-fade("https://x/p.png", red)}',
      '.a{background:src("https://x/p.png")}',
      '.a{background:element(#x)}',
      '.a{background:paint(x)}',
    ])
      expect(inner(css), css).toBe('.a{background:}');
    for (const css of [
      '@import "https://x/a.css";',
      '@import url(https://x/a.css) screen;',
      '@\\69mport "https://x/a.css";',
      '@font-face{font-family:x;src:url(https://x/f.woff2)}',
      '@property --x{syntax:"*";inherits:true;initial-value:1}',
      '@scope (html){body{display:none}}',
      '@layer a{.b{color:red}}',
      '@namespace url(http://x);',
      '@charset "utf-8";',
      '@view-transition{navigation:auto}',
      '@unknown{.b{color:red}}',
    ])
      expect(inner(`${css}.k{color:red}`), css).toBe('.k{color:red}');
    // In a place where an at-rule cannot start, only its keyword goes.
    expect(inner('.a{color:red @import "x"}')).toBe('.a{color:red "x"}');
  });

  it('cannot be closed from inside: stray closers go, and everything left open is closed', () => {
    expect(inner('} body{display:none} @scope (html) {')).toBe('body{display:none} ');
    expect(inner('.a{color:red}}}} .b{color:blue}')).toBe('.a{color:red} .b{color:blue}');
    expect(inner('.a{b:calc((1 + [2}')).toBe('.a{b:calc((1 + [2]))}');
    expect(inner('.a{content:"open')).toBe('.a{content:"open"}');
    expect(inner('.a{content:"line\nbreak";color:red}')).toBe('.a{content: break";color:red}"}');
    expect(inner('.a{b:url(x')).toBe('.a{b:none}');
    expect(inner('.a{b:c /* open')).toBe('.a{b:c }');
    expect(inner('.a{b:c\\')).toBe('.a{b:c}');
    expect(inner('.a{content:"</style><script>"} </style>')).toBe(
      '.a{content:"\\3c /style>\\3c script>"} < /style>',
    );
  });

  it('keeps tokens apart that a comment kept apart', () => {
    expect(
      inner('a/**/b{} a/**/(x){} .u{b:url/**/(x)} .n{b:1/**/px 1/**/% -/**/x #/**/a @/**/media}'),
    ).toBe('a/**/b{} a/**/(x){} .u{b:url/**/(x)} .n{b:1/**/px 1/**/% -/**/x #/**/a @/**/media}');
  });

  it('gives @keyframes names its prefix, where they are defined and where an animation names them', () => {
    expect(
      inner(
        '@keyframes spin{to{rotate:360deg}} .a{animation:spin 1s linear} .b{animation-name: spin, pulse; color:spin}',
      ),
    ).toBe(
      '@keyframes r-spin{to{rotate:360deg}} .a{animation:r-spin 1s linear} .b{animation-name: r-spin, pulse; color:spin}',
    );
    expect(
      inner('@keyframes "a b"{to{opacity:0}} .a{animation:"a b" 1s;animation-name:"a b","c"}'),
    ).toBe('@keyframes r-a\\ b{to{opacity:0}} .a{animation:r-a\\ b 1s;animation-name:r-a\\ b,"c"}');
    // Through var(): the fallback, and the value of a custom property an animation reads, also through another.
    expect(
      inner(
        '@keyframes spin{to{rotate:1turn}} .a{--motion:spin;--inner:spin;--outer:var(--inner) 1s;--other:spin;--quoted:"spin" linear;animation:var(--motion, spin) 1s infinite, var(--outer);animation-name:var(--quoted,spin);color:var(--other, spin)}',
      ),
    ).toBe(
      '@keyframes r-spin{to{rotate:1turn}} .a{--motion:r-spin;--inner:r-spin;--outer:var(--inner) 1s;--other:spin;--quoted:r-spin linear;animation:var(--motion, r-spin) 1s infinite, var(--outer);animation-name:var(--quoted,r-spin);color:var(--other, spin)}',
    );
    expect(
      inner(
        '@keyframes important{to{opacity:0}} .a{animation:important 1s!important;animation-name:important ! important}',
      ),
    ).toBe(
      '@keyframes r-important{to{opacity:0}} .a{animation:r-important 1s!important;animation-name:r-important ! important}',
    );
    // In the shorthand, a word that can be a keyword is the keyword the first time, in each animation.
    expect(
      inner(
        '@keyframes linear{to{opacity:0}} @keyframes both{to{opacity:0}} .a{animation:linear 1s linear infinite, both 2s ease both, steps(2) linear both both;animation-name:linear}',
      ),
    ).toBe(
      '@keyframes r-linear{to{opacity:0}} @keyframes r-both{to{opacity:0}} .a{animation:linear 1s r-linear infinite, both 2s ease r-both, steps(2) r-linear both r-both;animation-name:r-linear}',
    );
    expect(inner('@keyframes {to{opacity:0}} .k{color:red}')).toBe('.k{color:red}');
  });

  it('leaves out what is nested too deep, and stays closed', () => {
    const deep = `.a{b:${'('.repeat(5000)}x${')'.repeat(5000)};color:red}`;
    const out = inner(deep);
    expect(out.length).toBeLessThan(200);
    expect(balance(out)).toEqual({ open: 0, stray: 0, string: false });
    expect(out.endsWith(';color:red}')).toBe(true);
  });

  it('property: text made of hostile pieces is always written closed, with only what it knows', () => {
    const pieces = [
      '}',
      '{',
      '(',
      ')',
      '[',
      ']',
      '"',
      "'",
      '\\',
      '\n',
      ' ',
      ';',
      ':',
      ',',
      '/*',
      '*/',
      '<!--',
      '-->',
      'url(',
      'u\\72l(',
      'URL(',
      'image-set(',
      '-webkit-image-set(',
      'src(',
      'calc(',
      'var(--x',
      'rgb(',
      '@import',
      '@font-face',
      '@scope',
      '@media',
      '@keyframes',
      '@property',
      '@\\69mport',
      '@',
      'https://evil/x',
      '"https://evil/x"',
      'asset:a.png',
      '"asset:a.png"',
      'evil',
      'body',
      ':scope',
      '*',
      '.a',
      '#b',
      'color',
      'red',
      '1px',
      '1e3',
      '50%',
      '-',
      '+',
      '.',
      '#',
      '<',
      '/',
      'style',
      '>',
      '!important',
      '\\28',
      '\\7d',
      '\\22',
      '\\a',
      '\\',
      '\0',
      '\r',
      '\f',
      'é',
      '🎹',
      'x',
      'animation',
      'k',
    ];
    let seed = 11;
    const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    for (let n = 0; n < 4000; n++) {
      let css = '';
      for (let k = 1 + Math.floor(rand() * 24); k > 0; k--)
        css += pieces[Math.floor(rand() * pieces.length)];
      const out = inner(css);
      expect(balance(out), css).toEqual({ open: 0, stray: 0, string: false });
      // Functions and at-rules: only the known ones, and url() only for the asset.
      // Outside strings, with each escape as one name character.
      const bare = out.replace(/\\[0-9a-f]{1,6} ?|\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"/gi, m =>
        m[0] === '"' ? '""' : 'E',
      );
      // A name right before a bracket, not part of a number, hash or at-keyword, is a function.
      for (const m of bare.matchAll(
        /(?<![-\w\u0080-\uffff#@])(-?[a-z_\u0080-\uffff][-\w\u0080-\uffff]*)\(/gi,
      ))
        expect(['url', 'calc', 'var', 'rgb', 'color', 'style'], `${css}\n→ ${out}`).toContain(m[1]);
      expect(bare.replace(/url\(""\)/g, ''), css).not.toMatch(
        /(?<![-\w\u0080-\uffff#@])url\(|@(?!media|keyframes)(?:-?[a-z_\u0080-\uffff]|--)/i,
      );
      expect(out, css).not.toMatch(/<\/|<!/);
      // Written again, the text reads the same: every token in it stands on its own.
      const again = scopedCss(out, {
        root: '[data-root="r"]',
        prefix: 'r',
        url: target => (target === 'blob:kept' ? target : null),
      });
      expect(again.replaceAll('r-r-', 'r-'), css).toBe(scoped(css));
    }
  });
});
