// SPDX-License-Identifier: MIT

/**
 * Drop a real Terraform state into a real browser and get a real diagram.
 *
 * This is the test the whole page exists to make possible. Everything the playground
 * claims - layout runs in a Web Worker, elkjs resolves, the SVG appears, secrets are
 * counted, nothing is uploaded - is a browser fact, and until this spec existed no CI
 * job had ever opened one.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGE = '/playground/dist/index.html';
/** `BLUEPRINT_WATERMARK` of `@mihari/cloudmap/render`: a drawing must never pass for an observation. */
const BLUEPRINT_WATERMARK = 'Blueprint — not observed infrastructure';

const fixture = (name: string): string => readFileSync(join(repoRoot, 'fixtures', 'tfstate', name), 'utf8');

/**
 * A genuine `drop`, not a file-input shortcut: the drop handler is the code path the
 * page advertises, and `DataTransfer` is the only way to exercise it.
 */
const dropFile = async (page: Page, name: string, contents: string): Promise<void> => {
  const handle = await page.evaluateHandle(
    ([fileName, text]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], fileName, { type: 'application/json' }));
      return transfer;
    },
    [name, contents] as const,
  );
  await page.dispatchEvent('[data-testid="dropzone"]', 'drop', { dataTransfer: handle });
};

/** Every request the page made, so "nothing leaves your browser" is measured, not asserted. */
const recordRequests = (page: Page): string[] => {
  const seen: string[] = [];
  page.on('request', (request) => seen.push(request.url()));
  return seen;
};

test('drops a tfstate and draws it', async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto(PAGE);

  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));

  const svg = page.locator('[data-testid="diagram"] svg');
  await expect(svg).toBeVisible();
  await expect(page.locator('[data-testid="diagram"] svg .cm-node, [data-testid="diagram"] svg .cm-container').first()).toBeVisible();
  await expect(page.locator('[data-testid="status"]')).toContainText('resources drawn');

  // The promise on the masthead: no request left this origin, and none was a beacon.
  const offOrigin = requests.filter((url) => !url.startsWith('http://127.0.0.1:4178/'));
  expect(offOrigin).toEqual([]);
});

test('counts the secrets it redacted, and names them', async ({ page }) => {
  await page.goto(PAGE);
  await dropFile(page, 'planted-secrets.tfstate.json', fixture('planted-secrets.tfstate.json'));

  const panel = page.locator('[data-testid="redactions"]');
  await expect(panel).toBeVisible();

  /*
   * Measured against fixtures/tfstate/planted-secrets.tfstate.json: 29 redactions, of
   * which 12 are secrets (sensitive_path / sensitive_key / secret_pattern) and 17 are
   * attributes the raw allowlist left behind. The headline counts the 12, never the 29
   * - "29 secrets" would be a number a reader can disprove by reading the list under it.
   */
  await expect(page.locator('[data-testid="redaction-headline"]')).toHaveText(
    '12 secrets redacted, in your browser. Nothing was uploaded.',
  );
  await expect(page.locator('[data-testid="redaction-aside"]')).toContainText('17 other attributes');

  const items = page.locator('[data-testid="redaction-list"] li');
  await expect(items).toHaveCount(12);
  // The three the scrubber caught by path are the ones a stranger recognises.
  await expect(items.filter({ hasText: 'private_key' })).toHaveCount(1);
  await expect(items.filter({ hasText: 'password' })).toHaveCount(1);
  await expect(items.filter({ hasText: 'master_user_secret[0].secret_string' })).toHaveCount(1);
  // Paths only: a redaction report that leaked the value would defeat its own purpose.
  await expect(panel).not.toContainText('AKIA');
});

test('keeps the elkjs worker out of the first paint', async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto(PAGE);
  await expect(page.locator('[data-testid="status"]')).toContainText('Waiting for a file');

  expect(requests.filter((url) => url.includes('elk.bundled'))).toEqual([]);

  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));
  await expect(page.locator('[data-testid="diagram"] svg')).toBeVisible();
  expect(requests.filter((url) => url.includes('elk.bundled')).length).toBeGreaterThan(0);
});

test('opens the estate as a blueprint from a second lazy chunk', async ({ page }) => {
  const requests = recordRequests(page);
  await page.goto(PAGE);
  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));
  await expect(page.locator('[data-testid="diagram"] svg')).toBeVisible();

  expect(requests.filter((url) => url.includes('blueprint'))).toEqual([]);

  await page.locator('[data-testid="open-blueprint"]').click();
  await expect(page.locator('[data-testid="editor"]')).toHaveValue(/cloudmap\.blueprint\/v1/u);
  expect(requests.filter((url) => url.includes('blueprint')).length).toBeGreaterThan(0);
});

/**
 * An authored document's geometry is total, so an edit to one box must move that box by
 * exactly what the edit said, and leave every other one alone. A layout pass would undo
 * it - which is precisely the difference this format exists to hold.
 */
test('redraws an edited blueprint where the edit put it', async ({ page }) => {
  await page.goto(PAGE);
  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));
  await page.locator('[data-testid="open-blueprint"]').click();
  await expect(page.locator('[data-testid="editor"]')).toHaveValue(/cloudmap\.blueprint\/v1/u);

  const authored: { geometry: Record<string, { x: number; y: number; w: number; h: number }> } = JSON.parse(
    await page.locator('[data-testid="editor"]').inputValue(),
  ) as never;
  const [movedId] = Object.keys(authored.geometry).sort();
  if (movedId === undefined) throw new Error('the seeded blueprint carries no geometry');
  const box = authored.geometry[movedId];
  if (box === undefined) throw new Error('the seeded blueprint carries no box for the moved resource');

  /** Scene-space x of a node's tile: what the document's geometry becomes on screen. */
  const tileX = async (id: string): Promise<number> => {
    const drawn = await page.locator(`[data-testid="diagram"] svg [data-id="${id}"] rect.cm-tile`).first().getAttribute('x');
    return Number(drawn);
  };

  await page.locator('[data-testid="redraw"]').click();
  await expect(page.locator('[data-testid="diagram"] svg')).toContainText(BLUEPRINT_WATERMARK);
  const before = await tileX(movedId);

  const moved = { ...authored, geometry: { ...authored.geometry, [movedId]: { ...box, x: box.x + 640 } } };
  await page.locator('[data-testid="editor"]').fill(JSON.stringify(moved, null, 2));
  await page.locator('[data-testid="redraw"]').click();
  await expect.poll(async () => (await tileX(movedId)) - before).toBe(640);
});

/**
 * The round trip the page promises: an observation becomes an authored document, that
 * document is dropped back in like any other file, and it draws where its author left
 * every box - carrying the watermark that keeps a drawing from passing for an observation.
 */
test('takes its own .blueprint.json back as a dropped file', async ({ page }) => {
  await page.goto(PAGE);
  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));
  await expect(page.locator('[data-testid="diagram"] svg')).toBeVisible();

  await page.locator('[data-testid="open-blueprint"]').click();
  await expect(page.locator('[data-testid="editor"]')).toHaveValue(/cloudmap\.blueprint\/v1/u);
  const authored = await page.locator('[data-testid="editor"]').inputValue();

  await dropFile(page, 'estate.blueprint.json', authored);
  await expect(page.locator('[data-testid="diagram"] svg')).toContainText(BLUEPRINT_WATERMARK);
  await expect(page.locator('[data-testid="status"]')).toContainText('resources drawn');
  // An authored document carries no estate: there is nothing left to redact.
  await expect(page.locator('[data-testid="redactions"]')).toBeHidden();
});

test('says what is wrong with a file it cannot read', async ({ page }) => {
  await page.goto(PAGE);
  await dropFile(page, 'main.tf', 'resource "aws_vpc" "main" {}\n');

  const status = page.locator('[data-testid="status"]');
  await expect(status).toHaveAttribute('data-tone', 'error');
  await expect(status).toContainText('not JSON');
});

test('works at 375 px without a horizontal scrollbar', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto(PAGE);
  await dropFile(page, 'aws-estate.tfstate.json', fixture('aws-estate.tfstate.json'));
  await expect(page.locator('[data-testid="diagram"] svg')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
