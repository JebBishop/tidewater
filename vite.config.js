import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig( {
	// relative asset paths: the build runs from any sub-path (GitHub Pages serves it under /tidewater/)
	base: './',
	build: {
		target: 'esnext', chunkSizeWarningLimit: 4000,
		// two pages: the island fishing game and Convoy (the submarine game, src/convoy)
		rollupOptions: { input: { main: resolve( import.meta.dirname, 'index.html' ), convoy: resolve( import.meta.dirname, 'convoy.html' ) } },
	},
	server: { port: 5188, strictPort: true, host: '127.0.0.1' },
} );
