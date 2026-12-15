import { defineConfig, loadEnv, type ProxyOptions } from 'vite';

// dispatchr has no backend. Two ways to reach rostr, never both:
// - Direct (VITE_ROSTR_URL, rostr's tailnet address): the browser calls rostr itself and each viewer is
//   who Tailscale says they are, seeing what their own grants allow. No proxy at all then, so no token
//   here can show anyone more.
// - Proxy (ROSTR_URL + ROSTR_TOKEN): Vite forwards /v1/* to rostr and adds the token here, so it never
//   reaches the browser bundle (only VITE_* variables are exposed to client code). Everyone sees what
//   the token sees: for throwaway servers and a rostr without a tailnet address.
// The proxy is GET-only: a shared bearer token must never save someone's preferences.
export default defineConfig(({ mode }) => {
  if (mode === 'demo') {
    return {
      base: './',
      build: { outDir: 'dist-demo' },
      preview: { port: 5180, strictPort: true },
    };
  }
  const env = loadEnv(mode, '.', ['ROSTR_', 'DISPATCHR_', 'VITE_']);
  // Where the built site lives on its host, e.g. `/map/` on rostr's own tailnet address (same origin:
  // the browser's /v1 calls go straight to rostr, no CORS). Default: the root.
  const base = env.DISPATCHR_BASE || '/';
  // Vite refuses unknown Host headers; a name it is reached by through a proxy (e.g. `tailscale serve`)
  // goes in DISPATCHR_ALLOWED_HOSTS.
  const allowedHosts = (env.DISPATCHR_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  // A build is a static site: it reaches rostr directly (VITE_ROSTR_URL, or its own origin when empty),
  // never through a proxy, so it needs no token. Unit tests need no server configuration either.
  if (env.VITE_ROSTR_URL || mode === 'production' || mode === 'test') {
    return {
      base,
      server: { port: 5180, strictPort: true, allowedHosts },
      preview: { port: 5180, strictPort: true, allowedHosts },
    };
  }
  if (!env.ROSTR_URL) throw new Error('For live agents, copy .env.example to .env and set VITE_ROSTR_URL or ROSTR_URL + ROSTR_TOKEN. No rostr server? Run npm run demo.');
  const auth: Record<string, string> = env.ROSTR_TOKEN ? { authorization: `Bearer ${env.ROSTR_TOKEN}` } : {};
  const proxy: Record<string, ProxyOptions> = {
    '/v1': {
      target: env.ROSTR_URL,
      changeOrigin: true,
      headers: auth,
      bypass: (req) => (req.method === 'GET' ? undefined : false),
    },
  };
  return {
    server: { port: 5180, strictPort: true, proxy, allowedHosts },
    preview: { port: 5180, strictPort: true, proxy, allowedHosts },
  };
});
