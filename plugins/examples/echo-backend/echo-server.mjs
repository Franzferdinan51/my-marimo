// Tiny echo server for the echo-backend example plugin.
//
// Speaks just enough of the bridge's upstream protocol for a text turn:
//   <- { type: 'session.init', payload }
//   -> { type: 'session.created', session_id }
//   <- { type: 'input.append', input: { messages: [...] } }
//   -> response.output.delta / response.output_text.done / response.done
//      with the user's text echoed back.
// Also answers GET /health for the bridge's status probe.
//
// Run standalone:  node plugins/examples/echo-backend/echo-server.mjs
// (ECHO_PORT overrides the default port 19097.)

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';

export function createEchoServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (socket) => {
    socket.on('message', (data) => {
      let event;
      try {
        event = JSON.parse(String(data));
      } catch {
        return;
      }
      if (event.type === 'session.init') {
        socket.send(JSON.stringify({ type: 'session.created', session_id: 'echo-session' }));
        return;
      }
      if (event.type === 'input.append') {
        // turn_based turns arrive as input.messages; duplex tool results
        // arrive as input.item.content. Echo the latest user text either way.
        let text = '';
        const messages = event.input?.messages;
        if (Array.isArray(messages)) {
          const lastUser = [...messages].reverse().find((m) => m && m.role === 'user');
          if (lastUser && typeof lastUser.content === 'string') {
            text = lastUser.content;
          }
        }
        if (!text) {
          const parts = event.input?.item?.content ?? [];
          text = parts
            .filter((part) => part && part.type === 'input_text')
            .map((part) => String(part.text ?? ''))
            .join('');
        }
        socket.send(JSON.stringify({ type: 'response.output.delta', kind: 'text', text }));
        socket.send(JSON.stringify({ type: 'response.output_text.done', text }));
        socket.send(JSON.stringify({ type: 'response.done' }));
      }
    });
  });

  return {
    listen: (port = 0) =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const address = server.address();
          resolve(address && typeof address === 'object' ? address.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        wss.close(() => server.close(() => resolve()));
      })
  };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const app = createEchoServer();
  const port = await app.listen(Number(process.env.ECHO_PORT ?? 19097));
  console.log(`[echo-backend] listening on ws://127.0.0.1:${port}`);
}
