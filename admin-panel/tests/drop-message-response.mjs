// Local-only fault injection: forward one matching message, then drop its response.
// Run with QA_DROP_TEXT and route an emulator through adb reverse tcp:18004 tcp:18004.
import http from 'node:http';

const text = process.env.QA_DROP_TEXT;
if (!text) throw new Error('Set QA_DROP_TEXT to a unique local test message.');
let dropped = false;

http.createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks);
    const upstream = http.request({
      hostname: '127.0.0.1', port: 8004, method: request.method,
      path: request.url, headers: { ...request.headers, host: 'localhost:8004' },
    }, (upstreamResponse) => {
      const isTarget = !dropped && request.method === 'POST' && request.url === '/api/message/' &&
        JSON.parse(body.toString()).text === text;
      if (isTarget && upstreamResponse.statusCode === 201) {
        dropped = true;
        upstreamResponse.resume();
        upstreamResponse.on('end', () => {
          console.log('Saved message response deliberately dropped.');
          response.destroy();
        });
      } else {
        response.writeHead(upstreamResponse.statusCode, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      }
    });
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    upstream.end(body);
  });
}).listen(18004, '127.0.0.1', () => console.log('Local response-drop proxy ready.'));
