import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const modelRoot = path.join(root, 'models', 'bge-small-zh-v1.5');
const origin = 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/';
const files = [
  { name: 'vocab.txt' },
  { name: 'onnx/model_quantized.onnx',
    sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc' }
];

function hash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

for (const file of files) {
  const destination = path.join(modelRoot, file.name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (fs.existsSync(destination) &&
      (!file.sha256 || hash(destination) === file.sha256)) {
    console.log('已就绪：' + file.name);
    continue;
  }
  const response = await fetch(origin + file.name, {
    signal: AbortSignal.timeout(180_000)
  });
  if (!response.ok || !response.body) {
    throw new Error('下载失败 ' + file.name + '，HTTP ' + response.status);
  }
  const temporary = destination + '.download';
  try {
    await pipeline(response.body, fs.createWriteStream(temporary));
    if (file.sha256 && hash(temporary) !== file.sha256) {
      throw new Error(file.name + ' 的 SHA-256 校验失败');
    }
    fs.renameSync(temporary, destination);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  console.log('已下载：' + file.name);
}
console.log('离线模型文件已准备好。');
