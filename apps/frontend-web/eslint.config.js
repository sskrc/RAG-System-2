import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'
import { readFileSync } from 'node:fs'

// Files that still carry `any` (frontend-design-decisions-2026-10-13.md). The rule
// is 'warn' inside this list and 'error' everywhere else, so a new file — or a
// new `any` in a file that had none — fails lint while the 260 existing
// findings (mostly typeless vendor boundaries: three.js loaders, x3dom, v86,
// capstone, WebAudioFont) stay a backlog. Ratchet by deleting a path from
// eslint.any-baseline.json once the file is clean; never add to it.
const anyBaseline = JSON.parse(
  readFileSync(new URL('./eslint.any-baseline.json', import.meta.url), 'utf8'),
)

// The /api/ path rules, the apiUrl rule and the ApiError rule share one no-restricted-syntax
// entry: a second entry for the same files would replace them rather than add
// to them (see the block that uses these).
const apiPathAndErrorRules = [
  {
    selector: "Literal[value=/^\\/api\\//]",
    message:
      'Do not hardcode an /api/ path. Build it from a row of src/lib/api/routes.ts with apiUrl — a viewer that hardcodes /api/fs/ also 401s for share-link visitors.',
  },
  {
    selector: "TemplateElement[value.raw=/^\\/api\\//]",
    message:
      'Do not hardcode an /api/ path. Build it from a row of src/lib/api/routes.ts with apiUrl — a viewer that hardcodes /api/fs/ also 401s for share-link visitors.',
  },
  // A failed apiClient / apiFetch call is an ApiError, which has no
  // axios `response`. Code that read `e.response?.status` never saw the
  // 401 or the 409 it branched on, and `e.response?.data` as a message
  // fell back to axios's English or rendered "[object Object]" (PA-242,
  // PA-286, PA-288).
  {
    // `.response` inside a catch block, or on anything named like an
    // error (the `.catch((e) => ...)` form). HAR entries and pcap
    // fields keep their own `response`.
    selector:
      "MemberExpression[property.name='response']:matches(CatchClause *, [object.name=/^(e|err|error|ex|reason|failure)$/])",
    message:
      'An API failure is an ApiError and has no `response`. Use errorStatus(e) / errorMessage(e, fallback) / isAbortLike(e) from lib/api.',
  },
  // A URL is built from a row of lib/api/routes.ts and nothing is added to
  // it: a path appended to a built URL is a route the table does not have
  // (architecture-review-api-routes-2026-10-18.md).
  {
    selector: "BinaryExpression[operator='+'][left.type='CallExpression'][left.callee.name='apiUrl']",
    message: 'Do not append to apiUrl(...). Add the route to lib/api/routes.ts, and pass the query as apiUrl(route, params, { query }).',
  },
]

// Only lib/rangeBuffer.ts asks for part of a file: the text preview, the hex
// view, the media info and the disk sniff each had their own Range read, and
// only that one stopped at the limit when the server sent the whole file
// (architecture-review-range-reads-2026-10-18.md).
const rangeHeaderRule = {
  selector:
    "Property[key.name='Range'], Property[key.value=/^range$/i], CallExpression[callee.property.name=/^(set|append)$/] > Literal.arguments:first-child[value=/^range$/i]",
  message: 'Read part of a file with fetchHead / readRange / openRangeBuffer from lib/rangeBuffer.ts.',
}

// The keyboard has one listener, the shortcut dispatcher's: a component
// declares a scope and registers handlers in the registry. Window and
// document listeners each decided for themselves whether a dialog was open,
// and an Escape closed the dialog and the preview under it
// (architecture-review-shortcuts-2026-10-18.md). A focused widget's own
// React onKeyDown is fine.
const keyboardListenerRule = {
  selector:
    "CallExpression[callee.property.name='addEventListener'] > Literal.arguments:first-child[value=/^key(down|up|press)$/], AssignmentExpression > MemberExpression.left[property.name=/^onkey(down|up|press)$/]",
  message:
    'Do not listen for keys on the window or the document. Add a row to src/shortcuts/registry.ts and handle it with useShortcutScope + useShortcuts (a dialog: useModalLayer({ onEscape }); a menu: <ShortcutModalScope onClose>).',
}

// The browser's history has one owner, src/router/: a page's place is its
// URL, a link to it comes from the page that owns it, and what an entry has
// open is a mark in history.state. Ten files wrote history themselves, eight
// listened for popstate, and the photos page was reached from the preview
// with a fake PopStateEvent (architecture-review-router-2026-10-18.md).
const historyRule = {
  selector:
    "MemberExpression[object.name='window'][property.name='history'], MemberExpression[object.name='history'][property.name=/^(pushState|replaceState|back|forward|go|state)$/], CallExpression[callee.property.name='addEventListener'] > Literal.arguments:first-child[value='popstate'], NewExpression[callee.name='PopStateEvent']",
  message:
    'Do not touch window.history or popstate. Use src/router: navigate / pushEntry / replaceEntry / setQuery / goBack, a historyMark for what an entry has open, and useHistoryPop for Back and Forward.',
}

export default defineConfig([
  globalIgnores([
    'dist',
    '.dist-root-owned',
    'public/**',
    // MPEG-TS segments named .ts, and the other files the e2e mocks serve.
    'e2e/samples/**',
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
      // stopped being true (frontend-design-decisions-2026-10-13.md). Fail on it.
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      // The three hook rules reached zero findings on 2026-09-13
      // (frontend-design-decisions-2026-10-13.md). Keep them there: a new stale
      // closure or a setState-in-effect should fail lint, not join a backlog.
      // A genuinely intentional exception carries
      // `// eslint-disable-next-line <rule> -- <why>` on the line above.
      'react-hooks/exhaustive-deps': 'error',
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/unsupported-syntax': 'error',
      // Zero findings since 2026-09-13 (item 27): every context module is
      // split into <Name>Context.ts (context + hooks) and <Name>Provider.tsx
      // the way theme/ is. A file that mixes a component with other exports
      // loses Fast Refresh for the whole module, so keep it at zero.
      'react-refresh/only-export-components': 'error',
    },
  },
  {
    // `any` ratchet — see anyBaseline above.
    files: ['src/**/*.{ts,tsx}'],
    ignores: anyBaseline,
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    // Every API URL is built from a row of src/lib/api/routes.ts (apiUrl).
    //
    // This started as a viewer-only rule: a share-link visitor is
    // unauthenticated, so any `/api/fs/...` a viewer built itself 401'd for
    // them. Thirteen viewers shipped broken that way, and IpynbPreview stayed
    // broken after the sweep because nothing enforced the rule that
    // Viewers/Common/fileUrls.ts stated in prose.
    //
    // It now covers the whole app, because the same class of bug is not
    // specific to viewers: a route that moves has to be findable in one
    // place. Since 2026-10-18 the place is the route table, and the free-path
    // builders are gone (architecture-review-api-routes-2026-10-18.md).
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      // The module that is allowed to know the wire format.
      'src/lib/api/**',
      // The URL builders' own tests assert the literal shapes on purpose:
      // asserting them against the builders would pin nothing.
      'src/**/__tests__/**',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...apiPathAndErrorRules, rangeHeaderRule, keyboardListenerRule, historyRule],
    },
  },
  {
    // The one module that writes a Range header.
    files: ['src/lib/rangeBuffer.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...apiPathAndErrorRules, keyboardListenerRule, historyRule],
    },
  },
  {
    // The dispatcher itself: the one keydown listener.
    files: ['src/shortcuts/**/*.{ts,tsx}'],
    ignores: ['src/**/__tests__/**'],
    rules: {
      'no-restricted-syntax': ['error', ...apiPathAndErrorRules, rangeHeaderRule, historyRule],
    },
  },
  {
    // The router itself: the one owner of the history.
    files: ['src/router/**/*.{ts,tsx}'],
    ignores: ['src/**/__tests__/**'],
    rules: {
      'no-restricted-syntax': ['error', ...apiPathAndErrorRules, rangeHeaderRule, keyboardListenerRule],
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
  {
    // navigator.clipboard does not exist over plain HTTP (the dev instance and
    // LAN installs are not a secure context). Direct calls copied nothing and
    // still showed the check mark (PA-260). utils/clipboard.ts falls back and
    // reports whether anything was copied.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/utils/clipboard.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          property: 'clipboard',
          message:
            'Use copyTextToClipboard (or copyBlobToClipboard) from utils/clipboard.ts: navigator.clipboard is undefined outside a secure context. Show a failure when it returns false.',
        },
      ],
    },
  },
])
