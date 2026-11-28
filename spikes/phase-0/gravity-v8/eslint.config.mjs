import baseConfig from '@gravity-ui/eslint-config';
import reactConfig from '@gravity-ui/eslint-config/react';
import a11yConfig from '@gravity-ui/eslint-config/a11y';

export default [
    ...baseConfig,
    ...reactConfig,
    ...a11yConfig,
    {
        files: ['src/**/*.ts', 'src/**/*.tsx'],
        languageOptions: {
            parserOptions: {
                project: './tsconfig.json',
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            'react/react-in-jsx-scope': 'off',
            '@typescript-eslint/no-deprecated': 'error',
        },
    },
];
