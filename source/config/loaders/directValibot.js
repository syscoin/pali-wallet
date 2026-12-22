/* eslint-disable @typescript-eslint/no-var-requires */
const { parseSync, traverse } = require('@babel/core');

// __importStar enumerates every Valibot export. Its named getters return the
// same functions as require(), but the namespace object itself is different.
module.exports = function directValibot(source) {
  const declaration =
    /^const v = __importStar\((require\(['"]valibot['"]\))\);$/m;
  const match = declaration.exec(source);
  if (!match) return source;
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    sourceType: 'script',
  });
  let namedCallsOnly = false;
  traverse(ast, {
    Program(path) {
      const binding = path.scope.getBinding('v');
      namedCallsOnly =
        binding?.constant &&
        binding.path.parent.start === match.index &&
        binding.referencePaths.every(
          ({ node, parentPath: read }) =>
            read.isMemberExpression({ object: node, computed: false }) &&
            read.node.property.name !== 'default' &&
            read.parentPath.isCallExpression({ callee: read.node })
        );
      path.stop();
    },
  });
  return namedCallsOnly ? source.replace(declaration, 'const v = $1;') : source;
};
