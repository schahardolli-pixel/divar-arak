'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const CITY_ID = '15'; // اراک
const MAX_SEARCH_BODY = 128 * 1024;

function sendJson(res, status, object) {
  if (res.headersSent) return;
  const payload = Buffer.from(JSON.stringify(object), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': payload.length,
  });
  res.end(payload);
}

function proxyToDivar(res, method, upstreamPath, body) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    origin: 'https://divar.ir',
    referer: 'https://divar.ir/',
    'accept-encoding': 'identity',
    'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) DivarArakWeb/1.0',
  };
  if (body) {
    headers['content-length'] = Buffer.byteLength(body);
  }

  const upstream = https.request(
    {
      hostname: 'api.divar.ir',
      path: upstreamPath,
      method,
      headers,
      timeout: 25000,
    },
    (up) => {
      const chunks = [];
      up.on('data', (chunk) => chunks.push(chunk));
      up.on('end', () => {
        if (res.headersSent) return;
        const payload = Buffer.concat(chunks);
        res.writeHead(up.statusCode || 502, {
          'content-type': up.headers['content-type'] || 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': payload.length,
        });
        res.end(payload);
      });
    }
  );

  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', () => {
    sendJson(res, 502, { error: 'ارتباط با دیوار برقرار نشد.' });
  });

  if (body) upstream.write(body);
  upstream.end();
}

function serveIndex(res) {
  fs.readFile(path.join(__dirname, 'index.html'), (error, data) => {
    if (error) {
      const message = Buffer.from('index.html not found', 'utf8');
      res.writeHead(500, {
        'content-type': 'text/plain; charset=utf-8',
        'content-length': message.length,
      });
      res.end(message);
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': data.length,
    });
    res.end(data);
  });
}

function handleSearch(req, res) {
  let raw = '';
  let tooLarge = false;

  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    if (tooLarge) return;
    raw += chunk;
    if (raw.length > MAX_SEARCH_BODY) {
      tooLarge = true;
      raw = '';
    }
  });

  req.on('end', () => {
    if (tooLarge) {
      sendJson(res, 413, { error: 'درخواست بیش از حد بزرگ است.' });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      sendJson(res, 400, { error: 'درخواست نامعتبر است.' });
      return;
    }

    const category = parsed && parsed.category;
    if (typeof category !== 'string' || !/^[a-z0-9-]{1,64}$/.test(category)) {
      sendJson(res, 400, { error: 'دستهٔ انتخاب‌شده نامعتبر است.' });
      return;
    }

    const body = {
      city_ids: [CITY_ID],
      search_data: {
        form_data: {
          data: {
            category: { str: { value: category } },
          },
        },
      },
    };

    if (parsed.pagination_data && typeof parsed.pagination_data === 'object') {
      body.pagination_data = parsed.pagination_data;
    }

    proxyToDivar(res, 'POST', '/v8/postlist/w/search', JSON.stringify(body));
  });

  req.on('error', () => {
    sendJson(res, 400, { error: 'درخواست نامعتبر است.' });
  });
}

const server = http.createServer((req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    pathname = '/';
  }

  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    serveIndex(res);
    return;
  }

  if (req.method === 'GET' && pathname === '/healthz') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/search') {
    handleSearch(req, res);
    return;
  }

  const postMatch = pathname.match(/^\/api\/post\/([A-Za-z0-9_-]{1,32})$/);
  if (req.method === 'GET' && postMatch) {
    proxyToDivar(res, 'GET', '/v8/posts-v2/web/' + postMatch[1], null);
    return;
  }

  sendJson(res, 404, { error: 'مسیر پیدا نشد.' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Divar Arak web server listening on 0.0.0.0:' + PORT);
});
