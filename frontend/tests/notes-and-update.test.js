/**
 * Meeting notes into stories -- added only as ticked, criteria as checklists --
 * and the week written up for people outside the team, sent from their own email.
 */
import { expect, test, vi } from 'vitest';

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const boot = async (view, extra) => {
  localStorage.setItem('aas_user', JSON.stringify({ id: 'u1', name: 'Ada' }));
  localStorage.setItem('aas_token', 'token');
  localStorage.setItem('aas_project', JSON.stringify({ id: 'p1', name: 'Atlas', key: 'ATL' }));
  localStorage.setItem('aas_view', JSON.stringify(view));
  const sent = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'POST')
      sent.push([path, options.body ? JSON.parse(options.body) : null]);
    const body =
      extra(path) ??
      (path.endsWith('/sprints')
        ? [
            {
              id: 's1',
              project_id: 'p1',
              name: 'S1',
              goal: '',
              start_date: '2020-01-01',
              end_date: '2099-12-31',
              committed_story_points: 20,
              closed_at: null,
            },
          ]
        : /summary|narrative|standup|history/.test(path)
          ? null
          : []);
    return { ok: true, status: 200, headers: new Headers(), json: async () => body };
  });
  vi.resetModules();
  await import('../product.js');
  await settle();
  return sent;
};

test('drafts from notes are added only as ticked, with their criteria as a checklist', async () => {
  const drafts = {
    stories: [
      {
        title: 'Retry failed webhooks',
        description: 'Support asked.',
        acceptance: ['Retries three times'],
        story_points: 3,
        issue_type: 'story',
      },
      {
        title: 'Rename the settings page',
        description: '',
        acceptance: [],
        story_points: 1,
        issue_type: 'task',
      },
    ],
    already: ['ATL-1 Export invoices as PDF'],
    decisions: ['Retry policy approved'],
    follow_ups: ['Ada will confirm limits'],
    private: false,
    generated_by: 'Qwen2.5-7B-Instruct-4bit (local)',
    note: '',
  };
  const sent = await boot('backlog', (path) =>
    path.endsWith('/stories/from-notes') ? drafts : path.endsWith('/issues') ? {} : undefined,
  );

  document.querySelector('#stories-from-notes').click();
  document.querySelector('#modal-form').elements.notes.value = 'Support wants retries.';
  document.querySelector('#modal-form').requestSubmit();
  await settle();
  expect(document.querySelector('.from-notes').textContent).toContain('Already in the backlog');
  expect(document.querySelector('.from-notes').textContent).toContain('Retry policy approved');
  expect(document.querySelector('.from-notes').textContent).toContain('Ada will confirm limits');

  document.querySelector('#notes-remember').click();
  await settle();
  expect(sent.filter(([path]) => path.endsWith('/memories')).map(([, body]) => body)).toEqual([
    [
      { kind: 'decision', summary: 'Retry policy approved' },
      { kind: 'event', summary: 'Ada will confirm limits' },
    ],
  ]);

  document.querySelector('[data-draft="1"]').checked = false;
  document.querySelector('#notes-add').click();
  await settle();

  const created = sent.filter(([path]) => path.endsWith('/issues')).map(([, body]) => body);
  expect(created).toEqual([
    {
      title: 'Retry failed webhooks',
      description: 'Support asked.',
      story_points: 3,
      issue_type: 'story',
      checklist: [{ text: 'Retries three times' }],
    },
  ]);
});

test('private 1-on-1 outcomes cannot be published into shared decision memory', async () => {
  await boot('backlog', (path) =>
    path.endsWith('/stories/from-notes')
      ? {
          stories: [],
          already: [],
          decisions: ['Protect focus time'],
          follow_ups: [],
          private: true,
          generated_by: 'local model',
          note: '',
        }
      : undefined,
  );
  document.querySelector('#stories-from-notes').click();
  document.querySelector('#modal-form').elements.context.value = 'private_1on1';
  document.querySelector('#modal-form').elements.notes.value = 'Protect focus time.';
  document.querySelector('#modal-form').requestSubmit();
  await settle();

  expect(document.querySelector('#notes-remember')).toBeNull();
  expect(document.querySelector('.meeting-privacy').textContent).toContain('never copied');
});

test('the update is edited in place and opened in the reader’s email', async () => {
  await boot('overview', (path) =>
    path.endsWith('/stakeholder-update')
      ? {
          subject: 'The week',
          body: 'Refunds shipped.',
          facts: ['Finished this week: Refunds.'],
          generated_by: 'rules',
        }
      : undefined,
  );
  document.querySelector('#write-update').click();
  await settle();
  document.querySelector('#update-body').value = 'Refunds shipped & live.';
  const opened = [];
  Object.defineProperty(window, 'location', {
    value: {
      set href(url) {
        opened.push(url);
      },
    },
    configurable: true,
  });
  document.querySelector('#update-email').click();

  expect(opened).toEqual(['mailto:?subject=The%20week&body=Refunds%20shipped%20%26%20live.']);
});
