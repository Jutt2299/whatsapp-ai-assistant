require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');
const path = require('path');
const WebSocket = require('ws');

const whatsappRoutes = require('./routes/whatsappRoutes');
const preferenceRoutes = require('./routes/preferenceRoutes');
const chatRoutes = require('./routes/chatRoutes');
const travelRoutes = require('./routes/travelRoutes');
const automationRoutes = require('./routes/automationRoutes');
const transactionRoutes = require('./routes/transactionRoutes');
const driveRoutes = require('./routes/driveRoutes');
const financeRoutes = require('./routes/financeRoutes');
const vendorRoutes = require('./routes/vendorRoutes');
const leadRoutes = require('./routes/leadRoutes');
const voiceRoutes = require('./routes/voiceRoutes');
const meetingRoutes = require('./routes/meetingRoutes');
const voiceCallService = require('./services/voiceCallService');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

// WebSocket server for Twilio Voice Media Streams <-> OpenAI Realtime API
const wss = new WebSocket.Server({ server, path: '/api/voice/media-stream' });
wss.on('connection', (ws) => {
  console.log('[Voice MediaStream] Twilio audio stream connected.');
  voiceCallService.handleMediaStreamConnection(ws);
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // Required for Twilio Webhooks

// Serve static frontend dashboard & simulator
app.use(express.static(path.join(__dirname, '../public')));

// API Routes
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/preferences', preferenceRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/travel', travelRoutes);
app.use('/api/automation', automationRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/drive', driveRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/vendors', vendorRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/voice', voiceRoutes);
app.use('/api/meetings', meetingRoutes);

// System Health Check
app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    phase: 'Phases 1–10 Active (WhatsApp + Duffel + ClickUp + Google Calendar/Gmail + AI Voice Calls + Google Meet Bot)',
    timestamp: new Date(),
    aiProvider: process.env.AI_PROVIDER || 'built-in'
  });
});

server.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 Eva Ferrara AI Executive Concierge is LIVE!`);
  console.log(`📍 Web Simulator & Dashboard: http://localhost:${PORT}`);
  console.log(`📱 Twilio WhatsApp Webhook:    http://localhost:${PORT}/api/whatsapp/webhook`);
  console.log(`📞 Twilio Voice Webhook:       http://localhost:${PORT}/api/voice/incoming`);
  console.log(`🎥 Google Meet Bot Webhook:    http://localhost:${PORT}/api/meetings/webhook`);
  console.log(`⚙️  Active AI Engine:          ${process.env.OPENAI_API_KEY ? 'OpenAI GPT-4o' : (process.env.GEMINI_API_KEY ? 'Google Gemini' : 'Built-in Concierge Engine')}`);
  console.log(`======================================================\n`);
});