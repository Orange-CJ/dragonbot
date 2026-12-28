import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rmdir, stat, unlink, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {localRoot, modelRoot, projectRoot} from '../src/paths.mjs';
import {download} from './setup/files.mjs';
import {installDeps, npmRunner} from './setup/npm.mjs';

const revision = '75c43b069aac4d136ba6bc1122f995fedcfd2781';
const origin = 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/' + revision + '/';
const manifest = [
  ['LICENSE', 1065, '587a673933425dbc36ec61268d3b954051b2d3ef3c9b322ede357976055ffdd5'],
  ['tokenizer.json', 439125, '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26'],
  ['tokenizer_config.json', 367, 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a'],
  ['onnx/model_quantized.onnx', 24010842, '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc']
];

function verify(bytes, path, size, hash) {
  if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== hash) {
    throw Error('内容与锁定的模型版本不一致，已停止安装。文件 ' + path);
  }
}

async function install(from) {
  const parent = dirname(modelRoot);
  await mkdir(parent, {recursive: true});
  const staging = await mkdtemp(join(parent, '.bge-'));
  const created = [];
  try {
    for (const [path, size, hash] of manifest) {
      const name = path.split('/').at(-1);
      const license = name === 'LICENSE';
      const dest = join(staging, name);
      if (!license && !from) {
        created.push(dest + '.part');
        await download({url: origin + path, file: dest, hash, size});
      } else {
        const bytes = await readFile(license ? new URL('../src/memory/engine/BGE-LICENSE.txt', import.meta.url) : join(from, name));
        verify(bytes, path, size, hash);
        await writeFile(dest, bytes, {flag: 'wx'});
      }
      created.push(dest);
    }
    await rename(staging, modelRoot);
  } catch (error) {
    for (const file of created) await unlink(file).catch(() => {});
    await rmdir(staging).catch(() => {});
    throw error;
  }
}

async function main(args) {
  const withDeps = args[0] === '--with-deps';
  if (withDeps) args = args.slice(1);
  const check = args.length === 1 && args[0] === '--check';
  const from = args.length === 2 && args[0] === '--from' && args[1] ? resolve(args[1]) : null;
  if (args.length && !check && !from) throw Error('用法为 node scripts/setup-memory.mjs [--check | --from 目录]');
  if (withDeps && !check) installDeps(join(projectRoot, 'src', 'memory', 'engine'), npmRunner(localRoot), localRoot);
  const current = await stat(modelRoot).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!current) {
    if (check) throw Error('尚未安装 BGE，请运行 npm run setup:memory');
    await install(from);
  }
  // Never replace an existing directory or start inference on an unverified model.
  for (const [path, size, hash] of manifest) {
    verify(await readFile(join(modelRoot, path.split('/').at(-1))), path, size, hash);
  }
  const {encode} = await import('../src/memory/engine/encoder.mjs');
  const [row] = await encode(['星星']);
  if (row.length !== 512 || !row.every(Number.isFinite)) throw Error('向量输出异常');
  console.log('本地 BGE 校验通过，CPU 推理正常。');
}
main(process.argv.slice(2)).catch(error => {
  console.error('向量检索未就绪。' + error.message);
  process.exitCode = 1;
});
