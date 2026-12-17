/**
 * Load the real `dsh-session` class from the local DeepSeek Harness
 * installation for the tests. DSH installs differ per machine, so the path is
 * never hard-coded: set `DSH_SESSION_MODULE` to the installed
 * `.../dsh-session/lib/index.js` file.
 */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.DSH_SESSION_MODULE;
if (modulePath === undefined || modulePath.trim() === '') {
  throw new Error('Set DSH_SESSION_MODULE to the installed dsh-session/lib/index.js before running the tests.');
}
if (!existsSync(modulePath)) {
  throw new Error(`DSH_SESSION_MODULE does not exist: ${modulePath}`);
}

const { Session } = await import(pathToFileURL(modulePath).href);
export { Session };
