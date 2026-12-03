// Prepares the Flint Android project. Run by the GitHub build (see .github/workflows/android.yml).
//   node prepare.mjs config   → writes capacitor.config.json with your Flint address
//   node prepare.mjs android  → adds the sign-in link, icons and launch screen to the Android project
import { readFileSync, writeFileSync, cpSync, existsSync } from 'node:fs';

const step = process.argv[2];

if (step === 'config') {
  const owner = (process.env.REPO_OWNER || '').toLowerCase();
  const repo = process.env.REPO_NAME || 'flint';
  let url = (process.env.FLINT_URL || '').trim();
  if (!url) url = repo.toLowerCase() === `${owner}.github.io` ? `https://${owner}.github.io/` : `https://${owner}.github.io/${repo}/`;
  if (!url.endsWith('/')) url += '/';
  const config = {
    appId: 'app.flint.reader',
    appName: 'Flint',
    webDir: 'www',
    server: { url, errorPath: 'offline.html' },
    android: { backgroundColor: '#201c2d', webContentsDebuggingEnabled: false },
    plugins: { CapacitorHttp: { enabled: false } },
  };
  writeFileSync('capacitor.config.json', `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Flint address: ${url}`);
}

if (step === 'android') {
  const manifestPath = 'android/app/src/main/AndroidManifest.xml';
  let m = readFileSync(manifestPath, 'utf8');
  // Microsoft sign-in comes back to the app through flintapp://auth
  if (!m.includes('android:scheme="flintapp"')) {
    const filter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="flintapp" android:host="auth" />
            </intent-filter>
`;
    const at = m.indexOf('</activity>');
    if (at < 0) throw new Error('MainActivity not found in AndroidManifest.xml');
    m = m.slice(0, at) + filter + '        ' + m.slice(at);
  }
  if (!m.includes('windowSoftInputMode')) m = m.replace('android:name=".MainActivity"', 'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"');
  writeFileSync(manifestPath, m);

  // Icons and launch screen
  cpSync('res', 'android/app/src/main/res', { recursive: true });

  // Each build gets a higher version number, so a new app file installs over the old one.
  const gradlePath = 'android/app/build.gradle';
  if (existsSync(gradlePath)) {
    const run = Number(process.env.RUN_NUMBER || 1);
    let gr = readFileSync(gradlePath, 'utf8');
    gr = gr.replace(/versionCode\s+\d+/, `versionCode ${run}`).replace(/versionName\s+"[^"]*"/, `versionName "1.${run}"`);
    writeFileSync(gradlePath, gr);
  }
  console.log('Android project prepared.');
}
