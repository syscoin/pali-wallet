/* Analyze translation keys: find unused keys and cross-language inconsistencies. */
/* eslint-disable @typescript-eslint/no-var-requires */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const { projectLocale } = require('../source/config/loaders/localeProjection');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'source', 'assets', 'locales');
const LANGS = ['en', 'es', 'pt', 'fr', 'de', 'zh', 'ja', 'ko', 'ru'];

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

// --- Load locales ---
const locales = {};
for (const lng of LANGS) {
  locales[lng] = JSON.parse(
    fs.readFileSync(path.join(LOCALES_DIR, `${lng}.json`), 'utf8')
  );
}
const enFlat = flatten(locales.en);
const enKeys = new Set(Object.keys(enFlat));
const extensionBase = flatten(projectLocale(locales.en, 'base'));
const missingFromBundle = [];

// --- Collect source files ---
function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (/\.(tsx?|jsx?)$/.test(entry.name)) files.push(full);
  }
  return files;
}
// Both apps consume the same canonical resources. Native tests and fixtures
// cannot make an unused production message appear live.
const nativeFiles = walk(path.join(ROOT, 'apps', 'mobile', 'src')).filter(
  (file) =>
    !/\.(?:spec|test)\.[jt]sx?$/.test(file) &&
    !/(?:^|[/\\])__(?:tests|mocks)__(?:[/\\])/.test(file)
);
const files = [
  ...walk(path.join(ROOT, 'source')),
  path.join(ROOT, 'apps', 'mobile', 'App.tsx'),
  ...nativeFiles,
];

// --- Extract string literals + template literal prefixes from source ---
const literals = new Set();
const dynamicPrefixes = new Set();
const translationCalls = new Map();

// A conditional key selects one translation, rather than providing fallbacks.
// Check both finite branches so loading/error variants cannot hide missing keys.
function finiteKeyLiterals(node) {
  if (ts.isStringLiteralLike(node)) return [node];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
    return finiteKeyLiterals(node.expression);
  if (ts.isConditionalExpression(node))
    return [
      ...finiteKeyLiterals(node.whenTrue),
      ...finiteKeyLiterals(node.whenFalse),
    ];
  return [];
}

for (const file of files) {
  const relative = path.relative(ROOT, file).split(path.sep).join('/');
  const extensionScreen =
    /^source\/(pages|components|containers|routers)\//.test(relative) &&
    !/\.(?:spec|test)\.[jt]sx?$|\/__(?:tests|mocks)__\//.test(relative);
  const src = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const visit = (node) => {
    // Track actual syntax nodes rather than regex matches so comments cannot
    // make a dead translation key look used. String literals are retained
    // because some valid t() calls receive a finite key through a variable.
    if (
      ts.isStringLiteralLike(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      literals.add(node.text);
    } else if (ts.isTemplateExpression(node)) {
      const prefix = node.head.text;
      if (/^[a-zA-Z][a-zA-Z0-9_]*\.[a-zA-Z0-9_.]*$/.test(prefix)) {
        dynamicPrefixes.add(prefix);
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isTranslationCall =
        (ts.isIdentifier(callee) && callee.text === 't') ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === 'i18next' &&
          callee.name.text === 't');
      const [keyArg] = node.arguments;

      if (isTranslationCall && keyArg) {
        for (const literal of finiteKeyLiterals(keyArg)) {
          if (!/^[a-zA-Z][a-zA-Z0-9_]*\.[a-zA-Z0-9_.-]+$/.test(literal.text))
            continue;
          const position = sourceFile.getLineAndCharacterOfPosition(
            literal.getStart(sourceFile)
          );
          const locations = translationCalls.get(literal.text) || [];
          const location = `${relative}:${position.line + 1}:${
            position.character + 1
          }`;
          locations.push(location);
          if (
            extensionScreen &&
            enKeys.has(literal.text) &&
            !(literal.text in extensionBase)
          ) {
            missingFromBundle.push(`${location} — ${literal.text}`);
          }
          translationCalls.set(literal.text, locations);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

// Visual and journey tests read locale JSON directly, including through aliases
// such as a language toggle. Only actual JSON properties count as references.
const appTests = [
  ...walk(path.join(ROOT, 'e2e', 'visual')),
  ...walk(path.join(ROOT, 'e2e', 'journeys')),
];
const compilerOptions = {
  resolveJsonModule: true,
  esModuleInterop: true,
  types: [],
  lib: ['lib.es2020.d.ts'],
  module: ts.ModuleKind.CommonJS,
  moduleResolution: ts.ModuleResolutionKind.Node10,
};
const host = ts.createCompilerHost(compilerOptions);
host.resolveModuleNames = (imports, containingFile) =>
  imports.map((specifier) => {
    const filename = path.resolve(path.dirname(containingFile), specifier);
    if (
      path.dirname(filename) === LOCALES_DIR &&
      filename.endsWith('.json') &&
      fs.existsSync(filename)
    )
      return { resolvedFileName: filename, extension: ts.Extension.Json };
    return undefined;
  });
const tests = ts.createProgram(appTests, compilerOptions, host);
const checker = tests.getTypeChecker();
for (const filename of appTests) {
  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression))
    ) {
      const leaf = ts.isPropertyAccessExpression(node)
        ? node.name
        : node.argumentExpression;
      const symbol = checker.getPropertyOfType(
        checker.getTypeAtLocation(node.expression),
        leaf.text
      );
      for (let declaration of symbol?.declarations ?? []) {
        if (path.dirname(declaration.getSourceFile().fileName) !== LOCALES_DIR)
          continue;
        const parts = [];
        while (ts.isPropertyAssignment(declaration)) {
          parts.unshift(declaration.name.text);
          declaration = declaration.parent.parent;
        }
        if (parts.length) literals.add(parts.join('.'));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tests.getSourceFile(filename));
}

// --- Determine used keys ---
// `send.${tab.tabName.toLowerCase()}` in SendTransaction.tsx only resolves to
// the tab names defined in mockedTabs.ts (Details/Data/Hex), so don't treat
// the whole `send.` prefix as dynamic.
dynamicPrefixes.delete('send.');
['send.details', 'send.data', 'send.hex'].forEach((k) => literals.add(k));

const used = new Set();
const usedViaDynamic = new Set();
for (const key of enKeys) {
  if (literals.has(key)) {
    used.add(key);
    continue;
  }
  for (const p of dynamicPrefixes) {
    if (key.startsWith(p)) {
      used.add(key);
      usedViaDynamic.add(`${key}  (via \`${p}\${...}\`)`);
      break;
    }
  }
}
// i18next selects the locale's grammatical variant from a referenced base key.
// These resources are live without a literal t('key_one') call in application code.
for (const key of enKeys) {
  const plural = key.match(/^(.*)_(?:zero|one|two|few|many|other)$/);
  if (plural && used.has(plural[1])) used.add(key);
}
const unused = [...enKeys].filter((k) => !used.has(k)).sort();
const missingFromEn = [...translationCalls.entries()]
  .filter(([key]) => !enKeys.has(key))
  .sort(([a], [b]) => a.localeCompare(b));

console.log('=== Translation calls missing from en ===');
if (missingFromEn.length === 0) {
  console.log('none');
} else {
  for (const [key, locations] of missingFromEn) {
    console.log(`  MISSING ${key}`);
    for (const location of locations) console.log(`    ${location}`);
  }
}

console.log(
  '\n=== Translation calls missing from the extension screen bundle ==='
);
console.log(missingFromBundle.length ? missingFromBundle.join('\n') : 'none');

// --- Cross-language consistency vs EN ---
console.log('\n=== Cross-language key consistency (vs en) ===');
let localeConsistencyErrors = 0;
for (const lng of LANGS) {
  if (lng === 'en') continue;
  const flat = flatten(locales[lng]);
  const keys = new Set(Object.keys(flat));
  const missing = [...enKeys].filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !enKeys.has(k));
  const untranslatedEmpty = [...keys].filter(
    (k) =>
      enKeys.has(k) &&
      (flat[k] === '' || flat[k] === null || flat[k] === undefined)
  );
  localeConsistencyErrors +=
    missing.length + extra.length + untranslatedEmpty.length;
  console.log(
    `${lng}: missing=${missing.length} extra=${extra.length} empty=${untranslatedEmpty.length}`
  );
  for (const k of missing) console.log(`  MISSING ${k}`);
  for (const k of extra) console.log(`  EXTRA   ${k}`);
  for (const k of untranslatedEmpty) console.log(`  EMPTY   ${k}`);
}

console.log('\n=== Dynamic prefixes detected in code ===');
for (const p of [...dynamicPrefixes].sort()) {
  const hits = [...enKeys].filter((k) => k.startsWith(p)).length;
  if (hits > 0) console.log(`  ${p}\${...}  -> matches ${hits} keys`);
}

console.log(
  `\n=== Unused keys in en.json: ${unused.length} of ${enKeys.size} ===`
);
for (const k of unused) console.log(`  ${k}`);

if (
  missingFromEn.length > 0 ||
  missingFromBundle.length > 0 ||
  localeConsistencyErrors > 0 ||
  unused.length > 0
) {
  process.exitCode = 1;
}
