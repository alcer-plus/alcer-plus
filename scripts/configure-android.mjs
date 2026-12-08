import fs from 'node:fs';
import path from 'node:path';

// Configura AndroidManifest.xml (permiso CAMERA + deep link OAuth com.alcer.plus://auth-callback)
// e íconos del lanzador usando public/icon-192.png y public/icon-512.png
const androidRoot = path.resolve(process.cwd(), 'android');
const manifestPath = path.join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');

if (!fs.existsSync(manifestPath)) {
  console.error('No se encontró AndroidManifest.xml. Ejecutá primero: npx cap add android');
  process.exit(1);
}

let manifest = fs.readFileSync(manifestPath, 'utf8');

// 1) Permiso de cámara para el escáner QR y desactivar allowBackup (protege tokens de sesión)
if (!manifest.includes('android.permission.CAMERA')) {
  manifest = manifest.replace(
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.CAMERA" />'
  );
}
manifest = manifest.replace(/android:allowBackup="true"/g, 'android:allowBackup="false"');

// 2) Deep link OAuth com.alcer.plus://auth-callback dentro de MainActivity
if (!manifest.includes('android:scheme="com.alcer.plus"')) {
  const intentFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.alcer.plus" android:host="auth-callback" />
            </intent-filter>
        </activity>`;
  manifest = manifest.replace('</activity>', intentFilter);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('AndroidManifest.xml actualizado (CAMERA + deep link com.alcer.plus://auth-callback).');

// 3) Copiar ícono de Alcer a mipmap para el launcher de Android
const iconSrc = path.resolve(process.cwd(), 'public', 'icon-512.png');
if (fs.existsSync(iconSrc)) {
  const resDir = path.join(androidRoot, 'app', 'src', 'main', 'res');
  const mipmapDirs = ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi'];
  for (const dir of mipmapDirs) {
    const targetDir = path.join(resDir, dir);
    if (fs.existsSync(targetDir)) {
      fs.copyFileSync(iconSrc, path.join(targetDir, 'ic_launcher.png'));
      fs.copyFileSync(iconSrc, path.join(targetDir, 'ic_launcher_round.png'));
      fs.copyFileSync(iconSrc, path.join(targetDir, 'ic_launcher_foreground.png'));
    }
  }
  console.log('Íconos de Alcer copiados a carpetas mipmap.');
}
