import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { truecanvas } from 'truecanvas/vite';

export default defineConfig({
  plugins: [truecanvas(), react(), tailwindcss()],
});
