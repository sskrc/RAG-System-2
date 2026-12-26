import './shims/node-shims'
// The keyboard's scopes and rows, before the first component asks for a scope.
import './shortcuts/appShortcuts'
import { createRoot } from 'react-dom/client'
import './global.css'
import { firstWords } from './i18n'
import { loadPage } from './appPage'
import App from './App.tsx'
import WordsMissing from './WordsMissing.tsx'

// The page's code is asked for beside the words, not after them. One that fails is the error boundary's, when it is drawn.
loadPage().catch(() => undefined)
const root = createRoot(document.getElementById('root')!)
firstWords.then(
  () => root.render(<App />),
  (error: unknown) => {
    console.error('the words of the page could not be loaded', error)
    root.render(<WordsMissing />)
  },
)
