import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Fija versionName y versionCode de Android a partir de package.json.
 *
 * package.json es la unica fuente de la version visible. El template de
 * Capacitor trae versionName "1.0" y versionCode 1, y si no se tocan, cada APK
 * se instala como si fuera la primera version aunque la app haya cambiado.
 *
 * Formula del versionCode: mayor*10000 + menor*100 + parche.
 *   2.1.0 -> 20100
 *
 * Uso:
 *   node tools/set-android-version.mjs android/app/build.gradle [package.json]
 */

const [rutaGradleArg, rutaPackageArg] = process.argv.slice(2);
if (!rutaGradleArg) {
  console.error('uso: node tools/set-android-version.mjs <build.gradle> [package.json]');
  process.exit(1);
}

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rutaGradle = resolve(rutaGradleArg);
const rutaPackage = rutaPackageArg ? resolve(rutaPackageArg) : join(raiz, 'package.json');

function calcularVersionCode(version) {
  const partes = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!partes) {
    throw new Error(`version de package.json invalida: "${version}" (se espera X.Y.Z)`);
  }
  const [mayor, menor, parche] = partes.slice(1).map(Number);
  if (menor > 99 || parche > 99) {
    throw new Error(`version "${version}": menor y parche deben estar entre 0 y 99`);
  }
  return mayor * 10000 + menor * 100 + parche;
}

try {
  const paquete = JSON.parse(readFileSync(rutaPackage, 'utf8'));
  const versionName = paquete.version;
  if (typeof versionName !== 'string') {
    throw new Error('package.json no tiene campo version');
  }
  const versionCode = calcularVersionCode(versionName);

  let gradle = readFileSync(rutaGradle, 'utf8');
  const coincideCode = gradle.match(/versionCode\s+\d+/g) || [];
  const coincideName = gradle.match(/versionName\s+"[^"]*"/g) || [];
  if (coincideCode.length !== 1 || coincideName.length !== 1) {
    throw new Error(
      `${rutaGradle}: se esperaba exactamente un versionCode y un versionName ` +
      `(encontrados ${coincideCode.length} y ${coincideName.length})`
    );
  }

  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

  const esperadoCode = new RegExp(`versionCode ${versionCode}(?!\\d)`);
  const esperadoName = `versionName "${versionName}"`;
  if (!esperadoCode.test(gradle) || !gradle.includes(esperadoName)) {
    throw new Error('no se pudieron escribir versionCode/versionName en build.gradle');
  }

  writeFileSync(rutaGradle, gradle, 'utf8');
  console.log(`ok  ${rutaGradle}: versionName "${versionName}", versionCode ${versionCode}`);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
