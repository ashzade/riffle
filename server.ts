import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const isProduction = process.env.NODE_ENV === 'production';

  // Parse raw / string bodies so the SPARQL middleware can forward the query text
  app.use(express.json());
  app.use(express.text({ type: ['application/sparql-query', 'text/plain'] }));

  // Identifiable User-Agent required by Wikimedia API policy for all outbound requests
  const WIKIMEDIA_USER_AGENT = 'SmartScroll/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@smartscroll.local)';

  // Allow-listed Wikimedia/Wikidata hosts the curation middleware may reach
  const WIKIMEDIA_ALLOWED_HOSTS = new Set([
    'en.wikipedia.org',
    'commons.wikimedia.org',
    'www.wikidata.org',
    'query.wikidata.org',
    'api.wikimedia.org',
    'wikimedia.org',
  ]);

  // API Route: Image proxy to reliably stream public-domain images
  // (Wikimedia Commons, NASA, Met Museum, Library of Congress, etc.)
  // bypassing iframe referrer restrictions, CORS blocks, and CDN rate limits.
  app.get('/api/proxy-image', async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    try {
      const decodedUrl = decodeURIComponent(rawUrl);
      const parsedUrl = new URL(decodedUrl);

      // Only allow standard http / https protocols
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        res.status(400).send('Invalid protocol');
        return;
      }

      // Fetch with Wikipedia & public-domain archive friendly headers
      const upstreamRes = await fetch(decodedUrl, {
        headers: {
          'User-Agent': WIKIMEDIA_USER_AGENT,
          'Referer': 'https://en.wikipedia.org/',
          'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
      });

      if (!upstreamRes.ok) {
        res.status(upstreamRes.status).send(`Failed upstream image fetch: ${upstreamRes.statusText}`);
        return;
      }

      const contentType = upstreamRes.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('Access-Control-Allow-Origin', '*');

      const arrayBuffer = await upstreamRes.arrayBuffer();
      res.send(Buffer.from(arrayBuffer));
    } catch (err: any) {
      console.error('Image proxy fetch error:', err?.message || err);
      res.status(502).send('Error proxying image');
    }
  });

  // API Route: Stateless Wikimedia/Wikidata middleware.
  // Forwards a JSON/SPARQL query to an allow-listed Wikimedia endpoint with the
  // policy-required User-Agent, so the browser never speaks to Wikipedia directly.
  // Usage:
  //   GET  /api/wikimedia?url=<encoded endpoint url>   (Action API + REST)
  //   POST /api/wikimedia?url=<encoded sparql endpoint>  body: raw SPARQL query
  app.all('/api/wikimedia', async (req, res) => {
    const rawUrl = req.query.url as string;
    if (!rawUrl) {
      res.status(400).send('Missing url parameter');
      return;
    }

    let target: URL;
    try {
      target = new URL(decodeURIComponent(rawUrl));
    } catch {
      res.status(400).send('Invalid url parameter');
      return;
    }

    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      res.status(400).send('Invalid protocol');
      return;
    }

    if (!WIKIMEDIA_ALLOWED_HOSTS.has(target.hostname)) {
      res.status(403).send('Host not allow-listed for Wikimedia middleware');
      return;
    }

    // Wikidata SPARQL requires the query in the POST body and accepts only
    // application/sparql-query body content; everything else is a GET with the
    // query params already present in the target URL.
    const isSparql = target.hostname === 'query.wikidata.org';
    const headers: Record<string, string> = {
      'User-Agent': WIKIMEDIA_USER_AGENT,
      'Accept': isSparql ? 'application/sparql-results+json' : 'application/json',
    };

    let options: RequestInit = { method: 'GET', headers };
    if (isSparql && typeof req.body === 'string' && req.body.length > 0) {
      headers['Content-Type'] = 'application/sparql-query';
      options = { method: 'POST', headers, body: req.body };
    }

    try {
      const upstreamRes = await fetch(target.toString(), options);
      const text = await upstreamRes.text();

      res.status(upstreamRes.status);
      res.setHeader('Access-Control-Allow-Origin', '*');
      // Echo upstream content type so clients can parse (JSON or SPARQL JSON)
      const contentType = upstreamRes.headers.get('content-type') || 'application/json';
      res.setHeader('Content-Type', contentType);
      res.send(text);
    } catch (err: any) {
      console.error('Wikimedia middleware fetch error:', err?.message || err);
      res.status(502).send('Error proxying Wikimedia request');
    }
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
