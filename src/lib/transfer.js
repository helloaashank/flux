import { Peer } from 'peerjs';

const CHUNK_SIZE = 64 * 1024;
const PREFETCH_DEPTH = 4;
const WRITE_BATCH_SIZE = 1024 * 1024;
const MIN_HIGH_WATER_MARK = 2 * 1024 * 1024;
const MAX_HIGH_WATER_MARK = 8 * 1024 * 1024;
const DOWNLOAD_RETENTION = 10 * 60 * 1000;
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_TIMEOUT = 12_000;

function makeRoomCode() {
  return Array.from({ length: 6 }, () => ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)]).join('');
}

function errorMessage(error, role) {
  if (error?.type === 'peer-unavailable') return 'That transfer room does not exist or the sender has left.';
  if (error?.type === 'unavailable-id') return 'That room code is already in use.';
  if (error?.type === 'network') return 'The PeerJS signaling service could not be reached.';
  if (role === 'receiver') return 'The receiving device could not connect to that room.';
  return error?.message || 'The transfer could not be started.';
}

export class TransferClient {
  constructor(role, onEvent) {
    this.role = role;
    this.onEvent = onEvent;
    this.peer = null;
    this.channel = null;
    this.room = null;
    this.files = [];
    this.cancelled = false;
    this.paused = false;
    this.resumeWaiters = [];
    this.currentFile = null;
    this.fileSink = null;
    this.receiveQueue = Promise.resolve();
    this.startedAt = 0;
    this.totalBytes = 0;
    this.receivedBytes = 0;
    this.highWaterMark = 4 * 1024 * 1024;
    this.lowWaterMark = 2 * 1024 * 1024;
    this.statsTimer = null;
    this.previousStats = null;
    this.downloads = [];
  }

  emit(type, payload = {}) {
    this.onEvent?.({ type, ...payload });
  }

  waitForPeer(peer) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        callback(value);
      };
      const timeout = window.setTimeout(() => finish(reject, new Error('The signaling service timed out.')), PEER_TIMEOUT);
      peer.once('open', (id) => finish(resolve, id));
      peer.once('error', (error) => finish(reject, error));
    });
  }

  async createPeer(id) {
    this.emit('status', { status: 'connecting' });
    const peer = new Peer(id, { debug: 0 });
    try {
      await this.waitForPeer(peer);
      this.peer = peer;
      peer.on('disconnected', () => {
        if (!this.cancelled) this.emit('status', { status: 'disconnected' });
      });
      peer.on('error', (error) => {
        if (!this.cancelled) this.emit('error', { message: errorMessage(error, this.role) });
      });
      return peer;
    } catch (error) {
      peer.destroy();
      throw error;
    }
  }

  async createRoom(files) {
    this.files = [...files];
    this.cancelled = false;
    let lastError;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const candidate = makeRoomCode();
      try {
        const peer = await this.createPeer(candidate.toLowerCase());
        this.room = candidate;
        peer.on('connection', (connection) => {
          if (this.channel || this.cancelled) {
            connection.close();
            return;
          }
          this.configureChannel(connection);
        });
        this.emit('room', { room: this.room });
        this.emit('status', { status: 'waiting' });
        return this.room;
      } catch (error) {
        lastError = error;
        if (error?.type !== 'unavailable-id') break;
      }
    }
    throw new Error(errorMessage(lastError, this.role));
  }

  async joinRoom(room) {
    this.room = room.replace(/[\s-]/g, '').toUpperCase();
    this.cancelled = false;
    const peer = await this.createPeer();
    this.emit('room', { room: this.room });
    const connection = peer.connect(this.room.toLowerCase(), {
      reliable: true,
      serialization: 'raw',
      label: 'flux-files',
    });
    this.configureChannel(connection);
  }

  configureChannel(connection) {
    this.channel = connection;
    connection.on('open', () => {
      this.emit('status', { status: 'connected' });
      this.startStatsMonitoring(connection);
      if (this.role === 'sender') this.sendFiles();
    });
    connection.on('data', (data) => {
      this.receiveQueue = this.receiveQueue
        .then(() => this.receiveMessage(data))
        .catch((error) => {
          if (!this.cancelled) this.emit('error', { message: error.message || 'The file could not be received.' });
        });
    });
    connection.on('close', () => {
      this.stopStatsMonitoring();
      if (!this.cancelled) this.emit('status', { status: 'disconnected' });
    });
    connection.on('error', (error) => {
      if (!this.cancelled) this.emit('error', { message: errorMessage(error, this.role) });
    });
  }

  startStatsMonitoring(connection) {
    this.stopStatsMonitoring();
    this.previousStats = null;
    this.statsTimer = window.setInterval(() => this.updateStats(connection), 1000);
    this.updateStats(connection);
  }

  stopStatsMonitoring() {
    if (this.statsTimer) window.clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.previousStats = null;
  }

  async updateStats(connection) {
    const peerConnection = connection.peerConnection;
    if (!peerConnection?.getStats || this.cancelled) return;
    try {
      const report = await peerConnection.getStats();
      const stats = Array.from(report.values());
      const pair = stats.find((item) => item.type === 'candidate-pair' && (item.selected || item.nominated) && item.state === 'succeeded')
        || stats.find((item) => item.type === 'candidate-pair' && item.state === 'succeeded');
      if (!pair) return;
      const localCandidate = report.get(pair.localCandidateId);
      const remoteCandidate = report.get(pair.remoteCandidateId);
      const localType = localCandidate?.candidateType || '';
      const remoteType = remoteCandidate?.candidateType || '';
      const candidateType = [localType, remoteType].filter(Boolean).join('/') || 'unknown';
      const path = localType === 'relay' || remoteType === 'relay'
        ? 'relay'
        : ['host', 'srflx', 'prflx'].includes(localType) && ['host', 'srflx', 'prflx'].includes(remoteType)
          ? 'direct'
          : 'checking';
      const now = performance.now();
      const previous = this.previousStats;
      const elapsed = previous ? Math.max((now - previous.time) / 1000, 0.001) : 0;
      const bytes = Number(this.role === 'receiver' ? pair.bytesReceived || 0 : pair.bytesSent || 0);
      const bitrate = previous && bytes >= previous.bytes ? (bytes - previous.bytes) / elapsed : 0;
      this.previousStats = { time: now, bytes };
      if (this.role === 'sender' && bitrate > 0 && pair.currentRoundTripTime > 0) {
        const bandwidthDelayProduct = bitrate * pair.currentRoundTripTime;
        const target = Math.min(MAX_HIGH_WATER_MARK, Math.max(MIN_HIGH_WATER_MARK, bandwidthDelayProduct * 8));
        this.highWaterMark = Math.round(target / CHUNK_SIZE) * CHUNK_SIZE;
        this.lowWaterMark = Math.max(CHUNK_SIZE, Math.floor(this.highWaterMark / 2));
      }
      this.emit('diagnostics', {
        path,
        candidateType,
        protocol: pair.protocol || localCandidate?.protocol || '',
        rtt: Number(pair.currentRoundTripTime || 0),
        bitrate,
        direction: this.role === 'sender' ? 'outbound' : 'inbound',
        waterMark: this.role === 'sender' ? this.highWaterMark : 0,
      });
    } catch {
      // Stats are diagnostic only; a browser may reject a poll while reconnecting.
    }
  }

  sendControl(fluxType, payload = {}) {
    this.channel?.send(JSON.stringify({ fluxType, ...payload }));
  }

  async sendFiles() {
    if (this.startedAt) return;
    this.startedAt = performance.now();
    const totalBytes = this.files.reduce((sum, file) => sum + file.size, 0);
    this.sendControl('transfer-start', { files: this.files.map((file) => ({ name: file.name, size: file.size, type: file.type || 'application/octet-stream' })) });
    let completedBytes = 0;
    try {
      for (const file of this.files) {
        if (this.cancelled) return;
        this.currentFile = { name: file.name, size: file.size, sent: 0 };
        this.sendControl('file-start', { name: file.name, size: file.size, fileType: file.type || 'application/octet-stream' });
        let nextOffset = 0;
        const pendingChunks = [];
        const fillPrefetchQueue = () => {
          while (nextOffset < file.size && pendingChunks.length < PREFETCH_DEPTH) {
            const start = nextOffset;
            const end = Math.min(start + CHUNK_SIZE, file.size);
            pendingChunks.push({ end, promise: file.slice(start, end).arrayBuffer() });
            nextOffset = end;
          }
        };
        fillPrefetchQueue();
        while (pendingChunks.length) {
          await this.waitIfPaused();
          if (this.cancelled) return;
          const nextChunk = pendingChunks.shift();
          const chunk = await nextChunk.promise;
          await this.waitForBuffer();
          this.channel.send(chunk);
          this.currentFile.sent = nextChunk.end;
          fillPrefetchQueue();
          this.emitProgress(completedBytes + this.currentFile.sent, totalBytes, file.name);
        }
        completedBytes += file.size;
        this.sendControl('file-end');
      }
      this.sendControl('transfer-complete');
      this.emit('complete', { direction: 'send' });
    } catch (error) {
      if (!this.cancelled) this.emit('error', { message: error.message || 'Transfer failed.' });
    }
  }

  emitProgress(bytes, total, fileName) {
    const elapsed = Math.max((performance.now() - this.startedAt) / 1000, 0.001);
    const speed = bytes / elapsed;
    const remaining = speed > 0 ? (total - bytes) / speed : 0;
    this.emit('progress', { bytes, total, fileName, speed, remaining });
  }

  async waitForBuffer() {
    const dataChannel = this.channel?.dataChannel;
    if (!dataChannel) return;
    while (dataChannel.bufferedAmount > this.highWaterMark) {
      dataChannel.bufferedAmountLowThreshold = this.lowWaterMark;
      await new Promise((resolve) => {
        const onLow = () => {
          dataChannel.removeEventListener('bufferedamountlow', onLow);
          resolve();
        };
        dataChannel.addEventListener('bufferedamountlow', onLow);
        if (dataChannel.bufferedAmount <= this.lowWaterMark) onLow();
      });
    }
  }

  waitIfPaused() {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve) => this.resumeWaiters.push(resolve));
  }

  setPaused(value) {
    this.paused = value;
    if (!value) this.resumeWaiters.splice(0).forEach((resolve) => resolve());
    this.emit('paused', { paused: value });
  }

  cancel() {
    this.cancelled = true;
    this.stopStatsMonitoring();
    if (this.role === 'receiver') void this.discardFileSink();
    void this.clearDownloads();
    this.sendControl('transfer-cancel');
    this.channel?.close();
    this.peer?.destroy();
    this.emit('cancelled');
  }

  async receiveMessage(data) {
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (data && typeof data === 'object' && !ArrayBuffer.isView(data) && !(data instanceof ArrayBuffer) && !(data instanceof Blob) && data.fluxType) {
      if (data.fluxType === 'transfer-start') {
        this.totalBytes = data.files.reduce((sum, file) => sum + file.size, 0);
        this.receivedBytes = 0;
        this.emit('transfer-start', { files: data.files });
      } else if (data.fluxType === 'file-start') {
        this.currentFile = { name: data.name, size: data.size, type: data.fileType || 'application/octet-stream', received: 0 };
        this.fileSink = await this.createFileSink(data.name);
        this.emit('file-start', { file: this.currentFile });
      } else if (data.fluxType === 'file-end') {
        await this.finishFileSink();
      } else if (data.fluxType === 'transfer-complete') {
        this.emit('complete', { direction: 'receive' });
      } else if (data.fluxType === 'transfer-cancel') {
        await this.discardFileSink();
        this.emit('cancelled');
      }
      return;
    }

    const chunk = data instanceof Blob
      ? await data.arrayBuffer()
      : data instanceof ArrayBuffer
        ? data
      : ArrayBuffer.isView(data)
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : null;
    if (!chunk || !this.currentFile) return;
    await this.fileSink.write(chunk);
    this.currentFile.received += chunk.byteLength;
    this.receivedBytes += chunk.byteLength;
    this.emitProgress(this.receivedBytes, this.totalBytes, this.currentFile.name);
  }

  async createFileSink(fileName) {
    const fallback = { chunks: [], write(chunk) { this.chunks.push(chunk); } };
    if (!navigator.storage?.getDirectory) return fallback;

    try {
      const root = await navigator.storage.getDirectory();
      const suffix = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const safeName = fileName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'download';
      const tempName = `.flux-${suffix}-${safeName}`;
      const handle = await root.getFileHandle(tempName, { create: true });
      const writable = await handle.createWritable();
      return {
        root,
        handle,
        tempName,
        writable,
        pendingChunks: [],
        pendingBytes: 0,
        async write(chunk) {
          this.pendingChunks.push(chunk);
          this.pendingBytes += chunk.byteLength;
          if (this.pendingBytes >= WRITE_BATCH_SIZE) await this.flush();
        },
        async flush() {
          if (!this.pendingBytes) return;
          const chunks = this.pendingChunks;
          this.pendingChunks = [];
          this.pendingBytes = 0;
          await this.writable.write(new Blob(chunks));
        },
      };
    } catch {
      return fallback;
    }
  }

  async finishFileSink() {
    const file = this.currentFile;
    const sink = this.fileSink;
    if (!file || !sink) return;
    if (sink.flush) await sink.flush();
    if (sink.writable) await sink.writable.close();
    const blob = sink.handle ? await sink.handle.getFile() : new Blob(sink.chunks, { type: file.type });
    const url = URL.createObjectURL(blob);
    const download = { url, root: sink.root, tempName: sink.tempName };
    download.timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      if (download.root) download.root.removeEntry(download.tempName).catch(() => {});
      this.downloads = this.downloads.filter((item) => item !== download);
    }, DOWNLOAD_RETENTION);
    this.downloads.push(download);
    this.emit('file-ready', { file, url });
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    this.fileSink = null;
    this.emit('file-complete', { file });
  }

  async clearDownloads() {
    const downloads = this.downloads.splice(0);
    await Promise.all(downloads.map(async (download) => {
      window.clearTimeout(download.timer);
      URL.revokeObjectURL(download.url);
      if (download.root) await download.root.removeEntry(download.tempName).catch(() => {});
    }));
  }

  async discardFileSink() {
    const sink = this.fileSink;
    this.fileSink = null;
    if (!sink) return;
    try {
      if (sink.writable?.abort) await sink.writable.abort();
    } finally {
      if (sink.root) await sink.root.removeEntry(sink.tempName).catch(() => {});
    }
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
