import {defineConfig} from 'vite';
import {svelte} from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [svelte(),tailwindcss()],
  base: './',
  build: { target: 'es2021', assetsInlineLimit: 0 },
});
