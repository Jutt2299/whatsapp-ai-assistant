const express = require('express');
const router = express.Router();
const voiceCallService = require('../services/voiceCallService');
const authWhitelistService = require('../services/authWhitelistService');

const requireOwner = authWhitelistService.requireOwnerApiMiddleware();

function escapeXml(str) {
  return String(str || '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

// 1. Trigger an outbound AI call via REST API (Owner protected)
router.post('/call', requireOwner, async (req, res) => {
  const { toNumber, contactName, purpose, language } = req.body;
  const result = await voiceCallService.initiateOutboundCall({ toNumber, contactName, purpose, language });
  res.status(result.success ? 200 : 400).json(result);
});

// 2. List recent AI calls (Owner protected)
router.get('/calls', requireOwner, (req, res) => {
  res.json({ success: true, calls: voiceCallService.getRecentCalls(15) });
});

// 3. Twilio TwiML for outbound call connection
router.post('/twiml', (req, res) => {
  const callRecordId = req.query.callRecordId || '';
  const record = voiceCallService.getRecord(callRecordId);
  const useRealtime = Boolean(process.env.OPENAI_API_KEY && (process.env.VOICE_MODE || 'realtime') === 'realtime');
  const host = req.get('host');

  res.set('Content-Type', 'text/xml');

  if (useRealtime && host) {
    const wsUrl = `wss://${host}/api/voice/media-stream`;
    return res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="${escapeXml(wsUrl)}">
      <Parameter name="callRecordId" value="${escapeXml(callRecordId)}" />
    </Stream>
  </Connect>
</Response>`);
  }

  // Fallback <Gather> speech loop
  const isEs = !record || record.language === 'es';
  const greeting = isEs
    ? `Hola, habla Eva Ferrara, asistente ejecutiva de Jorge Gonzalez de MWKS. ${record?.purpose || 'Le llamo para darle seguimiento a un asunto.'} ¿Me escucha bien?`
    : `Hello, this is Eva Ferrara, executive assistant to Jorge Gonzalez at MWKS. ${record?.purpose || 'I am calling regarding a quick follow up.'} How can I help?`;

  const actionUrl = `/api/voice/gather?callRecordId=${encodeURIComponent(callRecordId)}`;
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" language="${isEs ? 'es-MX' : 'en-US'}" speechTimeout="auto" action="${escapeXml(actionUrl)}" method="POST">
    <Say voice="${isEs ? 'Polly.Mia-Neural' : 'Polly.Joanna-Neural'}">${escapeXml(greeting)}</Say>
  </Gather>
</Response>`);
});

// 4. Twilio <Gather> multi-turn speech handler fallback
router.post('/gather', async (req, res) => {
  const callRecordId = req.query.callRecordId || '';
  const speech = req.body.SpeechResult || '';
  const record = voiceCallService.getRecord(callRecordId);

  res.set('Content-Type', 'text/xml');
  if (!record || !speech) {
    return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>Muchas gracias. Hasta luego.</Say><Hangup/></Response>`);
  }

  const turn = await voiceCallService.generateVoiceTurnReply(record, speech);
  const isEs = record.language === 'es';
  const voice = isEs ? 'Polly.Mia-Neural' : 'Polly.Joanna-Neural';

  if (turn.shouldHangup) {
    return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="${voice}">${escapeXml(turn.text)}</Say><Hangup/></Response>`);
  }

  const actionUrl = `/api/voice/gather?callRecordId=${encodeURIComponent(callRecordId)}`;
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" language="${isEs ? 'es-MX' : 'en-US'}" speechTimeout="auto" action="${escapeXml(actionUrl)}" method="POST">
    <Say voice="${voice}">${escapeXml(turn.text)}</Say>
  </Gather>
</Response>`);
});

// 5. Inbound voice webhook for +1 (479) 503-5523
router.post('/incoming', (req, res) => {
  const fromCaller = req.body.From || 'Unknown Caller';
  const callSid = req.body.CallSid || `in_${Date.now()}`;
  const host = req.get('host');

  const rec = {
    id: `call_in_${Date.now()}`,
    callSid,
    direction: 'inbound',
    from: fromCaller,
    to: voiceCallService.getVoiceFromNumber(),
    contactName: fromCaller,
    purpose: 'Incoming call answered by Eva Ferrara',
    language: 'es',
    status: 'in-progress',
    transcript: [],
    startedAt: new Date().toISOString()
  };
  voiceCallService.saveRecord(rec);

  res.set('Content-Type', 'text/xml');
  if (process.env.OPENAI_API_KEY && host) {
    return res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <Stream url="${escapeXml(`wss://${host}/api/voice/media-stream`)}">
      <Parameter name="callRecordId" value="${escapeXml(rec.id)}" />
    </Stream>
  </Connect>
</Response>`);
  }

  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" language="es-MX" speechTimeout="auto" action="${escapeXml(`/api/voice/gather?callRecordId=${encodeURIComponent(rec.id)}`)}" method="POST">
    <Say voice="Polly.Mia-Neural">Hola, ha llamado a la oficina de Jorge Gonzalez en MWKS. Soy Eva Ferrara, su asistente ejecutiva. ¿En qué le puedo ayudar?</Say>
  </Gather>
</Response>`);
});

// 6. Twilio Call Status Callback (sends WhatsApp summary when completed)
router.post('/status', async (req, res) => {
  const callRecordId = req.query.callRecordId || '';
  const { CallSid, CallStatus, CallDuration, RecordingUrl } = req.body;
  res.status(200).json({ received: true });

  if (['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(CallStatus)) {
    await voiceCallService.finalizeCallAndNotify({
      callRecordId,
      callSid: CallSid,
      callStatus: CallStatus,
      durationSeconds: CallDuration,
      recordingUrl: RecordingUrl
    });
  }
});

module.exports = router;
