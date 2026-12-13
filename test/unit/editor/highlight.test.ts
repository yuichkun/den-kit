import { describe, expect, it } from 'vite-plus/test';
import { HIGHLIGHT_LIMIT, highlight, languageFor } from '../../../src/editor/highlight.ts';

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
const balanced = (html: string) =>
  (html.match(/<span[^>]*>/g) ?? []).length === (html.match(/<\/span>/g) ?? []).length;

describe('syntax colours', () => {
  it('colours TypeScript and keeps the text exactly (escaped)', () => {
    const code =
      "import { part } from '../kit';\n// a <b>bar</b> & more\nexport default part({ mount(root) { root.textContent = `x ${1 + 2}`; } });\n";
    const html = highlight(code, 'typescript');
    expect(html).toMatch(/<span class="hljs-keyword">import<\/span>/);
    expect(html).toMatch(/<span class="hljs-string">&#x27;..\/kit&#x27;<\/span>/);
    expect(html).toMatch(
      /<span class="hljs-comment">\/\/ a &lt;b&gt;bar&lt;\/b&gt; &amp; more<\/span>/,
    );
    expect(html).not.toMatch(/<b>/);
    expect(text(html)).toBe(code);
  });
  it('keeps multiline comments and template strings coloured and intact', () => {
    const code = 'const a = 1;\n/* one\n   two\n   three */\nconst b = `x\ny`;';
    const html = highlight(code, 'typescript');
    expect(text(html)).toBe(code);
    expect(balanced(html)).toBe(true);
    expect(html).toContain('<span class="hljs-comment">/* one\n   two\n   three */</span>');
    expect(html).toContain('<span class="hljs-string">`x\ny`</span>');
  });
  it('plain text, unknown files and very long code are escaped, not coloured', () => {
    expect(highlight('<a> & b', 'plaintext')).toBe('&lt;a&gt; &amp; b');
    const long = `const x = 1;\n${'a'.repeat(HIGHLIGHT_LIMIT)}`;
    expect(highlight(long, 'typescript')).not.toContain('<span');
  });
  it("knows a file's language from its name", () => {
    expect(
      [
        'src/parts/meter.ts',
        'eslint.config.js',
        'package.json',
        'index.html',
        'src/a.css',
        'AGENTS.md',
        'logo.svg',
        'run.sh',
        '.gitignore',
        'Makefile',
        'x.TSX',
      ].map(languageFor),
    ).toEqual([
      'typescript',
      'javascript',
      'json',
      'xml',
      'css',
      'markdown',
      'xml',
      'bash',
      'plaintext',
      'plaintext',
      'typescript',
    ]);
  });
});
