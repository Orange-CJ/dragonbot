import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Paths are independent of the working directory chosen by the Windows launcher.
export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export const localRoot = join(projectRoot, 'local');
export const modelRoot = join(localRoot, 'models', 'bge-small-zh-v1.5');
export const tunnelExe = join(localRoot, 'bin', 'cloudflared.exe');
export const tunnelSha256 = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264';

export function promptFile(name, root = projectRoot) {
  const personal = join(root, 'local', 'prompts', name);
  return existsSync(personal) ? personal : join(root, 'prompts', name);
}
