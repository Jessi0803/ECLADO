import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vercelConfig from './vercel.json';
import { resolvePaymentEnvironment } from './src/config/paymentEnvironment.mjs';

const rootPath = fileURLToPath(new URL('.', import.meta.url));
const productionSupabaseProjectRef = 'ilvdvlkdpntwmaijncaz';
const journalRedirects = new Map(vercelConfig.redirects
  .filter(({ source }) => source.startsWith('/journal/'))
  .map(redirect => [redirect.source, redirect]));

function redirectArchivedJournal(request, response, next) {
  const url = new URL(request.url || '/', 'http://localhost');
  const redirect = journalRedirects.get(url.pathname.replace(/\/$/, ''));
  if (!redirect) return next();

  response.writeHead(redirect.statusCode, { Location: redirect.destination + url.search });
  response.end();
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, rootPath, ''), ...process.env };
  const isolatedMode = ['test', 'preview', 'staging'].includes(mode) ? mode : '';
  const forcedEnvironment = env.VERCEL_ENV === 'preview' ? 'preview' : isolatedMode;
  const deploymentEnvironment = forcedEnvironment || String(env.VITE_ECLADO_ENV || 'production').trim().toLowerCase();
  if (deploymentEnvironment !== 'production') {
    const supabaseUrl = String(env.VITE_SUPABASE_URL || '').trim();
    const supabaseAnonKey = String(env.VITE_SUPABASE_ANON_KEY || '').trim();
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('非正式環境建置缺少 VITE_SUPABASE_URL 或 VITE_SUPABASE_ANON_KEY。');
    }
    if (supabaseUrl.includes(productionSupabaseProjectRef)) {
      throw new Error('非正式環境建置不得連線正式 Supabase project。');
    }
  }
  resolvePaymentEnvironment(env, deploymentEnvironment);

  return ({
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(env.VITE_BUILD_ID || env.VERCEL_GIT_COMMIT_SHA || 'local'),
    'import.meta.env.VITE_ECLADO_ENV': JSON.stringify(deploymentEnvironment),
  },
  plugins: [
    {
      name: 'eclado-local-routes',
      configureServer(server) {
        server.middlewares.use(redirectArchivedJournal);
        server.middlewares.use((request, _response, next) => {
          const pathname = (request.url || '/').split('?')[0];
          const acceptsHtml = request.headers.accept?.includes('text/html');

          if (pathname === '/admin') {
            request.url = '/admin.html';
          } else if (
            acceptsHtml &&
            pathname !== '/' &&
            !pathname.startsWith('/api/') &&
            !pathname.includes('.')
          ) {
            request.url = '/index.html';
          }

          next();
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use(redirectArchivedJournal);
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        admin: fileURLToPath(new URL('admin.html', import.meta.url)),
      },
    },
  },
  root: rootPath,
  });
});
