/**
 * An image pasted into a comment is uploaded and written in where the cursor
 * was; the posted comment shows it, and a mention beside it still reads as one.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const IMAGE = '/attachments/0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';

test('a pasted image lands in the comment, and shows once posted', async () => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify('backlog'));
  const uploads = [];
  const posted = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    let body = [];
    if (path.endsWith('/attachments')) {
      uploads.push(new Headers(options.headers).get('Content-Type'));
      body = { id: 'x', url: IMAGE };
    } else if (path.endsWith('/comments') && options.method === 'POST') {
      const { text } = JSON.parse(options.body);
      posted.push(text);
      body = {
        id: 'c1',
        issue_id: 'b1',
        author_id: 'u1',
        author_name: 'Ada',
        text,
        mentions: ['u1'],
        created_at: '2026-09-26T10:00:00Z',
      };
    } else if (path.endsWith('/comments')) body = [];
    else if (path.endsWith('/members'))
      body = [{ id: 'u1', name: 'Ada Lovelace', capacity_hours_per_day: 8 }];
    else if (path.includes('/backlog'))
      body = [
        {
          id: 'b1',
          sprint_id: null,
          title: 'Refunds',
          description: '',
          status: 'todo',
          story_points: 3,
          number: 1,
          version: 1,
        },
      ];
    else if (/summary|narrative|standup|history/.test(path)) body = null;
    return { ok: true, status: 201, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  document.querySelector('[data-open-issue="b1"]').click();
  await settle();

  const box = document.querySelector('#comment-text');
  box.value = 'Looks like this @Ada ';
  box.setSelectionRange(box.value.length, box.value.length);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  const file = new File(['png'], 'shot.png', { type: 'image/png' });
  paste.clipboardData = { items: [{ type: 'image/png', getAsFile: () => file }] };
  box.dispatchEvent(paste);
  await settle();

  expect(paste.defaultPrevented).toBe(true);
  expect(uploads).toEqual(['image/png']);
  expect(document.querySelector('#comment-text').value).toBe(
    `Looks like this @Ada ![image](${IMAGE})`,
  );

  document.querySelector('#post-comment').click();
  await settle();
  expect(posted).toEqual([`Looks like this @Ada ![image](${IMAGE})`]);
  const shown = document.querySelector('.comment-text');
  expect(shown.querySelector('img').dataset.privateAttachment).toBe(IMAGE.split('/').pop());
  expect(shown.querySelector('.mention').textContent).toBe('@Ada');

  const selected = document.querySelector('#comment-text');
  selected.value = 'Replace this text please';
  selected.setSelectionRange(8, 17);
  const replace = new Event('paste', { bubbles: true, cancelable: true });
  replace.clipboardData = paste.clipboardData;
  selected.dispatchEvent(replace);
  await settle();
  expect(document.querySelector('#comment-text').value).toBe(`Replace ![image](${IMAGE}) please`);

  let finish;
  globalThis.fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const delayed = new Event('paste', { bubbles: true, cancelable: true });
  delayed.clipboardData = paste.clipboardData;
  document.querySelector('#comment-text').dispatchEvent(delayed);
  document.querySelector('#post-comment').click();
  await settle();
  expect(posted).toHaveLength(1);
  const { state, resetWorkspace } = await import('../modules/state.js');
  resetWorkspace();
  state.project = { id: 'p2', name: 'Another team', key: 'NEXT' };
  document.body.innerHTML = '<textarea id="comment-text">Different team’s private draft</textarea>';
  finish({ ok: true, status: 201, json: async () => ({ url: IMAGE }) });
  await settle();
  expect(document.querySelector('#comment-text').value).toBe('Different team’s private draft');
});
