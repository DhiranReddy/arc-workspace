import { test, expect } from '@playwright/test';
import { configureCompanyPolicy, open, person } from './helpers.js';

test('a receipt saved before a lost response is confirmed by exact retry', async ({
  page,
  request,
}) => {
  const who = await person(request);
  const headers = { Authorization: `Bearer ${who.access_token}` };
  const created = await request.post('/projects', {
    headers,
    data: { name: 'Receipt recovery', key: `R${Date.now().toString(36)}` },
  });
  expect(created.status()).toBe(201);
  const project = await created.json();
  await configureCompanyPolicy(request, who, project.organization_id, { expense_enabled: true });
  const id = crypto.randomUUID();
  const base = `/organizations/${project.organization_id}/expenses/${id}`;
  const made = await request.put(base, {
    headers,
    data: {
      id,
      operation_id: crypto.randomUUID(),
      expected_version: 0,
      title: 'Recovery train ticket',
      expense_date: new Date().toISOString().slice(0, 10),
      amount: '20.00',
      currency: 'INR',
      category: 'travel',
    },
  });
  expect(made.status()).toBe(200);
  const first = await made.json();
  let saved;
  const sent = [];
  await page.route(`**${base}/receipt?*`, async (route) => {
    sent.push({ url: route.request().url(), body: route.request().postDataBuffer() });
    if (sent.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      saved = await response.json();
      return route.fulfill({ status: 503, json: { detail: 'Simulated response loss after save' } });
    }
    return route.continue();
  });
  await open(page, who, project, 'operations');
  const picker = page.locator(`[data-receipt-upload="${id}"]`);
  await picker.setInputFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 Private synthetic receipt recovery marker'),
  });
  const retry = page.locator(`[data-receipt-retry="${id}"]`);
  await expect(retry).toBeVisible();
  await expect(picker).toBeDisabled();
  await page.evaluate(() => document.dispatchEvent(new Event('aas:synced')));
  expect(sent).toHaveLength(1);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(picker).toBeEnabled();
  await expect(page.locator(`[data-receipt-download="${id}"]`)).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0].url).toBe(sent[1].url);
  expect(sent[0].url).toContain(`expected_version=${first.version}`);
  expect(sent[0].body.equals(sent[1].body)).toBe(true);
  const week = await page.locator('#business-week').inputValue();
  const operations = await request.get(
    `/organizations/${project.organization_id}/operations?week=${week}`,
    {
      headers,
    },
  );
  const stored = (await operations.json()).expenses.find((expense) => expense.id === id);
  expect(stored.receipt_id).toBe(saved.receipt_id);
  expect(stored.version).toBe(saved.version);
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(storage).not.toContain('Private synthetic receipt recovery marker');
});
