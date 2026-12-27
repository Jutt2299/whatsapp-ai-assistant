const express = require('express');
const router = express.Router();
const aiConciergeService = require('../services/aiConciergeService');
const authWhitelistService = require('../services/authWhitelistService');
const { sendWhatsAppMessage } = require('../services/whatsappSenderService');

/**
 * Production Twilio WhatsApp Webhook
 * Twilio sends incoming WhatsApp messages here as POST with urlencoded form data
 */
router.post('/webhook', async (req, res) => {
  const fromNumber = req.body.From || req.body.from || 'whatsapp:+1000000000';
  const messageBody = req.body.Body || req.body.body || '';
  const profileName = req.body.ProfileName || 'Client';

  console.log(`[Twilio Webhook] Received from ${profileName} (${fromNumber}): "${messageBody}"`);

  // Respond immediately with 200 OK and empty TwiML so Twilio NEVER times out (15s limit)
  res.set('Content-Type', 'text/xml');
  res.status(200).send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');

  // Strict Backend Phone-Number Whitelist Enforcement
  const auth = authWhitelistService.authorizeUser(fromNumber);
  if (!auth.authorized) {
    console.warn(`[Security Audit] BLOCKED unauthorized WhatsApp number: ${auth.phone || fromNumber} (Profile: ${profileName})`);
    await sendWhatsAppMessage(
      fromNumber,
      `🔒 *Acceso Restringido / Access Denied*\n\nEste asistente ejecutivo es privado para usuarios autorizados de MWKS. Tu número (${auth.phone || 'no verificado'}) no está autorizado para acceder a información o ejecutar acciones.`
    );
    return;
  }

  console.log(`[Security Audit] Verified sender: ${auth.user.name} (${auth.phone}) | Role: ${auth.user.role}`);

  // Process through AI Concierge with authenticated user context & permissions
  try {
    const result = await aiConciergeService.processMessage({
      sessionId: auth.phone,
      message: messageBody,
      userContext: auth.user
    });

    if (result && result.reply) {
      await sendWhatsAppMessage(fromNumber, result.reply);
    }
  } catch (err) {
    console.error('[Twilio Webhook Async Error]:', err);
    await sendWhatsAppMessage(
      fromNumber,
      'I apologize, I encountered a temporary issue processing your request. Please try again in a moment.'
    );
  }
});

/**
 * Webhook status callback endpoint for Twilio delivery receipts
 */
router.post('/status', (req, res) => {
  const messageSid = req.body.MessageSid;
  const status = req.body.MessageStatus;
  console.log(`[Twilio Status] Message ${messageSid}: ${status}`);
  res.status(200).json({ received: true });
});

function escapeXml(unsafe) {
  if (!unsafe) return '';
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
    }
  });
}

module.exports = router;
