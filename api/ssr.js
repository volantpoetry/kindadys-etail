const ssr = require('../lib/ssr');

let template = null;
let cached = null;

function getTemplate() {
    if (!template) template = ssr.readTemplate();
    return template;
}

function originFromRequest(req) {
    const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'kindady-etail.vercel.app').split(',')[0].trim();
    return `${proto}://${host}`;
}

module.exports = async function handler(req, res) {
  if (req.query && req.query.route === 'details') {
    try {
      const html = await require('fs').promises.readFile(require('path').join(__dirname, '..', 'details.html'), 'utf8');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      return res.status(200).send(html);
    } catch (e) {
      console.error('[details-route]', e && e.message, req.url);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.status(500).send('details route error: ' + (e && e.message));
    }
  }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(405).send('Method not allowed');
        return;
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60');
    res.setHeader('CDN-Cache-Control', 'public, s-maxage=15, stale-while-revalidate=60');

    try {
        const now = Date.now();
        if (!cached || now - cached.at > 15000) {
            const data = await ssr.loadData();
            if (data.errors && data.errors.length) {
                console.warn('Kindady data warnings:', data.errors.join(' | '));
            }
            cached = {
                at: now,
                data: data,
                html: null,
                origin: null
            };
        }

        const origin = originFromRequest(req);
        if (!cached.html || cached.origin !== origin) {
            cached.html = ssr.buildHtml(getTemplate(), cached.data, origin);
            cached.origin = origin;
        }
        const html = cached.html;

        if (req.method === 'HEAD') {
            res.status(200).end();
            return;
        }
        res.status(200).send(html);
    } catch (error) {
        console.error('Kindady SSR error:', error);
        try {
            const fallback = ssr.buildHtml(getTemplate(), { store: null, products: [] }, originFromRequest(req));
            res.status(200).send(fallback);
        } catch (fallbackError) {
            console.error('Kindady SSR fallback error:', fallbackError);
            res.status(500).send("Kindady's e-tail is taking a short break. Please refresh.");
        }
    }
};
