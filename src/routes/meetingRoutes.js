const express = require('express');
const router = express.Router();
const meetingBotService = require('../services/meetingBotService');
const authWhitelistService = require('../services/authWhitelistService');

const requireOwner = authWhitelistService.requireOwnerApiMiddleware();

// 1. Dispatch Eva Ferrara bot to a Google Meet link (Owner protected)
router.post('/join', requireOwner, async (req, res) => {
  const { meetingUrl, botName, introMessage } = req.body;
  const result = await meetingBotService.joinGoogleMeet({ meetingUrl, botName, introMessage });
  res.status(result.success ? 200 : 400).json(result);
});

// 2. Make Eva speak in an active meeting (Owner protected)
router.post('/speak', requireOwner, async (req, res) => {
  const { botId, text } = req.body;
  const result = await meetingBotService.speakInMeeting({ botId, text });
  res.status(result.success ? 200 : 400).json(result);
});

// 3. Get meeting summary & notes (Owner protected)
router.get('/summary/:botId?', requireOwner, async (req, res) => {
  const result = await meetingBotService.getMeetingSummary(req.params.botId || null);
  res.status(result.success ? 200 : 400).json(result);
});

// 4. Meeting bot status
router.get('/status', (req, res) => {
  res.json({
    success: true,
    configured: meetingBotService.isConfigured(),
    provider: 'Recall.ai Google Meet / Zoom / Teams Bot',
    missingEnvVar: meetingBotService.isConfigured() ? null : 'RECALL_API_KEY'
  });
});

// 5. Recall.ai Webhook Receiver
router.post('/webhook', async (req, res) => {
  res.status(200).json({ received: true });
  try {
    await meetingBotService.handleWebhookEvent(req.body);
  } catch (err) {
    console.error('[MeetingBot Webhook Error]:', err.message);
  }
});

module.exports = router;
