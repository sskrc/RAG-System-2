import './shims/node-shims'
// The keyboard's scopes and rows, before the first component asks for a scope.
import './shortcuts/appShortcuts'
import { createRoot } from 'react-dom/client'
import './global.css'
import './i18n'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <App />,
)
