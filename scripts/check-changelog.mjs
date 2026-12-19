// CHANGELOG.md can take the next change and describes this release: an Unreleased section exists, and the version
// in package.json has its own dated entry. 0.0.0 is the version before the first release and needs no entry.
//
// Runs as `npm run check`, and in CI.

import { readFile } from 'node:fs/promises';

const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const failures = [];
if (!/^## \[Unreleased\]/m.test(changelog)) {
    failures.push('CHANGELOG.md has no "## [Unreleased]" section for the next change to go under.');
}
if (version !== '0.0.0' && !new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\] — \\d{4}-\\d{2}-\\d{2}`, 'm').test(changelog)) {
    failures.push(`CHANGELOG.md has no "## [${version}] — YYYY-MM-DD" entry for the version in package.json.`);
}

if (failures.length) {
    console.error(`Changelog check failed:\n  ${failures.join('\n  ')}\nSee CONTRIBUTING.md, Releasing.`);
    process.exit(1);
}
console.log(version === '0.0.0'
    ? 'CHANGELOG.md has an Unreleased section (no release yet).'
    : `CHANGELOG.md has an Unreleased section and an entry for ${version}.`);
