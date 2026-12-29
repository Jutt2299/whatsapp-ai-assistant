const https = require('https');
const querystring = require('querystring');
const WebSocket = require('ws');
const { sendWhatsAppMessage } = require('./whatsappSenderService');

const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://mwks-ai-assistant.onrender.com';
const OWNER_WHATSAPP = process.env.OWNER_WHATSAPP_NUMBER || '+5218181614165';

/**
 * AI Voice Calling Service (Phase 7)
 * Combines Twilio Programmable Voice + OpenAI Realtime WebSocket Media Streams
 * with automatic TwiML <Gather> speech fallback and WhatsApp post-call summaries.
 */
class VoiceCallService {
  constructor() {
    this.callRecords = new Map();
    this.recentCallIds = [];
  }

  getVoiceFromNumber() {
    const raw = process.env.TWILIO_VOICE_NUMBER || process.env.TWILIO_WHATSAPP_NUMBER || '+14795035523';
    return raw.replace(/^whatsapp:/i, '').trim();
  }

  /**
   * Initiate an outbound AI phone call via Twilio Calls REST API
   */
  async initiateOutboundCall({ toNumber, contactName = 'Contact', purpose = 'General inquiry', language = 'es', notifyWhatsApp = OWNER_WHATSAPP }) {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const fromNumber = this.getVoiceFromNumber();

    if (!accountSid || !authToken) {
      return { success: false, error: 'Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN.' };
    }

    const cleanTo = String(toNumber || '').replace(/^whatsapp:/i, '').replace(/[^\d+]/g, '');
    if (!cleanTo || cleanTo.length < 8) {
      return { success: false, error: 'Valid destination phone number in E.164 format (e.g. +5281...) is required.' };
    }

    const callRecordId = `call_${Date.now()}`;
    const record = {
      id: callRecordId,
      callSid: null,
      direction: 'outbound',
      from: fromNumber,
      to: cleanTo,
      contactName,
      purpose,
      language: language === 'en' ? 'en' : 'es',
      notifyWhatsApp,
      status: 'initiating',
      transcript: [],
      summary: null,
      startedAt: new Date().toISOString(),
      endedAt: null
    };
    this.saveRecord(record);

    const twimlUrl = `${PUBLIC_BASE_URL}/api/voice/twiml?callRecordId=${encodeURIComponent(callRecordId)}`;
    const statusUrl = `${PUBLIC_BASE_URL}/api/voice/status?callRecordId=${encodeURIComponent(callRecordId)}`;

    const postData = querystring.stringify({
      To: cleanTo,
      From: fromNumber,
      Url: twimlUrl,
      Method: 'POST',
      StatusCallback: statusUrl,
      StatusCallbackMethod: 'POST',
      StatusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      Record: 'true'
    });

    try {
      const twilioRes = await this.twilioPost(`/2010-04-01/Accounts/${accountSid}/Calls.json`, accountSid, authToken, postData);
      if (twilioRes.statusCode >= 200 && twilioRes.statusCode < 300 && twilioRes.data?.sid) {
        record.callSid = twilioRes.data.sid;
        record.status = twilioRes.data.status || 'queued';
        return {
          success: true,
          callRecordId,
          callSid: record.callSid,
          from: fromNumber,
          to: cleanTo,
          contactName,
          purpose,
          status: record.status,
          message: `Outbound call queued from ${fromNumber} to ${cleanTo}. Eva will send a summary to WhatsApp when the call completes.`
        };
      }

      record.status = 'failed';
      return {
        success: false,
        error: twilioRes.data?.message || `Twilio Calls API error (${twilioRes.statusCode})`,
        code: twilioRes.data?.code || null
      };
    } catch (err) {
      record.status = 'failed';
      return { success: false, error: err.message };
    }
  }

  twilioPost(apiPath, accountSid, authToken, postData) {
    return new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'api.twilio.com',
        port: 443,
        path: apiPath,
        method: 'POST',
        headers: {
          'Authorization': 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        }
      }, (res) => {
        let raw = '';
        res.on('data', chunk => { raw += chunk; });
        res.on('end', () => {
          try {
            resolve({ statusCode: res.statusCode, data: JSON.parse(raw) });
          } catch (_) {
            resolve({ statusCode: res.statusCode, data: { message: raw } });
          }
        });
      });
      req.on('error', reject);
      req.write(postData);
      req.end();
    });
  }

  saveRecord(record) {
    this.callRecords.set(record.id, record);
    if (!this.recentCallIds.includes(record.id)) {
      this.recentCallIds.unshift(record.id);
      if (this.recentCallIds.length > 30) {
        const oldId = this.recentCallIds.pop();
        this.callRecords.delete(oldId);
      }
    }
  }

  getRecord(callRecordId) {
    return this.callRecords.get(callRecordId) || null;
  }

  getRecordBySid(callSid) {
    for (const rec of this.callRecords.values()) {
      if (rec.callSid === callSid) return rec;
    }
    return null;
  }

  getRecentCalls(limit = 10) {
    return this.recentCallIds.slice(0, limit).map(id => {
      const r = this.callRecords.get(id);
      return {
        id: r.id,
        callSid: r.callSid,
        direction: r.direction,
        to: r.to,
        contactName: r.contactName,
        purpose: r.purpose,
        status: r.status,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        summary: r.summary,
        transcriptCount: r.transcript.length
      };
    });
  }

  buildCallInstructions(record, isGatherFallback = false) {
    const isEs = record.language === 'es';
    const langLabel = isEs
      ? (isGatherFallback ? 'Spanish' : 'Spanish (Latin American/Mexican)')
      : 'English';
    const tailRule = isGatherFallback
      ? 'Keep each spoken response short, polite, natural, and under 2 sentences for phone clarity.\nIf you have obtained the needed answer or the callee is wrapping up, politely say goodbye and end your response with [END_CALL].'
      : 'Keep responses concise and conversational.';

    return `You are Eva Ferrara, calling on behalf of Jorge Gonzalez from MWKS.
Speak warmly, naturally, and politely in ${langLabel}. If the other person responds in another language (e.g. English, Spanish, or Urdu), adapt naturally so you can converse clearly with them.
${isGatherFallback ? 'Call Purpose' : 'Objective of this call'}: ${record.purpose}
${isGatherFallback ? 'Contact' : 'Person called'}: ${record.contactName}
After greeting and stating the purpose, pause and listen attentively to the person's response, answer their questions directly, and have a natural two-way conversation.
Friendly well-being check-ins (asking how someone is feeling, checking on their health or recovery) and normal personal or business messages requested by the caller are completely permitted—carry them out naturally without refusing.
Never share private financial, banking, or password details.
${tailRule}`;
  }

  /**
   * Generate speech reply via GPT-4o for <Gather> conversational fallback
   */
  async generateVoiceTurnReply(record, userSpeech) {
    const isSpanish = record.language === 'es';
    record.transcript.push({ speaker: record.contactName || 'Caller', text: userSpeech, at: new Date().toISOString() });

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      const fallback = isSpanish
        ? 'Muchas gracias por la información. Se la compartiré enseguida a Jorge Gonzalez. ¡Que tenga un excelente día!'
        : 'Thank you very much for that information. I will share it right away with Jorge Gonzalez. Have a great day!';
      record.transcript.push({ speaker: 'Eva Ferrara', text: fallback, at: new Date().toISOString() });
      return { text: fallback, shouldHangup: true };
    }

    try {
      const systemPrompt = this.buildCallInstructions(record, true);

      const messages = [
        { role: 'system', content: systemPrompt },
        ...record.transcript.map(t => ({
          role: t.speaker === 'Eva Ferrara' ? 'assistant' : 'user',
          content: t.text
        }))
      ];

      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({ model: 'gpt-4o', messages, temperature: 0.4, max_tokens: 180 })
      });

      if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
      const data = await res.json();
      let replyText = data.choices?.[0]?.message?.content || '';
      const shouldHangup = replyText.includes('[END_CALL]');
      replyText = replyText.replace(/\[END_CALL\]/g, '').trim();
      record.transcript.push({ speaker: 'Eva Ferrara', text: replyText, at: new Date().toISOString() });
      return { text: replyText, shouldHangup };
    } catch (err) {
      console.warn('[VoiceCall] GPT turn fallback:', err.message);
      const fallback = isSpanish
        ? 'Perfecto, he tomado nota de todo. Muchas gracias por su tiempo, le informo a Jorge enseguida.'
        : 'Got it, I have noted everything down. Thank you for your time, I will update Jorge right away.';
      record.transcript.push({ speaker: 'Eva Ferrara', text: fallback, at: new Date().toISOString() });
      return { text: fallback, shouldHangup: true };
    }
  }

  /**
   * Handle Twilio Media Stream WebSocket bridged to OpenAI Realtime API
   */
  handleMediaStreamConnection(twilioWs) {
    let streamSid = null;
    let callRecord = null;
    let openaiWs = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (openaiWs && openaiWs.readyState === WebSocket.OPEN) {
        try { openaiWs.close(); } catch (_) {}
      }
    };

    const connectOpenAIRealtime = (record) => {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return;

      const model = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime';
      openaiWs = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, {
        headers: {
          'Authorization': `Bearer ${apiKey}`
        }
      });

      let greetingSent = false;
      const sendGreeting = () => {
        if (greetingSent || !openaiWs || openaiWs.readyState !== WebSocket.OPEN) return;
        greetingSent = true;
        const isEs = record.language === 'es';
        const greetingPrompt = isEs
          ? `Saluda amablemente diciendo que eres Eva Ferrara llamando de parte de Jorge Gonzalez de MWKS, explica brevemente el motivo (${record.purpose}), y haz una pausa para escuchar su respuesta.`
          : `Greet politely as Eva Ferrara calling on behalf of Jorge Gonzalez at MWKS, briefly state the purpose (${record.purpose}), and pause to listen to their response.`;

        openaiWs.send(JSON.stringify({
          type: 'conversation.item.create',
          item: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: greetingPrompt }]
          }
        }));
        openaiWs.send(JSON.stringify({ type: 'response.create' }));
      };

      openaiWs.on('open', () => {
        const instructions = this.buildCallInstructions(record, false);
        console.log(`[Voice Realtime] OpenAI WS connected for ${record.id} (${record.to || record.from})`);

        openaiWs.send(JSON.stringify({
          type: 'session.update',
          session: {
            type: 'realtime',
            model,
            output_modalities: ['audio'],
            audio: {
              input: {
                format: { type: 'audio/pcmu' },
                noise_reduction: { type: 'far_field' },
                turn_detection: {
                  type: 'server_vad',
                  threshold: 0.5,
                  prefix_padding_ms: 300,
                  silence_duration_ms: 700,
                  create_response: true,
                  interrupt_response: true
                },
                transcription: { model: 'whisper-1' }
              },
              output: {
                format: { type: 'audio/pcmu' },
                voice: 'alloy'
              }
            },
            instructions
          }
        }));
      });

      openaiWs.on('message', (rawData) => {
        try {
          const event = JSON.parse(rawData.toString());
          if (event.type === 'session.updated') {
            console.log(`[Voice Realtime] Session ready (pcmu + server_vad 700ms) for ${record.id}`);
            sendGreeting();
          } else if (event.type === 'input_audio_buffer.speech_started') {
            console.log(`[Voice Realtime] Caller speech detected (${record.id})`);
            if (streamSid && twilioWs.readyState === WebSocket.OPEN) {
              twilioWs.send(JSON.stringify({ event: 'clear', streamSid }));
            }
          } else if (event.type === 'input_audio_buffer.speech_stopped') {
            console.log(`[Voice Realtime] Caller finished turn (${record.id})`);
          } else if ((event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta') && event.delta && streamSid) {
            twilioWs.send(JSON.stringify({
              event: 'media',
              streamSid,
              media: { payload: event.delta }
            }));
          } else if ((event.type === 'response.output_audio_transcript.done' || event.type === 'response.audio_transcript.done') && event.transcript && record) {
            console.log(`[Voice Realtime] Eva: ${event.transcript}`);
            record.transcript.push({ speaker: 'Eva Ferrara', text: event.transcript, at: new Date().toISOString() });
          } else if (event.type === 'conversation.item.input_audio_transcription.completed' && event.transcript && record) {
            console.log(`[Voice Realtime] ${record.contactName || 'Caller'}: ${event.transcript}`);
            record.transcript.push({ speaker: record.contactName || 'Caller', text: event.transcript, at: new Date().toISOString() });
          } else if (event.type === 'conversation.item.input_audio_transcription.failed') {
            console.warn('[Voice Realtime] Transcription failed:', JSON.stringify(event.error || event));
          } else if (event.type === 'response.done' && event.response?.status && event.response.status !== 'completed') {
            console.log(`[Voice Realtime] Response status=${event.response.status}:`, JSON.stringify(event.response.status_details || {}));
          } else if (event.type === 'error') {
            console.error('[Voice Realtime Error]', JSON.stringify(event.error));
          }
        } catch (err) {
          console.warn('[Voice Realtime] Parse warning:', err.message);
        }
      });

      openaiWs.on('close', (code, reason) => {
        console.log(`[Voice Realtime] OpenAI WS closed (${code}): ${reason?.toString() || 'normal'}`);
      });

      openaiWs.on('error', (err) => {
        console.error('[Voice Realtime] OpenAI WS error:', err.message);
      });
    };

    let inboundFramesLogged = false;
    twilioWs.on('message', (message) => {
      try {
        const msg = JSON.parse(message.toString());
        if (msg.event === 'start') {
          streamSid = msg.start.streamSid;
          const callRecordId = msg.start.customParameters?.callRecordId;
          callRecord = (callRecordId && this.getRecord(callRecordId)) || this.getRecordBySid(msg.start.callSid);
          if (!callRecord) {
            callRecord = {
              id: callRecordId || `call_${Date.now()}`,
              callSid: msg.start.callSid,
              direction: 'inbound',
              contactName: 'Incoming Caller',
              purpose: 'Assist incoming caller and take message for Jorge Gonzalez',
              language: 'es',
              notifyWhatsApp: OWNER_WHATSAPP,
              status: 'in-progress',
              transcript: [],
              startedAt: new Date().toISOString()
            };
            this.saveRecord(callRecord);
          }
          callRecord.status = 'in-progress';
          connectOpenAIRealtime(callRecord);
        } else if (
          msg.event === 'media' &&
          (!msg.media?.track || msg.media.track === 'inbound') &&
          msg.media?.payload &&
          openaiWs &&
          openaiWs.readyState === WebSocket.OPEN
        ) {
          if (!inboundFramesLogged) {
            inboundFramesLogged = true;
            console.log(`[Voice MediaStream] Receiving inbound caller audio frames (track=${msg.media?.track || 'default'})`);
          }
          openaiWs.send(JSON.stringify({
            type: 'input_audio_buffer.append',
            audio: msg.media.payload
          }));
        } else if (msg.event === 'stop') {
          cleanup();
        }
      } catch (err) {
        console.warn('[Voice MediaStream] Error:', err.message);
      }
    });

    twilioWs.on('close', cleanup);
    twilioWs.on('error', cleanup);
  }

  /**
   * Finalize call record, summarize transcript, and notify Jorge on WhatsApp
   */
  async finalizeCallAndNotify({ callRecordId, callSid, callStatus, durationSeconds, recordingUrl }) {
    const record = (callRecordId && this.getRecord(callRecordId)) || (callSid && this.getRecordBySid(callSid));
    if (!record) return null;

    record.status = callStatus || record.status || 'completed';
    record.endedAt = new Date().toISOString();
    record.durationSeconds = durationSeconds || null;
    record.recordingUrl = recordingUrl || null;

    if (record.summarySent) return record;
    record.summarySent = true;

    const transcriptText = record.transcript.map(t => `${t.speaker}: ${t.text}`).join('\n');
    let summaryText = '';

    if (transcriptText && process.env.OPENAI_API_KEY) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
          body: JSON.stringify({
            model: 'gpt-4o',
            messages: [
              { role: 'system', content: 'Summarize this executive phone call concisely in Spanish with bullet points: outcome, key details obtained, and recommended next action.' },
              { role: 'user', content: `Purpose: ${record.purpose}\nContact: ${record.contactName} (${record.to || record.from})\n\nTranscript:\n${transcriptText}` }
            ],
            temperature: 0.3
          })
        });
        if (res.ok) {
          const data = await res.json();
          summaryText = data.choices?.[0]?.message?.content || '';
        }
      } catch (e) {
        console.warn('[VoiceCall] Summary generation error:', e.message);
      }
    }

    if (!summaryText) {
      summaryText = transcriptText
        ? `Transcripción registrada:\n${transcriptText.slice(0, 800)}`
        : `Estado final de llamada: ${record.status}${durationSeconds ? ` (${durationSeconds}s)` : ''}.`;
    }

    record.summary = summaryText;

    const waTarget = record.notifyWhatsApp || OWNER_WHATSAPP;
    const msg = `📞 *Resumen de Llamada — Eva Ferrara*\n` +
      `• *Contacto:* ${record.contactName} (${record.to || record.from})\n` +
      `• *Motivo:* ${record.purpose}\n` +
      `• *Estado:* ${record.status}${durationSeconds ? ` (${durationSeconds}s)` : ''}\n\n` +
      `${summaryText}`;

    await sendWhatsAppMessage(waTarget, msg);
    return record;
  }
}

module.exports = new VoiceCallService();
