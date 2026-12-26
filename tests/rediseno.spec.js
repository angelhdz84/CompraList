import { test, expect } from '@playwright/test';
import { skipOnboardingFlag, bloquearFuentesRemotas } from './helpers.js';

// Cubre las funciones nuevas del rediseno "la lista primero":
// anadir con Enter, autocompletar, modo compra agrupado, repetir compra,
// escaner manual con cache y anchos sin desborde.

test.beforeEach(async ({ page }) => {
  await bloquearFuentesRemotas(page);
  await skipOnboardingFlag(page);
});

const cards = (page) => page.locator('#productList .product-card');

async function addWithEnter(page, name, price, category = 'alimentos') {
  await page.fill('#productName', name);
  if (!price) {
    await page.keyboard.press('Enter');
    return;
  }
  if (await page.locator('#addDetails').evaluate((el) => el.classList.contains('hidden'))) {
    await page.click('#detailsToggle');
  }
  await page.fill('#productPrice', price);
  await page.selectOption('#productCategory', category);
  await page.fill('#productName', name);
  await page.focus('#productName');
  await page.keyboard.press('Enter');
}

test('Enter anade el producto y devuelve el foco al campo de nombre', async ({ page }) => {
  await page.goto('/');
  await addWithEnter(page, 'Leche', '1.20');
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator('.product-name')).toHaveText('Leche');
  await expect(page.locator('#productName')).toBeFocused();
});

test('autocompletar sugiere y anade con el teclado', async ({ page }) => {
  await page.goto('/');
  await page.fill('#productName', 'Leche');
  await page.waitForSelector('#autocompleteList .autocomplete-item');
  await page.click('#autocompleteList .autocomplete-item');
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator('.product-name')).toHaveText('Leche');

  // Con "Pan" debe sugerir la sugerencia guardada y anadirla con flecha + Enter.
  await page.fill('#productName', 'Pan');
  await expect(page.locator('#autocompleteList .autocomplete-item').first()).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(cards(page)).toHaveCount(2);
});

test('modo compra agrupa pendientes por categoria y oculta comprados', async ({ page }) => {
  await page.goto('/');
  await addWithEnter(page, 'Leche', '1.00', 'alimentos');
  await addWithEnter(page, 'Fregona', '2.00', 'limpieza');
  await addWithEnter(page, 'Pan', '0.50', 'alimentos');
  await cards(page).filter({ hasText: 'Pan' }).locator('input[type=checkbox]').click({ force: true });

  await page.click('#modeBtn');
  await expect(page.locator('body')).toHaveClass(/supermarket-mode/);
  await expect(page.locator('.shop-group')).toHaveCount(2);
  await expect(cards(page)).toHaveCount(2);
  await expect(page.locator('.shop-group-title')).toContainText(['Alimentos', 'Limpieza']);
  await expect(page.locator('#productList')).not.toContainText('Pan');

  await page.click('#modeBtn');
  await expect(page.locator('body')).not.toHaveClass(/supermarket-mode/);
  await expect(cards(page)).toHaveCount(3);
});

test('repetir compra copia productos a hoy y se puede deshacer', async ({ page }) => {
  const vieja = {
    date: '2026-01-15',
    budget: 10,
    budgets: {},
    products: [{ id: 1, name: 'Cafe', price: 2.5, quantity: 2, category: 'alimentos', bought: true }],
  };
  await page.addInitScript((data) => {
    localStorage.setItem('compralist_2026-01-15', JSON.stringify(data));
  }, vieja);
  await page.goto('/');

  await page.click('.nav-item:nth-child(3)');
  await expect(page.locator('#statsModal')).toHaveClass(/active/);
  await page.click('.history-repeat');
  await expect(page.locator('#statsModal')).not.toHaveClass(/active/);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator('.product-name')).toHaveText('Cafe');
  await expect(cards(page).first().locator('.qty-value')).toHaveText('2');

  // Deshacer deja la lista de hoy como estaba.
  await page.click('#toast button');
  await expect(cards(page)).toHaveCount(0);
});

test('escaner: sin camara pide los datos a mano y recuerda el codigo', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'BarcodeDetector', { value: undefined, configurable: true });
    localStorage.removeItem('compralist_barcodes');
  });
  await page.goto('/');

  await page.click('#scanBtn');
  await expect(page.locator('#scanModal')).toHaveClass(/active/);
  await expect(page.locator('#scanManual')).toBeVisible();
  await page.fill('#scanCode', '8412345678905');
  await page.fill('#scanName', 'Galletas');
  await page.fill('#scanPrice', '1.50');
  await page.click('[onclick="confirmScanManual()"]');
  await expect(page.locator('#scanModal')).not.toHaveClass(/active/);
  await expect(cards(page)).toHaveCount(1);

  const cache = await page.evaluate(() => JSON.parse(localStorage.getItem('compralist_barcodes')));
  expect(cache['8412345678905'].name).toBe('Galletas');

  // Segunda lectura del mismo codigo: entra directo desde la cache.
  await page.evaluate(() => handleScannedCode('8412345678905'));
  await expect(cards(page)).toHaveCount(2);
});

test('sin desborde horizontal en 320/360/390/480 en claro y oscuro', async ({ page }) => {
  for (const dark of [false, true]) {
    for (const width of [320, 360, 390, 480]) {
      await page.setViewportSize({ width, height: 720 });
      await page.goto('/');
      await page.evaluate((d) => document.body.classList.toggle('dark', d), dark);
      await page.fill('#productName', 'Leche entera del valle');
      await page.click('#detailsToggle');
      await page.fill('#productPrice', '1.20');
      await page.fill('#productName', 'Leche entera del valle');
      await page.focus('#productName');
      await page.keyboard.press('Enter');
      await page.fill('#productName', 'Detergente liquido concentrado');
      await page.fill('#productPrice', '3.49');
      await page.selectOption('#productCategory', 'limpieza');
      await page.fill('#productName', 'Detergente liquido concentrado');
      await page.focus('#productName');
      await page.keyboard.press('Enter');
      // Mover el raton fuera para que no quede un tooltip de hover abierto.
      await page.mouse.move(0, 0);
      const r = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        win: innerWidth,
      }));
      expect(r.doc, `scrollWidth ${width} oscuro=${dark}`).toBeLessThanOrEqual(r.win);
      expect(r.body, `body ${width} oscuro=${dark}`).toBeLessThanOrEqual(r.win);
    }
  }
});
