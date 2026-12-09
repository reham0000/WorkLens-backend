// Live updates over Socket.IO. The dashboard connects (as admin) and the server
// pushes a small event whenever data changes, so pages refresh without polling.
import { Server } from 'socket.io';
import { verifyAdminToken } from './auth.js';

let io;

export function initRealtime(httpServer) {
  io = new Server(httpServer, {
    // Any origin may attempt to connect, but only a valid admin token (checked below) receives events.
    cors: { origin: true, credentials: true },
  });

  // Only logged-in admins may receive live events.
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (verifyAdminToken(token)) return next();
    next(new Error('unauthorized'));
  });

  return io;
}

/** Tell every connected dashboard that something changed. */
export function emitChange(event, payload = {}) {
  io?.emit(event, payload);
}
