import { render } from 'preact'
import { PanelApp } from './PanelApp.tsx'

const root = document.getElementById('root')
if (root) render(<PanelApp />, root)
