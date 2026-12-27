import { readFileSync, writeFileSync } from 'node:fs';

/**
 * Declara la consulta de visibilidad para la camara del sistema en el
 * AndroidManifest.xml generado por Capacitor.
 *
 * En Android 11+ (API 30+) la visibilidad de paquetes oculta las apps de camara
 * a resolveActivity() si el manifiesto no declara <queries>. El
 * BridgeWebChromeClient de Capacitor resuelve ACTION_IMAGE_CAPTURE antes de
 * lanzar la camara; si resolveActivity() devuelve null, cae a showFilePicker()
 * y el input de foto abre la galeria en vez de la camara.
 *
 * El plugin oficial @capacitor/camera declara exactamente este <queries>, y no
 * hace falta permiso CAMERA porque la foto la toma otra app del sistema.
 *
 * Uso:
 *   node tools/patch-android-manifest.mjs android/app/src/main/AndroidManifest.xml
 */

const ruta = process.argv[2];
if (!ruta) {
  console.error('uso: node tools/patch-android-manifest.mjs <AndroidManifest.xml>');
  process.exit(1);
}

const ACCION = 'android.media.action.IMAGE_CAPTURE';
const BLOQUE = [
  '    <queries>',
  '        <intent>',
  `            <action android:name="${ACCION}" />`,
  '        </intent>',
  '    </queries>',
  '',
].join('\n');

try {
  const original = readFileSync(ruta, 'utf8');

  if (original.includes(ACCION)) {
    console.log(`ok  ${ruta} ya declara ${ACCION}`);
    process.exit(0);
  }

  let actualizado;
  if (/<queries[\s>]/.test(original)) {
    actualizado = original.replace(
      /<queries(\s[^>]*)?>/,
      (apertura) => `${apertura}\n    <intent>\n        <action android:name="${ACCION}" />\n    </intent>`
    );
  } else {
    if (!original.includes('<application')) {
      console.error(`ERROR: ${ruta} no contiene <application>`);
      process.exit(1);
    }
    actualizado = original.replace(
      /([ \t]*)<application/,
      (bloque) => `${BLOQUE}${bloque}`
    );
  }

  if (!actualizado.includes(ACCION)) {
    console.error('ERROR: no se pudo insertar la consulta de camara');
    process.exit(1);
  }

  writeFileSync(ruta, actualizado, 'utf8');
  console.log(`ok  ${ruta} declara ${ACCION}`);
} catch (error) {
  console.error('ERROR: ' + error.message);
  process.exit(1);
}
