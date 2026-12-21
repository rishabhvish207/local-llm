import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const archive = '.cache/llama-android.tar.gz';
const source = '.cache/llama.cpp-b12900';
const assets = 'android/app/src/main/assets';
const ndk = process.env.ANDROID_NDK_HOME ?? '.cache/ndk/android-ndk-r28c';
const cmake = process.env.CMAKE_BIN ?? '.cache/cmake/bin';
const run = (file, args) => execFileSync(file, args, { stdio: 'inherit' });
mkdirSync('.cache', { recursive: true });
mkdirSync(assets, { recursive: true });
if (!existsSync(archive)) run('curl', ['-fLsS', '--retry', '3', 'https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/b12900', '-o', archive]);
if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== '8ed8e242573341e68007cbe24d739c9c7ae208133abcde90c6e23ba3a4f065e9') {
  throw new Error('Unexpected llama.cpp archive checksum');
}
if (!existsSync(source + '/include/llama.h')) run('tar', ['-xf', archive, '-C', '.cache']);
copyFileSync(source + '/LICENSE', assets + '/llama-LICENSE.txt');
const suffix = process.platform === 'win32' ? '.exe' : '';
for (const abi of ['x86_64', 'arm64-v8a']) {
  const dir = '.cache/android-' + abi;
  const jni = 'android/app/src/main/jniLibs/' + abi;
  mkdirSync(jni, { recursive: true });
  const compiler = join(cmake, 'cmake' + suffix);
  run(compiler, ['-S', 'android/native', '-B', dir, '-G', 'Ninja',
    '-DCMAKE_MAKE_PROGRAM=' + resolve(cmake, 'ninja' + suffix).replaceAll('\\', '/'),
    '-DCMAKE_TOOLCHAIN_FILE=' + resolve(ndk, 'build/cmake/android.toolchain.cmake').replaceAll('\\', '/'),
    '-DANDROID_ABI=' + abi, '-DANDROID_PLATFORM=android-29', '-DANDROID_STL=c++_static', '-DCMAKE_BUILD_TYPE=Release']);
  run(compiler, ['--build', dir, '--target', 'inference', '--parallel', '5']);
  copyFileSync(dir + '/libinference.so', jni + '/libinference.so');
}
await build({ entryPoints: ['src/mobile/app.tsx'], bundle: true, minify: true, outfile: assets + '/app.js', target: 'chrome100' });
copyFileSync('src/mobile/index.html', assets + '/index.html');
