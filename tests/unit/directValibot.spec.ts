import fs from 'fs';
import path from 'path';

import directValibot from '../../source/config/loaders/directValibot';

const declaration = 'const v = __importStar(require("valibot"));';

it('keeps namespace, default, and computed imports intact', () => {
  for (const use of ['f(v)', 'v.default()', 'v[key]()', 'v.parse = f']) {
    const source = declaration + '\n' + use;
    expect(directValibot(source)).toBe(source);
  }
  const before = 'function read() { return v; }\n' + declaration;
  expect(directValibot(before)).toBe(before);
  const other = declaration.replace('valibot', 'other');
  expect(directValibot(other)).toBe(other);
});

it.each([
  ['bip32', 2],
  ['ecpair', 2],
  ['bitcoinjs-lib', 15],
] as const)('keeps every %s validation call intact', (name, expected) => {
  const root = path.dirname(require.resolve(name));
  const files = fs.readdirSync(root, { recursive: true, encoding: 'utf8' });
  let count = 0;
  for (const file of files) {
    if (!file.endsWith('.cjs')) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (!source.includes('valibot')) continue;
    const output = directValibot(source);
    expect(output).not.toBe(source);
    expect(output).toBe(
      source.replace(/__importStar\((require\(['"]valibot['"]\))\)/, '$1')
    );
    count++;
  }
  expect(count).toBe(expected);
});
