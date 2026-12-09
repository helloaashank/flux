import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const app = express();
const httpServer = createServer(app);
const rooms = new Map();

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function send(socket, message) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

function leave(socket) {
  if (!socket.room) return;
  const room = rooms.get(socket.room);
  if (room) {
    const other = room.sender === socket ? room.receiver : room.sender;
    if (other) send(other, { type: 'peer-left' });
    if (room.sender === socket) room.sender = null;
    if (room.receiver === socket) room.receiver = null;
    if (!room.sender && !room.receiver) rooms.delete(socket.room);
  }
  socket.room = null;
}

const wss = new WebSocketServer({ noServer: true });
wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return send(socket, { type: 'join-error', message: 'Invalid signaling message.' });
    }

    if (message.type === 'create-room') {
      leave(socket);
      const room = makeCode();
      rooms.set(room, { sender: socket, receiver: null });
      socket.room = room;
      return send(socket, { type: 'room-created', room });
    }

    if (message.type === 'join-room') {
      leave(socket);
      const code = String(message.room || '').toUpperCase();
      const room = rooms.get(code);
      if (!room) return send(socket, { type: 'join-error', message: 'That transfer room does not exist or has expired.' });
      if (room.receiver) return send(socket, { type: 'join-error', message: 'That transfer already has a receiving device.' });
      room.receiver = socket;
      socket.room = code;
      send(socket, { type: 'room-joined', room: code });
      return send(room.sender, { type: 'peer-joined' });
    }

    if (message.type === 'signal' && socket.room) {
      const room = rooms.get(socket.room);
      if (!room) return;
      const other = room.sender === socket ? room.receiver : room.sender;
      if (other) send(other, { type: 'signal', payload: message.payload });
    }
  });

  socket.on('close', () => leave(socket));
});

httpServer.on('upgrade', (request, socket, head) => {
  if (request.url === '/signal') {
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
  }
});

if (isProduction) {
  app.use(express.static(path.join(root, 'dist')));
  app.get('*', (_request, response) => response.sendFile(path.join(root, 'dist', 'index.html')));
} else {
  const vite = await createViteServer({
    root,
    server: {
      middlewareMode: true,
      hmr: { server: httpServer, protocol: 'wss', clientPort: 443 },
    },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`P2P Share listening on http://0.0.0.0:${port}`);
});
