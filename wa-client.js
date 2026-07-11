const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

const AUTH_DIR = path.join(__dirname, 'auth');
const STATE_FILE = path.join(__dirname, 'state.json');

// Ensure auth directory
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

let sock = null;
let qrBuffer = null;
let pairingCode = null;
let isConnected = false;
let connectionPhone = '';
let connectionName = '';
let stateListeners = [];

function loadState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        }
    } catch (e) {}
    return { instancePhone: '', instanceName: '', lastPairing: '' };
}

function saveState(data) {
    const state = loadState();
    Object.assign(state, data);
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function onStateChange(callback) {
    stateListeners.push(callback);
}

function notifyListeners() {
    const data = { isConnected, qrBuffer, pairingCode, connectionPhone, connectionName };
    stateListeners.forEach(cb => cb(data));
}

async function startInstance() {
    const { version, isLatest } = await fetchLatestBaileysVersion();
    console.log(`Using WA version: ${version.join('.')}, latest: ${isLatest}`);

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

    sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ['Aqua Gateway', 'Chrome', '120.0'],
        generateHighQualityLink: true,
    });

    // QR event
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            const QRCode = require('qrcode');
            qrBuffer = await QRCode.toDataURL(qr, { width: 300, margin: 1 });
            pairingCode = null;
            notifyListeners();
            console.log('New QR code generated');
        }

        if (connection === 'open') {
            isConnected = true;
            qrBuffer = null;
            pairingCode = null;

            // Get connected phone info
            try {
                const user = sock.user;
                if (user) {
                    connectionPhone = user.id ? user.id.split(':')[0] : '';
                    connectionName = user.name || user.verifiedName || '';
                    saveState({ instancePhone: connectionPhone, instanceName: connectionName });
                }
            } catch (e) {}

            notifyListeners();
            console.log('WhatsApp connected:', connectionPhone);
        }

        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            isConnected = false;
            notifyListeners();
            console.log('WhatsApp disconnected, reconnecting:', shouldReconnect);

            if (shouldReconnect) {
                setTimeout(() => startInstance(), 3000);
            } else {
                // Logged out - clear auth
                fs.rmSync(AUTH_DIR, { recursive: true, force: true });
                fs.mkdirSync(AUTH_DIR, { recursive: true });
                saveState({ instancePhone: '', instanceName: '' });
            }
        }
    });

    // Credentials update
    sock.ev.on('creds.update', saveCreds);

    // Messages
    sock.ev.on('messages.upsert', async (msg) => {
        // Can be used for storing messages
    });
}

async function requestPairingCode(phone) {
    if (!sock) throw new Error('Socket not initialized');
    const code = await sock.requestPairingCode(phone);
    pairingCode = code;
    qrBuffer = null;
    notifyListeners();
    return code;
}

async function getConnectionStatus() {
    return {
        connected: isConnected,
        phone: connectionPhone,
        name: connectionName,
        hasQr: !!qrBuffer,
        hasPairing: !!pairingCode,
    };
}

async function sendMessage(to, text) {
    if (!sock) throw new Error('Socket not initialized');
    const jid = to.includes('@s.whatsapp.net') ? to : to + '@s.whatsapp.net';
    await sock.sendMessage(jid, { text });
    return { sent: true };
}

async function getChats(limit = 50) {
    if (!sock) throw new Error('Socket not initialized');
    const chats = await sock.fetchMessagesFromWA(limit);
    return chats || [];
}

module.exports = {
    startInstance,
    requestPairingCode,
    getConnectionStatus,
    sendMessage,
    getChats,
    onStateChange,
};
