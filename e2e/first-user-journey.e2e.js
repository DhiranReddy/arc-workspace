import { expect, test } from '@playwright/test';

const day = (offset) => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
};

test('a new account creates a workspace, adds skill evidence and reviews its first plan', async ({
  page,
}) => {
  const email = `first-run-${Date.now()}@example.com`;
  await page.goto('/login?mode=signup');
  await expect(page.locator('#auth-name')).toHaveAttribute('autocomplete', 'name');
  await expect(page.locator('#auth-email')).toHaveAttribute('autocomplete', 'email');
  await expect(page.locator('#auth-password')).toHaveAttribute('autocomplete', 'new-password');
  await expect(page.locator('#auth-name')).toHaveAttribute('required', '');
  await expect(page.locator('#auth-email')).toHaveAttribute('required', '');
  await expect(page.locator('#auth-password')).toHaveAttribute('required', '');
  await page.locator('#auth-name').fill('First Run Lead');
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();

  const createProject = page.locator('#modal-form');
  await expect(createProject).toBeVisible();
  await expect(createProject.locator('[name="name"]')).toHaveAttribute('required', '');
  await expect(createProject.locator('[name="key"]')).toHaveAttribute('required', '');
  await createProject.locator('[name="name"]').fill('First run workspace');
  await createProject.locator('[name="key"]').fill(`F${Date.now().toString(36).slice(-5)}`);
  let projectAttempts = 0;
  await page.route('**/projects', async (route) => {
    if (route.request().method() === 'POST' && projectAttempts++ === 0) {
      await route.fulfill({ status: 503, json: { detail: 'Workspace service is busy. Retry.' } });
      return;
    }
    await route.continue();
  });
  const createProjectButton = createProject.getByRole('button', { name: 'Create workspace' });
  const firstCreate = page.waitForRequest(
    (request) => request.method() === 'POST' && new URL(request.url()).pathname === '/projects',
  );
  await createProjectButton.evaluate((button) => {
    const form = button.closest('form');
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
  });
  await firstCreate;
  await expect(createProject.locator('#modal-error')).toHaveAttribute('role', 'alert');
  await expect(createProject.locator('#modal-error')).toContainText('Workspace service is busy');
  await expect(createProject.locator('[name="name"]')).toHaveValue('First run workspace');
  await expect(createProject.locator('[name="key"]')).not.toHaveValue('');
  await expect(createProjectButton).toBeEnabled();
  const retriedCreate = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/projects'),
  );
  await createProjectButton.click();
  expect((await retriedCreate).status()).toBe(201);
  await expect(page.locator('.app')).toBeVisible();
  await expect(page.locator('.project-name')).toContainText('First run workspace');

  const token = await page.evaluate(() => localStorage.getItem('aas_token'));
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem('aas_user')));
  const project = await page.evaluate(() => JSON.parse(localStorage.getItem('aas_project')));
  expect(user.email).toBe(email);
  expect(project.id).toBeTruthy();
  const headers = { Authorization: `Bearer ${token}` };

  const profile = await page.request.patch(`/projects/${project.id}/members/${user.id}`, {
    headers,
    data: { skills: 'Payments, receipts' },
  });
  expect(profile.ok()).toBe(true);
  const sprintResponse = await page.request.post(`/projects/${project.id}/sprints`, {
    headers,
    data: {
      name: 'First delivery',
      start_date: day(0),
      end_date: day(13),
      committed_story_points: 8,
    },
  });
  expect(sprintResponse.ok()).toBe(true);
  const sprint = await sprintResponse.json();
  const storyResponse = await page.request.post(`/projects/${project.id}/issues`, {
    headers,
    data: { title: 'Reconcile payment receipts', story_points: 3 },
  });
  expect(storyResponse.ok()).toBe(true);

  await page.locator('.sidebar [data-view="plan"]').click();
  await expect(page.locator('#planning-sprint')).toBeVisible();
  await page.locator('#planning-sprint').selectOption(sprint.id);
  await page.locator('#planning-backlog').check();
  await page.locator('#make-plan').click();
  const assignment = page.locator('.plan-row').filter({ hasText: 'Reconcile payment receipts' });
  await expect(assignment).toContainText('Matching recorded skill:');
  await expect(assignment).toContainText('First Run Lead');
  const applied = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/plan/apply'),
  );
  await page.locator('#apply-plan').click();
  expect((await applied).ok()).toBe(true);

  const stories = await page.request.get(`/projects/${project.id}/issues`, { headers });
  expect(stories.ok()).toBe(true);
  const rows = await stories.json();
  expect(rows.find((row) => row.title === 'Reconcile payment receipts').assignee_id).toBe(user.id);
});
