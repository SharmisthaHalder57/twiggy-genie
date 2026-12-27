import { fileURLToPath } from 'node:url';
export default { resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } }, test: { testTimeout: 30000, hookTimeout: 30000 } };
