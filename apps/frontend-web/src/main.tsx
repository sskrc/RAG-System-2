import './shims/node-shims'
// The keyboard's scopes and rows, before the first component asks for a scope.
import './shortcuts/appShortcuts'
import { createRoot } from 'react-dom/client'
import './global.css'
import { firstWords } from './i18n'
import { startPage } from './appPage'
import App from './App.tsx'
import WordsMissing from './WordsMissing.tsx'

// The page's code and first answers are asked for beside the words, not after them. One that fails is the error boundary's, when it is drawn.
const pageCode = startPage()
// The first drawing waits for the code of what it draws, a second at most: then the page says that it is loading.
const codeOrLate = Promise.race([pageCode, new Promise((late) => setTimeout(late, 1000))])
const root = createRoot(document.getElementById('root')!)
Promise.all([firstWords, codeOrLate]).then(
  () => root.render(<App />),
  (error: unknown) => {
    console.error('the words of the page could not be loaded', error)
    root.render(<WordsMissing />)
  },
)
