import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['**/dist/**', '**/node_modules/**', '.pnpm-store/**', 'Clients/wordpress/**'] },
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    {
        languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
        rules: { '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }] }
    },
    // node:test returns a promise from test() that the runner awaits by itself.
    { files: ['**/test/**/*.ts'], rules: { '@typescript-eslint/no-floating-promises': 'off' } },
    { files: ['eslint.config.js'], ...tseslint.configs.disableTypeChecked }
);
