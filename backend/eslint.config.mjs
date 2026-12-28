import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Límites entre capas. `no-restricted-imports` mira `import` y `export … from`; `no-restricted-syntax`,
// los `import()` y `require()`. Se prueban en `src/architecture.test.ts`.
const boundary = (files, forbidden) => ({
  files,
  rules: {
    'no-restricted-imports': ['error', { patterns: forbidden.map(([regex, message]) => ({ regex, message })) }],
    'no-restricted-syntax': [
      'error',
      ...forbidden.flatMap(([regex, message]) => {
        const source = `[value=/${regex.replaceAll('/', '\\/')}/]`;
        return [
          { selector: `ImportExpression > Literal${source}`, message },
          { selector: `CallExpression[callee.name='require'] > Literal${source}`, message },
        ];
      }),
    ],
  },
});

/**
 * Archivos de reglas puras: deciden con los datos que reciben. Las reglas nuevas van en
 * `src/modules/<módulo>/domain/`; los anteriores a esa convención se listan uno por uno.
 */
export const PURE_RULE_FILES = [
  'src/modules/*/domain/**/*.ts',
  'src/modules/ai/limits.ts',
  'src/modules/ai/pricing.ts',
  'src/modules/ai/untrusted.ts',
  'src/modules/finance/allocation.ts',
  'src/modules/finance/billing-months.ts',
  'src/modules/finance/charge-order.ts',
  'src/modules/finance/discounts.ts',
  'src/modules/finance/late-fee.ts',
  'src/modules/finance/libreta-cell.ts',
  'src/modules/finance/proration.ts',
  'src/modules/imports/plan.ts',
  'src/modules/memberships/permissions.ts',
  'src/modules/payments/receipt.ts',
  'src/modules/payments/transfer-review.ts',
  'src/modules/payments/transfer-suggestion.ts',
  'src/modules/sports/categories.ts',
];

// Configuración mínima: recomendado de ESLint + typescript-eslint, sin reglas de
// formato (no hay Prettier). Reglas con type-checking no incluidas a propósito.
export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'src/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: { globals: globals.node },
    rules: {
      // `declare global { namespace Express { ... } }` es la forma de ampliar Request.
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      // Los middlewares de error de Express necesitan los 4 parámetros (_next).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  boundary(
    ['src/shared/**/*.ts', 'src/infrastructure/**/*.ts'],
    [
      ['(^|/)modules(/|$)', '`shared` e `infrastructure` no importan `modules`.'],
      ['(^|/)http/(tenant-route|route-access|routes)$', 'El armado de rutas (`src/http`) depende de los módulos: no se importa desde acá.'],
    ],
  ),
  boundary(PURE_RULE_FILES, [
    ['^(@prisma/|express|pg$)', 'Una regla pura no conoce Prisma, Express ni la base.'],
    ['(^|/)(infrastructure|http|config|generated)(/|$)', 'Una regla pura no conoce infraestructura, HTTP ni configuración: recibí los datos como parámetro.'],
    ['(^|/)http-error$', 'Una regla pura devuelve una decisión; la traducción a HTTP la hace quien la llama.'],
  ]),
);
