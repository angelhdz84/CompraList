import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { skipOnboardingFlag, bloquearFuentesRemotas } from './helpers.js';

// Cubre las funciones nuevas del rediseno "la lista primero":
// anadir con Enter, autocompletar, modo compra agrupado, repetir compra,
// foto con formulario manual y anchos sin desborde.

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

const pngPixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z7ZkAAAAASUVORK5CYII=', 'base64');

async function addPhotoProduct(page, name, price = '1.50') {
  await page.click('#photoBtn');
  await expect(page.locator('#photoModal')).toHaveClass(/active/);
  await page.setInputFiles('#photoInput', { name: 'producto.png', mimeType: 'image/png', buffer: pngPixel });
  await expect(page.locator('#photoPreviewWrap')).toBeVisible();
  await page.fill('#photoName', name);
  await page.fill('#photoPrice', price);
  await page.click('[onclick="confirmPhotoProduct()"]');
  await expect(page.locator('#photoModal')).not.toHaveClass(/active/);
}

test('foto: guarda referencia en IndexedDB, muestra miniatura y persiste tras recargar', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#photoHint')).toContainText('referencia');
  await page.click('#photoBtn');
  await expect(page.locator('#photoModal')).toHaveClass(/active/);
  await expect(page.locator('#photoPreviewWrap')).toBeHidden();

  await page.setInputFiles('#photoInput', { name: 'producto.png', mimeType: 'image/png', buffer: pngPixel });
  await expect(page.locator('#photoPreviewWrap')).toBeVisible();
  await expect(page.locator('#photoPreview')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('#photoPickLabel')).toHaveText('Cambiar foto');
  await expect(page.locator('#photoName')).toBeFocused();

  await page.fill('#photoName', 'Galletas');
  await expect(page.locator('#photoHint')).toContainText('Foto lista');
  await page.fill('#photoPrice', '1,50');
  await page.selectOption('#photoCategory', 'alimentos');
  await page.click('[onclick="confirmPhotoProduct()"]');
  await expect(page.locator('#photoModal')).not.toHaveClass(/active/);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator('.product-name')).toHaveText('Galletas');
  await expect(cards(page).first().locator('.total-price')).toHaveText('$1.50');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  await expect(cards(page).first().locator('.photo-thumb img')).toHaveAttribute('src', /^blob:/);

  // La lista solo guarda el id; el blob vive en IndexedDB y no como data URL.
  const stored = await page.evaluate(() => localStorage.getItem(`compralist_${getLocalDate()}`));
  expect(stored).toContain('"photoId":"ph_');
  expect(stored).not.toContain('data:image');
  await expect.poll(() => page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open('compralist_photos');
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const counts = await new Promise((res, rej) => {
      const tx = db.transaction(['photos', 'refs'], 'readonly');
      const p = tx.objectStore('photos').count();
      const r = tx.objectStore('refs').count();
      tx.oncomplete = () => res({ photos: p.result, refs: r.result });
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return counts;
  })).toEqual({ photos: 1, refs: 1 });

  // Recargar conserva la miniatura y pulsarla abre la foto grande.
  await page.reload();
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  await cards(page).first().locator('.photo-thumb').click();
  await expect(page.locator('#photoViewerModal')).toHaveClass(/active/);
  await expect(page.locator('#photoViewerTitle')).toHaveText('Galletas');
  await expect(page.locator('#photoViewerImg')).toHaveAttribute('src', /^blob:/);
  await page.click('#photoViewerModal .close-btn');
  await expect(page.locator('#photoViewerModal')).not.toHaveClass(/active/);

  // El modal de alta vuelve limpio, sin arrastrar la captura anterior.
  await page.click('#photoBtn');
  await expect(page.locator('#photoPreviewWrap')).toBeHidden();
  await expect(page.locator('#photoPreview')).not.toHaveAttribute('src', /blob:/);
  await expect(page.locator('#photoName')).toHaveValue('');
  await expect(page.locator('#photoPrice')).toHaveValue('');
  await expect(page.locator('#photoPickLabel')).toHaveText('Tomar foto');
});

test('foto: hereda la referencia por nombre normalizado y compara la nueva captura', async ({ page }) => {
  await page.goto('/');
  await addPhotoProduct(page, 'Plátano', '1.50');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  const firstPhotoId = await page.evaluate(() => state.products[0].photoId);
  expect(firstPhotoId).toMatch(/^ph_/);

  // Otro producto con el mismo nombre normalizado hereda la foto de referencia.
  await addWithEnter(page, 'PLATANO', '1.70');
  await expect(cards(page)).toHaveCount(2);
  const ids = await page.evaluate(() => state.products.map((p) => p.photoId));
  expect(ids).toEqual([firstPhotoId, firstPhotoId]);
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();

  // Con referencia guardada, el modal muestra comparación lado a lado.
  await page.click('#photoBtn');
  await page.fill('#photoName', 'platano');
  await expect(page.locator('#photoRefWrap')).toBeVisible();
  await expect(page.locator('#photoRefImg')).toHaveAttribute('src', /^blob:/);
  await page.setInputFiles('#photoInput', { name: 'nueva.png', mimeType: 'image/png', buffer: pngPixel });
  await expect(page.locator('#photoPreviewWrap')).toBeVisible();
  await expect(page.locator('#photoHint')).toContainText('Compara');
  const boxes = await page.evaluate(() => {
    const a = document.getElementById('photoRefWrap').getBoundingClientRect();
    const b = document.getElementById('photoPreviewWrap').getBoundingClientRect();
    return { ax: a.left, ay: a.top, bx: b.left, by: b.top };
  });
  expect(boxes.bx).toBeGreaterThan(boxes.ax);
  expect(Math.abs(boxes.by - boxes.ay)).toBeLessThan(4);

  await page.fill('#photoPrice', '2.00');
  await page.click('[onclick="confirmPhotoProduct()"]');
  await expect(page.locator('#photoModal')).not.toHaveClass(/active/);
  await expect(cards(page)).toHaveCount(3);
  const after = await page.evaluate(async () => {
    await photosReady;
    const refs = await new Promise((res, rej) => {
      const req = indexedDB.open('compralist_photos');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('refs', 'readonly');
        const get = tx.objectStore('refs').get('platano');
        tx.oncomplete = () => { db.close(); res(get.result); };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
    return { ids: state.products.map((p) => p.photoId), ref: peekPhotoRef('PLATANO'), refs };
  });
  expect(after.ids[0]).not.toBe(firstPhotoId);
  expect(new Set(after.ids).size).toBe(2);
  expect(after.ref).toBe(after.ids[0]);
  expect(after.refs.photoId).toBe(after.ids[0]);
});

test('foto: editar cambia o quita la foto y eliminar conserva el deshacer', async ({ page }) => {
  await page.goto('/');
  await addPhotoProduct(page, 'Leche', '1.20');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  const firstId = await page.evaluate(() => state.products[0].photoId);

  await cards(page).first().locator('.row-menu-btn').click();
  await cards(page).first().locator('.row-menu .action-btn.edit').click();
  await expect(page.locator('#editModal')).toHaveClass(/active/);
  await expect(page.locator('#editPhotoCurrentWrap')).toBeVisible();
  await expect(page.locator('#editPhotoCurrentImg')).toHaveAttribute('src', /^blob:/);

  await page.setInputFiles('#editPhotoInput', { name: 'nueva.png', mimeType: 'image/png', buffer: pngPixel });
  await expect(page.locator('#editPhotoNewWrap')).toBeVisible();
  await expect(page.locator('#editPhotoCurrentWrap')).toBeVisible();
  await expect(page.locator('#editPhotoHint')).toContainText('Compara');
  await page.click('[onclick="saveEdit()"]');
  await expect(page.locator('#editModal')).not.toHaveClass(/active/);
  await expect.poll(() => page.evaluate(() => state.products[0].photoId)).not.toBe(firstId);
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();

  await cards(page).first().locator('.row-menu-btn').click();
  await cards(page).first().locator('.row-menu .action-btn.edit').click();
  await page.click('#editPhotoRemoveBtn');
  await expect(page.locator('#editPhotoCurrentWrap')).toBeHidden();
  await page.click('[onclick="saveEdit()"]');
  await expect(page.locator('#editModal')).not.toHaveClass(/active/);
  await expect(cards(page).first().locator('.photo-thumb')).toHaveCount(0);
  expect(await page.evaluate(() => state.products[0].photoId)).toBeNull();
  expect(await page.evaluate(() => peekPhotoRef('Leche'))).toBeNull();

  // Eliminar un producto con foto y deshacer restaura la miniatura.
  await addPhotoProduct(page, 'Pan', '0.80');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  await cards(page).first().locator('.row-menu-btn').click();
  await cards(page).first().locator('.row-menu .action-btn.delete').click();
  await expect(cards(page)).toHaveCount(1);
  await page.click('.toast-action');
  const restored = cards(page).filter({ hasText: 'Pan' });
  await expect(restored).toHaveCount(1);
  await expect(restored.locator('.photo-thumb')).toBeVisible();
});

test('foto: exportar e importar incluye la imagen en base64', async ({ page }) => {
  test.slow();
  await page.goto('/');
  await addPhotoProduct(page, 'Galletas', '1.50');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();

  await page.click('#menuBtn');
  await page.click('#appMenu [onclick*="openConfig()"]');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    page.click('[onclick="exportData()"]'),
  ]);
  const raw = await readFile(await download.path(), 'utf8');
  const backup = JSON.parse(raw);
  expect(backup.version).toBe(3);
  const photoIds = Object.keys(backup.photos);
  expect(photoIds).toHaveLength(1);
  expect(backup.photos[photoIds[0]].type).toBe('image/jpeg');
  expect(backup.photos[photoIds[0]].data.length).toBeGreaterThan(20);
  expect(backup.photos[photoIds[0]].thumb.length).toBeGreaterThan(20);
  const listKey = Object.keys(backup.lists)[0];
  expect(backup.lists[listKey].products[0].photoId).toBe(photoIds[0]);

  // Limpiar lista y almacén de fotos deja el escenario listo para importar.
  await page.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem('compralist_onboarding', 'true');
    const db = await new Promise((res, rej) => {
      const req = indexedDB.open('compralist_photos');
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction(['photos', 'refs'], 'readwrite');
      tx.objectStore('photos').clear();
      tx.objectStore('refs').clear();
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });
  await page.reload();
  await expect(cards(page)).toHaveCount(0);

  await page.click('#menuBtn');
  await page.click('#appMenu [onclick*="openConfig()"]');
  const chooserPromise = page.waitForEvent('filechooser');
  await page.click('[onclick="importData()"]');
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(raw, 'utf8') });
  await expect(page.locator('#toast')).toContainText('lista(s) importada');
  await page.keyboard.press('Escape');
  await expect(cards(page).first().locator('.product-name')).toHaveText('Galletas');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  await page.reload();
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
});

test('miniatura de foto sin desborde horizontal en 320/360/390/480 en claro y oscuro', async ({ page }) => {
  await page.goto('/');
  await addPhotoProduct(page, 'Detergente liquido concentrado con foto', '3.49');
  await expect(cards(page).first().locator('.photo-thumb')).toBeVisible();
  for (const dark of [false, true]) {
    for (const width of [320, 360, 390, 480]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate((d) => document.body.classList.toggle('dark', d), dark);
      await page.mouse.move(0, 0);
      const r = await page.evaluate(() => {
        const card = document.querySelector('#productList .product-card');
        return {
          doc: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
          win: innerWidth,
          cardRight: card ? card.getBoundingClientRect().right : 0,
        };
      });
      expect(r.doc, `scrollWidth ${width} oscuro=${dark}`).toBeLessThanOrEqual(r.win);
      expect(r.body, `body ${width} oscuro=${dark}`).toBeLessThanOrEqual(r.win);
      expect(r.cardRight, `card ${width} oscuro=${dark}`).toBeLessThanOrEqual(r.win);
    }
  }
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
