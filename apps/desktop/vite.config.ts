import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    // D-07: a second copy of Yjs/CodeMirror gets bundled (packages/editor has
    // its own node_modules). Force one copy so the editor binding and remote
    // merges share a single Y.Doc/CRDT identity.
    dedupe: ['yjs', 'lib0', 'y-protocols', '@codemirror/state', '@codemirror/view']
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
})
