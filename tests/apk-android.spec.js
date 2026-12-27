import { test, expect } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const node = (script, ...args) => execFileSync(process.execPath, [join(raiz, script), ...args], { encoding: 'utf8' });

const MANIFIESTO = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:allowBackup="true">
        <activity android:name=".MainActivity" />
    </application>
</manifest>
`;

const GRADLE = `apply plugin: 'com.android.application'

android {
    namespace "com.getcapacitor.myapp"
    defaultConfig {
        applicationId "com.getcapacitor.app"
        versionCode 1
        versionName "1.0"
    }
}
`;

test('el parche declara IMAGE_CAPTURE en el manifiesto sin pedir permiso CAMERA', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  const ruta = join(dir, 'AndroidManifest.xml');
  writeFileSync(ruta, MANIFIESTO);

  node('tools/patch-android-manifest.mjs', ruta);
  const contenido = readFileSync(ruta, 'utf8');

  expect(contenido).toContain('<queries>');
  expect(contenido).toContain('android.media.action.IMAGE_CAPTURE');
  expect(contenido).not.toContain('android.permission.CAMERA');
  expect(contenido.indexOf('<queries>'), 'la consulta va antes de <application>').toBeLessThan(
    contenido.indexOf('<application')
  );
  expect(contenido).toMatch(
    /<queries>\s*<intent>\s*<action android:name="android\.media\.action\.IMAGE_CAPTURE" \/>\s*<\/intent>\s*<\/queries>\s*<application/
  );
  expect(contenido.match(/android\.media\.action\.IMAGE_CAPTURE/g)).toHaveLength(1);

  // Ejecutarlo otra vez no duplica nada.
  node('tools/patch-android-manifest.mjs', ruta);
  expect(readFileSync(ruta, 'utf8')).toBe(contenido);
});

test('el parche conserva las consultas que ya existan y es idempotente', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  const ruta = join(dir, 'AndroidManifest.xml');
  writeFileSync(ruta, `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <queries>
        <intent>
            <action android:name="android.intent.action.VIEW" />
        </intent>
    </queries>
    <application android:allowBackup="true" />
</manifest>
`);

  node('tools/patch-android-manifest.mjs', ruta);
  const contenido = readFileSync(ruta, 'utf8');

  expect(contenido).toContain('android.intent.action.VIEW');
  expect(contenido).toContain('android.media.action.IMAGE_CAPTURE');
  expect(contenido.match(/<queries>/g)).toHaveLength(1);
  expect(contenido.match(/android\.media\.action\.IMAGE_CAPTURE/g)).toHaveLength(1);

  node('tools/patch-android-manifest.mjs', ruta);
  expect(readFileSync(ruta, 'utf8')).toBe(contenido);
});

test('el parche falla si el manifiesto no tiene <application>', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  const ruta = join(dir, 'AndroidManifest.xml');
  writeFileSync(ruta, '<manifest />\n');

  const res = spawnSync(process.execPath, [join(raiz, 'tools/patch-android-manifest.mjs'), ruta], { encoding: 'utf8' });
  expect(res.status).not.toBe(0);
  expect(readFileSync(ruta, 'utf8')).toBe('<manifest />\n');
});

test('fija versionName y versionCode desde package.json de forma idempotente', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gradle-'));
  const gradle = join(dir, 'build.gradle');
  const pkg = join(dir, 'package.json');
  writeFileSync(gradle, GRADLE);
  writeFileSync(pkg, JSON.stringify({ version: '3.4.5' }));

  node('tools/set-android-version.mjs', gradle, pkg);
  const contenido = readFileSync(gradle, 'utf8');

  expect(contenido).toContain('versionCode 30405');
  expect(contenido).toContain('versionName "3.4.5"');
  expect(contenido).toContain('applicationId "com.getcapacitor.app"');
  expect(contenido).toContain('namespace "com.getcapacitor.myapp"');

  node('tools/set-android-version.mjs', gradle, pkg);
  expect(readFileSync(gradle, 'utf8')).toBe(contenido);
});

test('el script de version rechaza una version que no sea X.Y.Z', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gradle-'));
  const gradle = join(dir, 'build.gradle');
  const pkg = join(dir, 'package.json');
  writeFileSync(gradle, GRADLE);
  writeFileSync(pkg, JSON.stringify({ version: '2.1' }));

  const res = spawnSync(process.execPath, [join(raiz, 'tools/set-android-version.mjs'), gradle, pkg], { encoding: 'utf8' });
  expect(res.status).not.toBe(0);
  expect(readFileSync(gradle, 'utf8')).toBe(GRADLE);
});

test('el workflow parchea manifiesto y version antes de compilar y verifica el APK', () => {
  const yml = readFileSync(join(raiz, '.github', 'workflows', 'apk.yml'), 'utf8');

  expect(yml).toMatch(/permissions:\s*\n\s+contents: write/);

  const compilar = yml.indexOf('./gradlew --no-daemon assembleRelease');
  const manifiesto = yml.indexOf('node tools/patch-android-manifest.mjs');
  const version = yml.indexOf('node tools/set-android-version.mjs');
  expect(compilar).toBeGreaterThan(-1);
  expect(manifiesto).toBeGreaterThan(-1);
  expect(version).toBeGreaterThan(-1);
  expect(manifiesto, 'el manifiesto se parchea antes de compilar').toBeLessThan(compilar);
  expect(version, 'la version se fija antes de compilar').toBeLessThan(compilar);

  expect(yml).toContain("grep -F 'android.media.action.IMAGE_CAPTURE' /tmp/manifiesto.txt");
  expect(yml).toContain('aapt2');
  expect(yml).toContain("versionName='$VERSION_NAME_GRADLE'");
  expect(yml).toContain("versionCode='$VERSION_CODE_GRADLE'");

  expect(yml).toContain("RELEASE_TAG: 'apk-latest'");
  expect(yml).toContain("APK_ASSET: 'CompraLIST.apk'");
  const publicar = yml.indexOf('gh release upload');
  expect(publicar).toBeGreaterThan(compilar);
  expect(yml).toContain('--clobber');
  expect(yml).toContain('releases/download/$RELEASE_TAG/$APK_ASSET');
});

test('el QR fijo de descarga esta versionado en la raiz como PNG', () => {
  const ruta = join(raiz, 'qr-apk.png');
  expect(existsSync(ruta), 'falta qr-apk.png').toBe(true);
  const datos = readFileSync(ruta);
  expect(datos.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  expect(datos.length).toBeGreaterThan(500);
});
