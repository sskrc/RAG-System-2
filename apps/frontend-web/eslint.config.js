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
    linterOptions: {
      // A disable comment whose rule no longer fires is a reason that quietly
      // stopped being true (docs/problem/remaining.md, フロントエンド設計). Fail on it.
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      // The three hook rules reached zero findings on 2026-09-13
      // (docs/problem/remaining.md, item 27). Keep them there: a new stale
      // closure or a setState-in-effect should fail lint, not join a backlog.
      // A genuinely intentional exception carries
      // `// eslint-disable-next-line <rule> -- <why>` on the line above.
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/unsupported-syntax': 'error',
      'react-refresh/only-export-components': 'warn',
    },
  },
  {
    // Every API path is built in src/lib/api/paths.ts.
    //
    // This started as a viewer-only rule: a share-link visitor is
    // unauthenticated, so any `/api/fs/...` a viewer built itself 401'd for
    // them. Thirteen viewers shipped broken that way, and IpynbPreview stayed
    // broken after the sweep because nothing enforced the rule that
    // Viewers/Common/fileUrls.ts stated in prose.
    //
    // It now covers the whole app, because the same class of bug is not
    // specific to viewers: a route that moves has to be findable in one
    // place. Build the URL in lib/api/paths.ts, or annotate the exception.
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      // The two modules that are allowed to know the wire format.
      'src/lib/api/**',
      'src/components/FileExplorer/Viewers/Common/fileUrls.ts',
      // The URL builders' own tests assert the literal shapes on purpose:
      // asserting them against the builders would pin nothing.
      'src/**/__tests__/**',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "Literal[value=/^\\/api\\//]",
          message:
            'Do not hardcode an /api/ path. Build it in src/lib/api/paths.ts — a viewer that hardcodes /api/fs/ also 401s for share-link visitors.',
        },
        {
          selector: "TemplateElement[value.raw=/^\\/api\\//]",
          message:
            'Do not hardcode an /api/ path. Build it in src/lib/api/paths.ts — a viewer that hardcodes /api/fs/ also 401s for share-link visitors.',
        },
      ],
    },
  },
  {
    // Same idea for the transport: the retry, cancellation and error
    // normalization in lib/api/client.ts only apply to calls that go through
    // it, and 44 files each deriving "was that a 401 or the network" from
    // `error.response?.status` is how they came to disagree.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/api/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'axios',
              message:
                'Import { apiClient } from lib/api instead: it normalizes errors to ApiError, retries idempotent requests and carries the sign-in redirect.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message:
            'Use apiFetch (or apiFetchOptional, for a resource allowed to be missing) from lib/api, so failures arrive as ApiError like every other call.',
        },
      ],
    },
  },
])
