import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Configuración mínima: recomendado de ESLint + typescript-eslint, sin reglas de
// formato (no hay Prettier). Reglas con type-checking no incluidas a propósito.
export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'src/generated/**', 'scripts/**'] },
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
);
