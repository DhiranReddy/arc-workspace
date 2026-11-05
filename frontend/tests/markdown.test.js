/**
 * Markdown in stories and comments: formatting comes through, and nothing
 * anyone types becomes markup of their own.
 */
import { expect, test } from 'vitest';
import { markdown } from '../modules/format.js';

test('the common marks become formatting', () => {
  expect(markdown('**Done** when *all* pass:\n- one\n- `two`')).toBe(
    '<p><strong>Done</strong> when <em>all</em> pass:</p><ul><li>one</li><li><code>two</code></li></ul>',
  );
  expect(markdown('1. first\n2. second')).toBe('<ol><li>first</li><li>second</li></ol>');
  expect(markdown('# Why\n> the customer asked')).toBe(
    '<h3>Why</h3><blockquote>the customer asked</blockquote>',
  );
  expect(markdown('```\nif (a < b) {}\n```')).toBe('<pre><code>if (a &lt; b) {}</code></pre>');
  expect(markdown('one\ntwo\n\nthree')).toBe('<p>one<br />two</p><p>three</p>');
});

test('links go only to the web, and images only to this server', () => {
  expect(markdown('[spec](https://example.com/a?b=1&c=2)')).toBe(
    '<p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">spec</a></p>',
  );
  expect(markdown('see https://example.com/x.')).toContain('href="https://example.com/x."');
  expect(markdown('[click](javascript:alert(1))')).not.toContain('<a');
  expect(markdown('[look](https://person:secret@example.com/path)')).not.toContain('<a');
  const id = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
  expect(markdown(`![shot](/attachments/${id})`)).toBe(
    `<p><img data-private-attachment="${id}" alt="shot" loading="lazy" /></p>`,
  );
  expect(markdown('![pixel](https://tracker.example/p.gif)')).not.toContain('<img');
});

test('what is typed stays text', () => {
  const typed = markdown(
    '<img src=x onerror=alert(1)> **"quoted"** [a](https://x.y/"onmouseover=alert(1))',
  );
  const page = document.createElement('div');
  page.innerHTML = typed;
  expect(page.querySelector('img')).toBeNull();
  const attributes = [...page.querySelectorAll('*')].flatMap((node) => node.getAttributeNames());
  expect(attributes.filter((name) => name.startsWith('on'))).toEqual([]);
  expect(page.querySelector('a').getAttribute('href')).toBe('https://x.y/%22onmouseover=alert(1');
  expect(page.textContent).toContain('<img src=x onerror=alert(1)>');
  expect(markdown('snake_case_name and 2*3*4')).toBe('<p>snake_case_name and 2*3*4</p>');
});
