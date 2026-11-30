// Run by `npm ci` / `npm install` ("prepare"): points git at the repository's own hooks (.githooks/, the pre-push check - docs/howto/git.md),
// so every clone gets them without anyone remembering. Outside a git clone (a source archive, a build machine) it does nothing and
// never fails the install.
const { execFileSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root, stdio: 'ignore' });
} catch {
  // not a git clone, or no git: nothing to install
}
