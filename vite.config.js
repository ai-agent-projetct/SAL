import react from '@vitejs/plugin-react'
export default { root: 'client', plugins: [react()], server: { fs: { allow: ['..'] } }, build: { outDir: '../dist', emptyOutDir: true } }
