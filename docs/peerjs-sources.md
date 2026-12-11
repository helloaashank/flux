# PeerJS sources used for the Vercel signaling fix

PeerJS's official browser guide documents `new Peer()`, custom peer IDs, `peer.connect(peerId)`, the `connection` event, and `DataConnection` open/data events:

- https://peerjs.com/client/getting-started
- https://peerjs.com/client/api/data-connection

PeerJS's official server guide states that the browser client uses PeerServer to broker signaling and that the default client connects to the free PeerJS Cloud server. The server handles signaling; the data connection remains peer-to-peer:

- https://peerjs.com/server/getting-started

Flux now uses a six-character custom PeerJS peer ID as its room code. The Vercel frontend can therefore create and join rooms without a persistent `/signal` WebSocket endpoint running on Vercel.
