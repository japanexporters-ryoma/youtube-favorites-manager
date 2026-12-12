import { defineConfig } from 'vite';
// 相対パスで出力し、GitHub Pages のサブパス（/youtube-favorites-manager/）でも動くようにする
export default defineConfig({ base: './' });
