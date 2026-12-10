import fs from 'node:fs';
import path from 'node:path';

// Configura AndroidManifest.xml (CAMERA, allowBackup=false, deep link OAuth),
// build.gradle (versionCode/versionName automáticos + firma release desde env vars)
// e íconos del lanzador usando public/icon-512.png
const androidRoot = path.resolve(process.cwd(), 'android');
const manifestPath = path.join(androidRoot, 'app', 'src', 'main', 'AndroidManifest.xml');
const buildGradlePath = path.join(androidRoot, 'app', 'build.gradle');

if (!fs.existsSync(manifestPath)) {
  console.error('No se encontró AndroidManifest.xml. Ejecutá primero: npx cap add android');
  process.exit(1);
}

// 1) AndroidManifest.xml
let manifest = fs.readFileSync(manifestPath, 'utf8');

if (!manifest.includes('android.permission.CAMERA')) {
  manifest = manifest.replace(
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.CAMERA" />'
  );
}
manifest = manifest.replace(/android:allowBackup="true"/g, 'android:allowBackup="false"');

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
console.log('AndroidManifest.xml actualizado (CAMERA, allowBackup=false, deep link OAuth).');

// 2) android/app/build.gradle: versionCode / versionName automáticos + signingConfigs release
if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, 'utf8');

  const versionCode = parseInt(process.env.ANDROID_VERSION_CODE || '1', 10) || 1;
  const versionName = process.env.ANDROID_VERSION_NAME || `1.0.${versionCode}`;

  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);

  if (!gradle.includes('signingConfigs')) {
    const replacement = `    signingConfigs {
        release {
            if (System.getenv("ALCER_KEYSTORE_PATH")) {
                storeFile file(System.getenv("ALCER_KEYSTORE_PATH"))
                storeType "PKCS12"
                storePassword System.getenv("ALCER_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ALCER_KEY_ALIAS")
                keyPassword System.getenv("ALCER_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            if (System.getenv("ALCER_KEYSTORE_PATH")) {
                signingConfig signingConfigs.release
            }`;

    gradle = gradle.replace(/    buildTypes \{\r?\n        release \{/, replacement);
  }

  fs.writeFileSync(buildGradlePath, gradle, 'utf8');
  console.log(`build.gradle actualizado (versionCode=${versionCode}, versionName=${versionName}, signingConfigs release).`);
}

// 3) Íconos de Alcer para el launcher de Android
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
