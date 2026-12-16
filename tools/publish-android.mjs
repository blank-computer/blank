// Builds and offers the phone app in one step: `node tools/publish-android.mjs` runs Gradle's assembleRelease (Java
// from JAVA_HOME, else mise's temurin-21; the key from the default in app/build.gradle.kts), or, given an APK, offers
// that one. Copies it to $BLANK_HOME/app/android.apk and writes android.json beside it from the version Gradle
// wrote next to the APK; the server serves both at /app/ behind the secret, and the app offers it when it is newer.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { root } from '../home.mjs';

const android = join(import.meta.dirname, '../shell/android');
let apk = process.argv[2];
if (!apk) {
  const env = { ...process.env };
  env.JAVA_HOME ||= execFileSync('mise', ['where', 'java@temurin-21'], { encoding: 'utf8' }).trim();
  execFileSync('nice', ['-n', '10', './gradlew', '-q', 'assembleRelease'], { cwd: android, env, stdio: 'inherit' });
  apk = join(android, 'app/build/outputs/apk/release/app-release.apk');
}
const { versionCode, versionName } = JSON.parse(readFileSync(join(dirname(apk), 'output-metadata.json'), 'utf8')).elements[0];
const dir = join(root, 'app');
mkdirSync(dir, { recursive: true, mode: 0o700 });
// The APK first, the json last: the app is never offered a version whose file is not yet there.
copyFileSync(apk, join(dir, 'android.apk.part'));
renameSync(join(dir, 'android.apk.part'), join(dir, 'android.apk'));
const about = { versionCode, versionName, size: statSync(join(dir, 'android.apk')).size };
writeFileSync(join(dir, 'android.json.part'), JSON.stringify(about));
renameSync(join(dir, 'android.json.part'), join(dir, 'android.json'));
console.log(`published ${versionName} (${versionCode}), ${about.size} bytes, in ${dir}`);
