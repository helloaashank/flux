const CHUNK_SIZE = 16 * 1024;
const HIGH_WATER_MARK = 1024 * 1024;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeRoomCode() {
  return Array.from({ length: 6 }, () => ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)]).join('');
}

function signalUrl() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/signal`;
}

export class TransferClient {
  constructor(role, onEvent) {
    this.role = role;
    this.onEvent = onEvent;
    this.socket = null;
    this.peer = null;
    this.channel = null;
    this.room = null;
    this.files = [];
    this.cancelled = false;
    this.paused = false;
    this.resumeWaiters = [];
    this.currentFile = null;
    this.currentChunks = [];
    this.lastProgressAt = 0;
    this.lastProgressBytes = 0;
    this.startedAt = 0;
  }

  emit(type, payload = {}) {
    this.onEvent?.({ type, ...payload });
  }

  async openSocket() {
    if (this.socket?.readyState === WebSocket.OPEN) return;
    this.emit('status', { status: 'connecting' });
    this.socket = new WebSocket(signalUrl());
    this.socket.onmessage = (event) => this.handleSignal(JSON.parse(event.data));
    this.socket.onclose = () => {
      if (!this.cancelled) this.emit('status', { status: 'disconnected' });
    };
    this.socket.onerror = () => this.emit('error', { message: 'The signaling service could not be reached.' });
    await new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Connection timed out.')), 8000);
      this.socket.onopen = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      this.socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Connection failed.'));
      };
    });
  }

  send(message) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  async createRoom(files) {
    this.files = [...files];
    this.cancelled = false;
    await this.openSocket();
    this.send({ type: 'create-room' });
    await new Promise((resolve, reject) => {
      this.roomResolve = resolve;
      this.roomReject = reject;
      window.setTimeout(() => reject(new Error('Room creation timed out.')), 8000);
    });
    return this.room;
  }

  async joinRoom(room) {
    this.room = room.trim().toUpperCase();
    this.cancelled = false;
    await this.openSocket();
    this.send({ type: 'join-room', room: this.room });
  }

  async handleSignal(message) {
    if (message.type === 'room-created') {
      this.room = message.room;
      this.emit('room', { room: this.room });
      this.emit('status', { status: 'waiting' });
      this.roomResolve?.(this.room);
      return;
    }
    if (message.type === 'room-joined') {
      this.room = message.room;
      this.emit('room', { room: this.room });
      this.emit('status', { status: 'connecting' });
      return;
    }
    if (message.type === 'join-error') {
      this.roomReject?.(new Error(message.message));
      this.emit('error', { message: message.message });
      return;
    }
    if (message.type === 'peer-joined' && this.role === 'sender') {
      this.createPeer(true);
      return;
    }
    if (message.type === 'signal') {
      await this.handlePeerSignal(message.payload);
      return;
    }
    if (message.type === 'peer-left') {
      this.emit('error', { message: 'The other device left the transfer.' });
      this.emit('status', { status: 'disconnected' });
    }
  }

  createPeer(isSender) {
    this.peer?.close();
    this.peer = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    this.peer.onicecandidate = (event) => {
      if (event.candidate) this.send({ type: 'signal', room: this.room, payload: { type: 'ice', candidate: event.candidate } });
    };
    this.peer.onconnectionstatechange = () => {
      const state = this.peer.connectionState;
      if (state === 'connected') this.emit('status', { status: 'connected' });
      if (state === 'failed') this.emit('error', { message: 'The browsers could not establish a direct connection. Try both devices on a different network.' });
    };
    if (isSender) {
      this.channel = this.peer.createDataChannel('relay-files', { ordered: true });
      this.configureChannel();
      this.peer.createOffer().then((offer) => this.peer.setLocalDescription(offer)).then(() => {
        this.send({ type: 'signal', room: this.room, payload: { type: 'offer', description: this.peer.localDescription } });
      }).catch((error) => this.emit('error', { message: error.message }));
    } else {
      this.peer.ondatachannel = (event) => {
        this.channel = event.channel;
        this.configureChannel();
      };
    }
  }

  async handlePeerSignal(payload) {
    if (payload.type === 'offer' && this.role === 'receiver') {
      this.createPeer(false);
      await this.peer.setRemoteDescription(payload.description);
      const answer = await this.peer.createAnswer();
      await this.peer.setLocalDescription(answer);
      this.send({ type: 'signal', room: this.room, payload: { type: 'answer', description: this.peer.localDescription } });
      return;
    }
    if (payload.type === 'answer' && this.role === 'sender') {
      await this.peer.setRemoteDescription(payload.description);
      return;
    }
    if (payload.type === 'ice' && this.peer) {
      try {
        await this.peer.addIceCandidate(payload.candidate);
      } catch {
        // A late candidate can arrive after a connection has already closed.
      }
    }
  }

  configureChannel() {
    this.channel.binaryType = 'arraybuffer';
    this.channel.bufferedAmountLowThreshold = HIGH_WATER_MARK / 2;
    this.channel.onopen = () => {
      this.emit('status', { status: 'connected' });
      if (this.role === 'sender') this.sendFiles();
    };
    this.channel.onclose = () => {
      if (!this.cancelled) this.emit('status', { status: 'disconnected' });
    };
    this.channel.onerror = () => this.emit('error', { message: 'The direct transfer channel failed.' });
    if (this.role === 'receiver') this.channel.onmessage = (event) => this.receiveMessage(event.data);
  }

  async sendFiles() {
    if (this.startedAt) return;
    this.startedAt = performance.now();
    const totalBytes = this.files.reduce((sum, file) => sum + file.size, 0);
    this.send({ type: 'transfer-start', files: this.files.map((file) => ({ name: file.name, size: file.size, type: file.type || 'application/octet-stream' })) });
    let completedBytes = 0;
    try {
      for (const file of this.files) {
        if (this.cancelled) return;
        this.currentFile = { name: file.name, size: file.size, sent: 0 };
        this.send({ type: 'file-start', name: file.name, size: file.size, fileType: file.type || 'application/octet-stream' });
        while (this.currentFile.sent < file.size) {
          await this.waitIfPaused();
          if (this.cancelled) return;
          const next = Math.min(this.currentFile.sent + CHUNK_SIZE, file.size);
          const chunk = await file.slice(this.currentFile.sent, next).arrayBuffer();
          await this.waitForBuffer();
          this.channel.send(chunk);
          this.currentFile.sent = next;
          const totalSent = completedBytes + this.currentFile.sent;
          this.emitProgress(totalSent, totalBytes, file.name);
        }
        completedBytes += file.size;
        this.send({ type: 'file-end' });
      }
      this.send({ type: 'transfer-complete' });
      this.emit('complete', { direction: 'send' });
    } catch (error) {
      if (!this.cancelled) this.emit('error', { message: error.message || 'Transfer failed.' });
    }
  }

  emitProgress(bytes, total, fileName) {
    const now = performance.now();
    const elapsed = Math.max((now - this.startedAt) / 1000, 0.001);
    const speed = bytes / elapsed;
    const remaining = speed > 0 ? (total - bytes) / speed : 0;
    this.emit('progress', { bytes, total, fileName, speed, remaining });
  }

  waitForBuffer() {
    if (this.channel.bufferedAmount <= HIGH_WATER_MARK) return Promise.resolve();
    return new Promise((resolve) => this.channel.addEventListener('bufferedamountlow', resolve, { once: true }));
  }

  waitIfPaused() {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve) => this.resumeWaiters.push(resolve));
  }

  setPaused(value) {
    this.paused = value;
    if (!value) {
      this.resumeWaiters.splice(0).forEach((resolve) => resolve());
    }
    this.emit('paused', { paused: value });
  }

  cancel() {
    this.cancelled = true;
    this.send({ type: 'transfer-cancel' });
    this.channel?.close();
    this.peer?.close();
    this.socket?.close();
    this.emit('cancelled');
  }

  receiveMessage(data) {
    if (typeof data === 'string') {
      const message = JSON.parse(data);
      if (message.type === 'transfer-start') {
        this.totalBytes = message.files.reduce((sum, file) => sum + file.size, 0);
        this.receivedBytes = 0;
        this.emit('transfer-start', { files: message.files });
      } else if (message.type === 'file-start') {
        this.currentFile = { name: message.name, size: message.size, type: message.fileType || 'application/octet-stream', received: 0 };
        this.currentChunks = [];
        this.emit('file-start', { file: this.currentFile });
      } else if (message.type === 'file-end') {
        const blob = new Blob(this.currentChunks, { type: this.currentFile.type });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = this.currentFile.name;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        this.emit('file-complete', { file: this.currentFile });
        this.currentChunks = [];
      } else if (message.type === 'transfer-complete') {
        this.emit('complete', { direction: 'receive' });
      } else if (message.type === 'transfer-cancel') {
        this.emit('cancelled');
      }
      return;
    }
    this.currentChunks.push(data);
    this.currentFile.received += data.byteLength;
    this.receivedBytes += data.byteLength;
    this.emitProgress(this.receivedBytes, this.totalBytes, this.currentFile.name);
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${Math.ceil(seconds)} sec`;
  return `${Math.floor(seconds / 60)} min ${Math.ceil(seconds % 60)} sec`;
}
