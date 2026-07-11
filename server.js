const express = require('express');
const path = require('path');
const wa = require('./wa-client');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Enable CORS for PHP requests
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', '*');
    next();
});

// Store pairing requests (phone -> {code, verified})
const pairingRequests = new Map();
// Store connected users (userId -> phone)
const connectedUsers = new Map();

// State tracking
let currentState = { isConnected: false, qrBuffer: null, pairingCode: null, phone: '', name: '' };
wa.onStateChange((state) => { currentState = state; });

// === API ENDPOINTS ===

// 1. Get instance status
app.get('/api/status', (req, res) => {
    res.json({
        success: true,
        connected: currentState.isConnected,
        phone: currentState.phone,
        name: currentState.name,
        hasQr: !!currentState.qrBuffer,
        hasPairing: !!currentState.pairingCode,
    });
});

// 2. Get QR code
app.get('/api/qr', (req, res) => {
    if (currentState.isConnected) {
        return res.json({ success: false, error: 'Already connected' });
    }
    if (currentState.qrBuffer) {
        res.json({ success: true, qr: currentState.qrBuffer });
    } else {
        res.json({ success: false, error: 'No QR available yet. Try again.' });
    }
});

// 3. Request pairing code
app.post('/api/pairing', async (req, res) => {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ success: false, error: 'Phone required' });

    try {
        const code = await wa.requestPairingCode(phone);
        pairingRequests.set(code, { phone, verified: false, createdAt: Date.now() });
        res.json({ success: true, code, expires_in: 300 });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// 4. Get current pairing code (from state)
app.get('/api/pairing-code', (req, res) => {
    if (currentState.pairingCode) {
        res.json({ success: true, code: currentState.pairingCode });
    } else {
        res.json({ success: false, error: 'No pairing code' });
    }
});

// 5. Verify pairing code and mark user as connected
app.post('/api/verify', (req, res) => {
    const { code, userId } = req.body;
    if (!code) return res.status(400).json({ success: false, error: 'Code required' });

    // Check if the pairing code matches current state
    if (currentState.pairingCode === code || currentState.isConnected) {
        // Find the phone from pairing requests
        let phone = currentState.phone;
        if (!phone && pairingRequests.has(code)) {
            phone = pairingRequests.get(code).phone;
        }

        if (phone) {
            connectedUsers.set(parseInt(userId) || userId, phone);
            res.json({ success: true, phone, message: 'WhatsApp connected!' });
        } else {
            res.json({ success: true, message: 'WhatsApp connected!' });
        }
    } else {
        res.json({ success: false, error: 'Invalid code. Try scanning QR instead.' });
    }
});

// 6. Send message
app.post('/api/send', async (req, res) => {
    const { to, message } = req.body;
    if (!to || !message) return res.status(400).json({ success: false, error: 'Missing params' });

    try {
        await wa.sendMessage(to, message);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// 7. Get chats
app.get('/api/chats', async (req, res) => {
    try {
        const chats = await wa.getChats(parseInt(req.query.limit) || 50);
        res.json({ success: true, chats });
    } catch (e) {
        res.json({ success: false, error: e.message, chats: [] });
    }
});

// 8. Get connected users list
app.get('/api/connected-users', (req, res) => {
    const users = [];
    for (const [userId, phone] of connectedUsers) {
        users.push({ userId, phone });
    }
    res.json({ success: true, users });
});

// 9. Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
});

// 10. Reset/restart connection
app.post('/api/reset', async (req, res) => {
    try {
        // Clear connected users
        connectedUsers.clear();
        res.json({ success: true, message: 'Reset requested. Wait for new QR.' });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

// Start server
app.listen(PORT, '127.0.0.1', () => {
    console.log(`WA Gateway running on port ${PORT}`);
    console.log(`cPanel: Use host=127.0.0.1 port=${PORT}`);
});

// Start WhatsApp instance
wa.startInstance().catch(console.error);

// Periodic cleanup of old pairing requests
setInterval(() => {
    const now = Date.now();
    for (const [code, data] of pairingRequests) {
        if (now - data.createdAt > 300000) { // 5 min expiry
            pairingRequests.delete(code);
        }
    }
}, 60000);
