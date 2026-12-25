import {existsSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Paths are independent of the working directory chosen by the Windows launcher.
export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
// The installed panel and the isolated test runner pass an explicit local
// directory. A normal source checkout keeps using its own ignored local/.
export const localRoot = isAbsolute(process.env.ASTRA_QQ_LOCAL ?? '')
  ? process.env.ASTRA_QQ_LOCAL : join(projectRoot, 'local');
export const modelRoot = join(localRoot, 'models', 'bge-small-zh-v1.5');
export const tunnelExe = join(localRoot, 'bin', 'cloudflared.exe');
export const tunnelSha256 = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264';
export const ffmpegSha256 = 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07';
// Only this synthetic clip is part of DragonBot. User references stay local.
export const silverDragon = Object.freeze({
  asset:'assets/voices/iro.wav',size:1271118,
  sha256:'920f9791868a5b290f9c20ee8158a8310649140b1d509cf75e4daba7f5695548'
});

export function promptFile(name, root) {
  const personal = join(root ? join(root, 'local') : localRoot, 'prompts', name);
  return existsSync(personal) ? personal : join(root ?? projectRoot, 'prompts', name);
}
