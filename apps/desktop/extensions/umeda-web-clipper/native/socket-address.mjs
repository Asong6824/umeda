import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function clipperAddress(profile) {
  // Keep the path below macOS sockaddr_un's 104-byte limit. The app and Chrome
  // may start with different TMPDIR values, so use the same OS-local base.
  const directory = join('/tmp', 'umeda-web-clipper-' + process.getuid());
  const id = createHash('sha256').update(profile).digest('hex').slice(0, 32);
  return { directory, socketPath: join(directory, id + '.sock') };
}
