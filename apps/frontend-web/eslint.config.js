import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores([
    'dist',
    '.dist-root-owned',
    'public/**',
    'src/lib/utaformatix-core/**',
    'src/libs/mmd/**',
  ]),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/unsupported-syntax': 'warn',
      'react-refresh/only-export-components': 'warn',
    },
  },
  {
    // A share-link visitor is unauthenticated, so any `/api/fs/...` a viewer
    // builds itself 401s for them. Thirteen viewers shipped broken that way,
    // and IpynbPreview stayed broken after the sweep because nothing enforced
    // the rule that Viewers/Common/fileUrls.ts states in prose. Now it does:
    // build URLs there (or through `useFileUrls()`), or annotate the exception.
    files: ['src/components/FileExplorer/Viewers/**/*.{ts,tsx}'],
    ignores: [
      'src/components/FileExplorer/Viewers/Common/fileUrls.ts',
      // The URL builders' own tests assert both shapes on purpose.
      'src/components/FileExplorer/Viewers/**/__tests__/**',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "Literal[value=/^\\/api\\/fs\\//]",
          message:
            'Do not hardcode /api/fs/ in a viewer: it 401s for share-link visitors. Use Viewers/Common/fileUrls.ts (or the useFileUrls() hook).',
        },
        {
          selector: "TemplateElement[value.raw=/^\\/api\\/fs\\//]",
          message:
            'Do not hardcode /api/fs/ in a viewer: it 401s for share-link visitors. Use Viewers/Common/fileUrls.ts (or the useFileUrls() hook).',
        },
      ],
    },
  },
])
