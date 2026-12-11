import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import QRCode from 'qrcode';
import { TransferClient, formatBytes, formatDuration } from './lib/transfer';
import './styles.css';

const statusCopy = {
  idle: ['Ready to relay', 'Choose files or join a transfer.'],
  connecting: ['Connecting', 'Finding the other browser.'],
  waiting: ['Waiting for receiver', 'Open the link on the receiving device.'],
  connected: ['WebRTC connection made', 'Checking the route between browsers.'],
  disconnected: ['Connection closed', 'The other device is no longer connected.'],
  complete: ['Transfer complete', 'The files stayed between the two browsers.'],
};

function normalizeRoomCode(value = '') {
  return value.replace(/[\s-]/g, '').toUpperCase().slice(0, 6);
}

function isRoomCode(value = '') {
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(normalizeRoomCode(value));
}

function App() {
  const roomFromUrl = useMemo(() => normalizeRoomCode(new URLSearchParams(window.location.search).get('room') || ''), []);
  const [view, setView] = useState(roomFromUrl ? 'join' : 'home');
  const [joinCode, setJoinCode] = useState(roomFromUrl);
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [room, setRoom] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState({ bytes: 0, total: 0, speed: 0, remaining: 0, fileName: '' });
  const [diagnostics, setDiagnostics] = useState({ path: 'checking', candidateType: '', protocol: '', rtt: 0, bitrate: 0, direction: '', waterMark: 0 });
  const [receivedFiles, setReceivedFiles] = useState([]);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const clientRef = useRef(null);
  const inputRef = useRef(null);

  const handleEvent = (event) => {
    if (event.type === 'room') {
      setRoom(event.room);
      const url = new URL(window.location.href);
      url.searchParams.set('room', event.room);
      window.history.replaceState({}, '', url);
    }
    if (event.type === 'status') setStatus(event.status);
    if (event.type === 'error') {
      setError(event.message);
      setStatus('disconnected');
    }
    if (event.type === 'paused') setPaused(event.paused);
    if (event.type === 'progress') setProgress(event);
    if (event.type === 'diagnostics') setDiagnostics(event);
    if (event.type === 'transfer-start') {
      setProgress({ bytes: 0, total: event.files.reduce((sum, file) => sum + file.size, 0), speed: 0, remaining: 0, fileName: '' });
      setReceivedFiles(event.files.map((file) => ({ ...file, received: 0, done: false })));
    }
    if (event.type === 'file-start' && event.eventRole === 'receiver') {
      setReceivedFiles((files) => files.map((file) => file.name === event.file.name ? { ...file, active: true } : file));
    }
    if (event.type === 'file-complete' && event.eventRole === 'receiver') {
      setReceivedFiles((files) => files.map((file) => file.name === event.file.name ? { ...file, received: file.size, done: true, active: false } : file));
    }
    if (event.type === 'file-ready' && event.eventRole === 'receiver') {
      setReceivedFiles((files) => files.map((file) => file.name === event.file.name ? { ...file, downloadUrl: event.url } : file));
    }
    if (event.type === 'complete') setStatus('complete');
    if (event.type === 'cancelled') setStatus('disconnected');
  };

  const selectFiles = (files) => {
    const next = Array.from(files || []);
    if (next.length) {
      setSelectedFiles(next);
      setError('');
    }
  };

  const createTransfer = async () => {
    if (!selectedFiles.length) return;
    setRole('sender');
    setView('transfer');
    setStatus('connecting');
    setError('');
    const client = new TransferClient('sender', (event) => handleEvent({ ...event, eventRole: 'sender' }));
    clientRef.current = client;
    try {
      await client.createRoom(selectedFiles);
    } catch (connectionError) {
      setError(connectionError.message);
      setStatus('disconnected');
    }
  };

  const joinTransferCode = async (code) => {
    if (code.length !== 6) return setError('Enter the six-character transfer code.');
    setRole('receiver');
    setView('transfer');
    setStatus('connecting');
    setError('');
    const client = new TransferClient('receiver', (event) => handleEvent({ ...event, eventRole: 'receiver' }));
    clientRef.current = client;
    try {
      await client.joinRoom(code);
      setRoom(code);
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url);
    } catch (connectionError) {
      setError(connectionError.message);
      setStatus('disconnected');
    }
  };

  const joinTransfer = async (event) => {
    event?.preventDefault();
    await joinTransferCode(normalizeRoomCode(joinCode));
  };

  const handleScan = (rawValue) => {
    const value = rawValue.trim();
    setScannerOpen(false);
    if (!value) return;

    let parsedUrl;
    try {
      parsedUrl = new URL(value);
    } catch {
      parsedUrl = null;
    }

    if (parsedUrl && parsedUrl.origin === window.location.origin && parsedUrl.pathname === window.location.pathname) {
      const code = normalizeRoomCode(parsedUrl.searchParams.get('room') || '');
      if (isRoomCode(code)) {
        setJoinCode(code);
        void joinTransferCode(code);
        return;
      }
    }

    if (isRoomCode(value)) {
      const code = normalizeRoomCode(value);
      setJoinCode(code);
      void joinTransferCode(code);
      return;
    }

    const isWebUrl = parsedUrl && ['http:', 'https:'].includes(parsedUrl.protocol);
    setScanResult(isWebUrl ? { kind: 'external-url', value } : { kind: 'data', value });
  };

  const reset = () => {
    clientRef.current?.cancel();
    clientRef.current = null;
    setView('home');
    setRole('');
    setRoom('');
    setStatus('idle');
    setError('');
    setProgress({ bytes: 0, total: 0, speed: 0, remaining: 0, fileName: '' });
    setDiagnostics({ path: 'checking', candidateType: '', protocol: '', rtt: 0, bitrate: 0, direction: '', waterMark: 0 });
    setReceivedFiles([]);
    setSelectedFiles([]);
    setJoinCode('');
    window.history.replaceState({}, '', window.location.pathname);
  };

  const togglePause = () => {
    const next = !paused;
    clientRef.current?.setPaused(next);
    setPaused(next);
  };

  if (view === 'transfer') {
    return <TransferView role={role} room={room} status={status} error={error} paused={paused} progress={progress} diagnostics={diagnostics} selectedFiles={selectedFiles} receivedFiles={receivedFiles} onPause={togglePause} onCancel={reset} onReset={reset} />;
  }

  return (
    <main className="shell">
      <Header />
      <section className="hero-grid">
        <div className="hero-copy">
          <div className="eyebrow"><span className="relay-dot" /> direct browser-to-browser transfer</div>
          <h1>Move a file.<br /><em>Keep the handoff.</em></h1>
          <p className="hero-lede">Flux sends files straight from one browser to another. No uploads, no accounts, no storage shelf in the middle.</p>
          <div className="trust-line"><span className="lock-mark">↗</span><span>File contents never touch our server.</span></div>
        </div>
        <div className="hero-note">
          <span className="note-index">01 / 02</span>
          <p>Start a transfer on this device, then open the link on the device that should receive it.</p>
          <div className="note-rule" />
          <p className="mono tiny">WEBRTC · EPHEMERAL SIGNAL · NO CLOUD STORAGE</p>
        </div>
      </section>

      <section className="workspace-grid">
        <div className="work-card primary-card">
          <div className="card-head"><span className="section-label">01 / send something</span><span className="card-status">sender mode</span></div>
          <div className="drop-zone" onClick={() => inputRef.current?.click()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); selectFiles(event.dataTransfer.files); }}>
            <input ref={inputRef} type="file" multiple hidden onChange={(event) => selectFiles(event.target.files)} />
            <div className="drop-icon">+</div>
            <h2>{selectedFiles.length ? `${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} ready` : 'Drop files here'}</h2>
            <p>{selectedFiles.length ? 'Add more by dropping again or choose a different set.' : 'or click to browse this device'}</p>
          </div>
          {selectedFiles.length > 0 && <FileList files={selectedFiles} />}
          <button className="button button-primary" disabled={!selectedFiles.length} onClick={createTransfer}>Create transfer <span>→</span></button>
        </div>

        <div className="side-stack">
          <div className="work-card join-card">
            <div className="card-head"><span className="section-label">02 / receive</span><span className="card-status">receiver mode</span></div>
            <h2>Join a transfer</h2>
            <p>Paste the short code from the sending device, or open its share link.</p>
            <form className="join-form" onSubmit={joinTransfer}>
              <input aria-label="Transfer code" value={joinCode} onChange={(event) => setJoinCode(normalizeRoomCode(event.target.value))} placeholder="ABC234" maxLength={6} />
              <button className="button button-ink" type="submit">Join <span>↗</span></button>
            </form>
            <button className="scan-trigger" type="button" onClick={() => setScannerOpen(true)}>Scan a QR code with camera <span>⌁</span></button>
            {error && view === 'home' && <p className="form-error">{error}</p>}
          </div>
          <div className="side-note">
            <span className="section-label">Why Flux?</span>
            <p>Direct means your files travel between browsers over an encrypted WebRTC channel. Flux only helps the browsers find each other.</p>
            <div className="side-note-bottom"><span className="mono tiny">NO ACCOUNT REQUIRED</span><span className="arrow-stamp">↗</span></div>
          </div>
        </div>
      </section>
      <Footer />
      {scannerOpen && <QRScanner onClose={() => setScannerOpen(false)} onResult={handleScan} />}
      {scanResult && <ScanResult result={scanResult} onClose={() => setScanResult(null)} />}
    </main>
  );
}

function QRScanner({ onClose, onResult }) {
  const videoRef = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let controls;
    let active = true;
    (async () => {
      try {
        const { BrowserQRCodeReader } = await import('@zxing/browser');
        if (!active) return;
        const reader = new BrowserQRCodeReader();
        controls = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result, decodeError) => {
          if (!active || !result) {
            if (decodeError && decodeError.name !== 'NotFoundException') setError('The camera could not read that QR code. Try holding it steady.');
            return;
          }
          active = false;
          controls?.stop();
          onResult(result.getText());
        });
      } catch {
        if (active) setError('Camera access was blocked or is not available in this browser.');
      }
    })();

    return () => {
      active = false;
      controls?.stop();
    };
  }, [onResult]);

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="scanner-modal" role="dialog" aria-modal="true" aria-labelledby="scanner-title">
      <div className="modal-head"><div><span className="section-label">Flux scanner</span><h2 id="scanner-title">Scan any QR code.</h2></div><button className="text-button" type="button" onClick={onClose}>Close ×</button></div>
      <div className="scanner-frame"><video ref={videoRef} autoPlay muted playsInline /><span className="scanner-corners" /></div>
      <p className="scanner-help">Flux room links open directly. Other links ask before leaving Flux; plain QR data stays here.</p>
      {error && <p className="form-error">{error}</p>}
    </section>
  </div>;
}

function ScanResult({ result, onClose }) {
  const leaveSite = () => { window.location.assign(result.value); };
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="scanner-modal result-modal" role="dialog" aria-modal="true" aria-labelledby="scan-result-title">
      <div className="modal-head"><div><span className="section-label">QR result</span><h2 id="scan-result-title">{result.kind === 'external-url' ? 'Leave Flux?' : 'QR data found'}</h2></div><button className="text-button" type="button" onClick={onClose}>Close ×</button></div>
      <p>{result.kind === 'external-url' ? 'This QR code points outside the Flux website.' : 'This QR code contains text or data, not a Flux room link.'}</p>
      <div className="scan-value">{result.value}</div>
      <div className="result-actions">{result.kind === 'external-url' && <button className="button button-ink" type="button" onClick={leaveSite}>Leave Flux <span>↗</span></button>}<button className="button button-quiet" type="button" onClick={onClose}>{result.kind === 'external-url' ? 'Stay on Flux' : 'Done'}</button></div>
    </section>
  </div>;
}

function Header() {
  return <header className="site-header"><a className="wordmark" href="/" aria-label="Flux home"><span className="wordmark-loop">F</span>lux<span className="wordmark-dot" /></a><div className="header-meta"><span className="status-pip" /> <span className="mono tiny">PRIVATE BY DEFAULT</span></div></header>;
}

function Footer() {
  return <footer className="site-footer"><span>Flux / 2026</span><span className="mono tiny">THE SHORTEST PATH BETWEEN TWO DEVICES</span></footer>;
}

function FileList({ files }) {
  return <div className="file-list">{files.map((file) => <div className="file-row" key={`${file.name}-${file.lastModified}`}><span className="file-type">{file.name.split('.').pop()?.slice(0, 4).toUpperCase() || 'FILE'}</span><span className="file-name">{file.name}</span><span className="file-size mono tiny">{formatBytes(file.size)}</span></div>)}</div>;
}

function TransferView({ role, room, status, error, paused, progress, diagnostics, selectedFiles, receivedFiles, onPause, onCancel, onReset }) {
  const qrCanvas = useRef(null);
  const [copied, setCopied] = useState('');
  const link = `${window.location.origin}/?room=${room}`;
  useEffect(() => {
    if (room && qrCanvas.current) QRCode.toCanvas(qrCanvas.current, link, { width: 156, margin: 1, color: { dark: '#151515', light: '#f6f0e6' } });
  }, [room, link]);

  const copyValue = async (value, label) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied((current) => current === label ? '' : current), 1800);
    } catch {
      setCopied('error');
      window.setTimeout(() => setCopied((current) => current === 'error' ? '' : current), 1800);
    }
  };
  const total = progress.total || (role === 'sender' ? selectedFiles.reduce((sum, file) => sum + file.size, 0) : 0);
  const percent = total ? Math.min(100, (progress.bytes / total) * 100) : 0;
  const [title, detail] = statusCopy[status] || statusCopy.idle;

  return <main className="shell transfer-shell">
    <Header />
    <section className="transfer-topline"><button className="text-button" onClick={onCancel}>← Back</button><span className="mono tiny">TRANSFER / {role === 'sender' ? 'OUT' : 'IN'}</span><span className={`live-badge ${status}`}>{status === 'complete' ? 'done' : status}</span></section>
    <section className="transfer-layout">
      <div className="transfer-main">
        <div className="eyebrow"><span className="relay-dot" /> {role === 'sender' ? 'sending from this device' : 'receiving on this device'}</div>
        <h1>{title}<br /><em>{detail}</em></h1>
        {error ? <div className="error-box"><strong>Transfer paused</strong><span>{error}</span><button className="text-button" onClick={onReset}>Start over →</button></div> : null}
        <div className="progress-panel">
          <div className="progress-meta"><span>{progress.fileName || (role === 'sender' ? 'Files are ready' : 'Waiting for files')}</span><span className="mono tiny">{total ? `${Math.round(percent)}%` : '—'}</span></div>
          <div className="progress-track"><div className="progress-fill" style={{ width: `${percent}%` }} /></div>
          <div className="progress-stats"><span>{formatBytes(progress.bytes)} of {formatBytes(total)}</span><span className="mono tiny">{progress.speed ? `APP ${formatBytes(progress.speed)}/s` : 'DIRECT CHANNEL'}</span><span>{progress.remaining ? `${formatDuration(progress.remaining)} left` : ''}</span></div>
        </div>
        {role === 'sender' && <div className="transfer-actions"><button className="button button-ink" onClick={onPause} disabled={status === 'complete' || status === 'disconnected'}>{paused ? 'Resume' : 'Pause'} <span>{paused ? '▶' : 'Ⅱ'}</span></button><button className="button button-quiet" onClick={onCancel}>Cancel transfer</button></div>}
        {role === 'receiver' && receivedFiles.length > 0 && <div className="received-list"><div className="section-label">incoming files</div>{receivedFiles.map((file) => <div className="received-row" key={file.name}><span className={`received-check ${file.done ? 'done' : ''}`}>{file.done ? '✓' : '·'}</span><span>{file.name}</span><span className="mono tiny">{file.done && file.downloadUrl ? <a className="download-link" href={file.downloadUrl} download={file.name}>download again</a> : file.done ? 'ready' : formatBytes(file.size)}</span></div>)}</div>}
      </div>
      <aside className="transfer-rail">
        <div className="room-card"><span className="section-label">share this room</span><div className="room-code">{room || '······'}</div><p className="mono tiny">OPEN THE LINK OR TYPE THE CODE</p><div className="room-actions"><button className="button button-ink" onClick={() => copyValue(link, 'link')}>{copied === 'link' ? 'Link copied' : copied === 'error' ? 'Copy failed' : 'Copy link'} <span>↗</span></button><button className="button button-quiet" onClick={() => copyValue(room, 'code')}>{copied === 'code' ? 'Code copied' : copied === 'error' ? 'Copy failed' : 'Copy code'}</button></div></div>
        <div className="qr-card"><canvas ref={qrCanvas} /><div><span className="section-label">scan to join</span><p>Point the receiving device at this square.</p></div></div>
        <div className="connection-note"><span className="status-pip" /><div><strong>{diagnostics.path === 'relay' ? 'Relayed connection' : diagnostics.path === 'direct' ? 'Direct connection' : 'Checking connection'}</strong><p>{diagnostics.path === 'relay' ? 'Traffic is passing through a TURN relay.' : diagnostics.path === 'direct' ? 'File bytes are moving directly between the browsers.' : 'Waiting for the selected WebRTC route.'}</p><p className="mono tiny">{diagnostics.direction ? `${diagnostics.direction} wire` : 'ICE'}{diagnostics.candidateType ? ` · ${diagnostics.candidateType}` : ''}{diagnostics.rtt ? ` · ${Math.round(diagnostics.rtt * 1000)} ms RTT` : ''}{diagnostics.bitrate ? ` · ${formatBytes(diagnostics.bitrate)}/s` : ''}{diagnostics.waterMark ? ` · ${formatBytes(diagnostics.waterMark)} window` : ''}</p></div></div>
      </aside>
    </section>
    <Footer />
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
