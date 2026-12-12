/*
 * Serve a Vite checkout to a phone through a Cloudflare quick tunnel. The phone only reaches the tunnel, so
 * this one origin serves both the application and its API: every request the page makes to the API (the API answers
 * JSON-LD at the root of its host, and Mercure under /.well-known/mercure) is proxied to PHONE_API_TARGET, and
 * everything Vite serves (pages, modules, assets, its HMR socket) stays with Vite.
 */
import { mergeConfig } from 'vite';
// Copied by preview.sh link into <checkout>/node_modules/.phone-link/: Vite bundles this import with its __dirname
import checkoutConfig from '../../vite.config.js';

const API_TARGET = process.env.PHONE_API_TARGET;
if (!API_TARGET) {
  throw new Error('PHONE_API_TARGET is not set: the API the phone reaches through this server');
}

const VITE_PATH = /^\/(@vite|@id|@fs|@react-refresh|src\/|node_modules\/|lib\/|__vite|__open-in-editor)/;
const MERCURE_PATH = /^\/\.well-known\/mercure/;

/** The request goes to Vite: a page, a module, an asset or the HMR socket; anything else goes to the API. */
function servedByVite(req) {
  const url = (req.url ?? '/').split('?')[0];
  if (MERCURE_PATH.test(url)) {
    return false;
  }
  if (VITE_PATH.test(url) || req.headers.upgrade) {
    return true;
  }
  if ((req.headers.accept ?? '').includes('text/html')) {
    return true;
  }
  // A file of the application (an image, a font, the manifest): the API answers resources, never file names
  return /\.[a-z0-9]{1,8}$/i.test(url);
}

export default async (env) => {
  const config = typeof checkoutConfig === 'function' ? await checkoutConfig(env) : checkoutConfig;
  return mergeConfig(config, {
    server: {
      allowedHosts: ['.trycloudflare.com'],
      proxy: {
        '^/.*': {
          target: API_TARGET,
          changeOrigin: true,
          secure: false,
          cookieDomainRewrite: '',
          bypass: (req) => (servedByVite(req) ? req.url : undefined),
        },
      },
    },
  });
};
