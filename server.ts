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
          'User-Agent': 'SmartScroll/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@smartscroll.local)',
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
