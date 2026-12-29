const { sendWhatsAppMessage } = require('./whatsappSenderService');
const clickupService = require('./clickupService');

const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'https://mwks-ai-assistant.onrender.com';
const OWNER_WHATSAPP = process.env.OWNER_WHATSAPP_NUMBER || '+5218181614165';

/**
 * Google Meet Participation & Note-Taking Service (Phase 10)
 * Powered by Recall.ai Meeting Bot API + OpenAI GPT-4o / TTS
 */
class MeetingBotService {
  constructor() {
    this.meetings = new Map();
    this.recentIds = [];
  }

  getApiKey() {
    return process.env.RECALL_API_KEY || '';
  }

  getBaseUrl() {
    const region = process.env.RECALL_REGION || 'us-west-2';
    return `https://${region}.recall.ai/api/v1`;
  }

  isConfigured() {
    return Boolean(this.getApiKey().trim() !== '');
  }

  saveMeeting(rec) {
    this.meetings.set(rec.botId, rec);
    if (!this.recentIds.includes(rec.botId)) {
      this.recentIds.unshift(rec.botId);
      if (this.recentIds.length > 25) {
        const old = this.recentIds.pop();
        this.meetings.delete(old);
      }
    }
  }

  /**
   * Dispatch Eva Ferrara bot into a live Google Meet (or Zoom/Teams) link
   */
  async joinGoogleMeet({ meetingUrl, botName = 'Eva Ferrara (MWKS Assistant)', introMessage = '', autoSummarizeToWhatsApp = OWNER_WHATSAPP }) {
    if (!meetingUrl || !/^https?:\/\/(meet\.google\.com|zoom\.us|teams\.microsoft\.com)/i.test(meetingUrl.trim())) {
      return {
        success: false,
        error: 'Please provide a valid Google Meet URL (e.g. https://meet.google.com/xxx-yyyy-zzz).'
      };
    }

    if (!this.isConfigured()) {
      return {
        success: false,
        needsConfiguration: true,
        missingEnvVar: 'RECALL_API_KEY',
        message: 'Google Meet Bot integration is built and ready, pending RECALL_API_KEY from Recall.ai (app.recall.ai) so Eva can physically enter live Google Meet rooms.'
      };
    }

    const payload = {
      meeting_url: meetingUrl.trim(),
      bot_name: botName,
      recording_config: {
        transcript: {
          provider: {
            meeting_captions: {}
          }
        },
        real_time_endpoints: [
          {
            type: 'webhook',
            config: {
              url: `${PUBLIC_BASE_URL}/api/meetings/webhook/`,
              events: ['transcript.data', 'participant_events.join', 'participant_events.leave']
            }
          }
        ]
      }
    };

    if (introMessage) {
      payload.automatic_audio_output = {
        in_call_recording: {
          data: {
            kind: 'mp3',
            b64_data: await this.synthesizeSpeechBase64(introMessage)
          }
        }
      };
    }

    try {
      const res = await fetch(`${this.getBaseUrl()}/bot/`, {
        method: 'POST',
        headers: {
          'Authorization': `Token ${this.getApiKey()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text();
        return { success: false, error: `Recall.ai API error (${res.status}): ${errText}` };
      }

      const bot = await res.json();
      const record = {
        botId: bot.id,
        meetingUrl: meetingUrl.trim(),
        botName,
        status: bot.status_changes?.[0]?.code || 'joining_call',
        notifyWhatsApp: autoSummarizeToWhatsApp,
        transcript: [],
        summary: null,
        joinedAt: new Date().toISOString()
      };
      this.saveMeeting(record);
      this.startCompletionMonitor(bot.id);

      return {
        success: true,
        botId: bot.id,
        botName,
        meetingUrl: record.meetingUrl,
        status: record.status,
        message: 'Eva Ferrara is joining the Google Meet call now. Live transcription is enabled and the summary + action items will be sent to WhatsApp when the meeting ends.'
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Make Eva speak inside an active Google Meet session using OpenAI TTS + Recall.ai Output Audio
   */
  async speakInMeeting({ botId, text }) {
    if (!this.isConfigured()) {
      return { success: false, needsConfiguration: true, error: 'RECALL_API_KEY is not configured.' };
    }
    if (!botId || !text) {
      return { success: false, error: 'botId and text are required.' };
    }

    const b64Mp3 = await this.synthesizeSpeechBase64(text);
    if (!b64Mp3) {
      return { success: false, error: 'Speech synthesis failed (check OPENAI_API_KEY credits).' };
    }

    try {
      const res = await fetch(`${this.getBaseUrl()}/bot/${botId}/output_audio/`, {
        method: 'POST',
        headers: {
          'Authorization': `Token ${this.getApiKey()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ kind: 'mp3', b64_data: b64Mp3 })
      });

      if (!res.ok) {
        const errText = await res.text();
        return { success: false, error: `Recall output_audio failed (${res.status}): ${errText}` };
      }
      return { success: true, botId, spokenText: text };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async synthesizeSpeechBase64(text) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey || !text) return null;
    try {
      const res = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'tts-1', input: text, voice: 'nova', response_format: 'mp3' })
      });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.toString('base64');
    } catch (_) {
      return null;
    }
  }

  /**
   * Fetch meeting transcript & generate notes/action items
   */
  async getMeetingSummary(botId = null) {
    if (!botId && this.recentIds.length > 0) {
      botId = this.recentIds[0];
    }
    if (!botId) {
      return { success: true, meetings: [], message: 'No meetings have been joined yet.' };
    }

    const localRec = this.meetings.get(botId);
    if (!this.isConfigured()) {
      return { success: false, needsConfiguration: true, error: 'RECALL_API_KEY not configured.' };
    }

    try {
      const res = await fetch(`${this.getBaseUrl()}/bot/${botId}/`, {
        headers: { 'Authorization': `Token ${this.getApiKey()}` }
      });
      if (!res.ok) {
        return { success: false, error: `Recall bot lookup failed (${res.status})` };
      }
      const botData = await res.json();
      let rawSegments = Array.isArray(botData.transcript) && botData.transcript.length > 0
        ? botData.transcript
        : (localRec?.transcript || []);

      // Fetch from Recall media_shortcuts.transcript.data.download_url (no Auth header on presigned S3 URL)
      const transcriptUrl = botData.recordings?.[0]?.media_shortcuts?.transcript?.data?.download_url;
      if (rawSegments.length === 0 && transcriptUrl) {
        try {
          const dlRes = await fetch(transcriptUrl);
          if (dlRes.ok) {
            const downloaded = await dlRes.json();
            if (Array.isArray(downloaded)) rawSegments = downloaded;
          }
        } catch (dlErr) {
          console.warn('[MeetingBot] Transcript download failed:', dlErr.message);
        }
      }

      const summary = localRec?.summary || await this.summarizeTranscriptText(rawSegments);
      if (localRec && rawSegments.length > 0) {
        localRec.summary = summary;
      }

      return {
        success: true,
        botId,
        meetingUrl: botData.meeting_url || localRec?.meetingUrl,
        status: botData.status_changes?.slice(-1)[0]?.code || localRec?.status || 'unknown',
        summary
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async summarizeTranscriptText(transcriptSegments) {
    if (!Array.isArray(transcriptSegments) || transcriptSegments.length === 0) {
      return 'No speech transcript segments captured yet.';
    }

    const formatted = transcriptSegments
      .map(seg => {
        const who = seg.participant?.name || seg.speaker || 'Participant';
        const line = (seg.words || []).map(w => w.text).join(' ') || seg.text || '';
        return line ? `${who}: ${line}` : '';
      })
      .filter(Boolean)
      .join('\n');

    if (!process.env.OPENAI_API_KEY || !formatted) {
      return formatted.slice(0, 1200) || 'Transcript empty.';
    }

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({
          model: 'gpt-4o',
          messages: [
            { role: 'system', content: 'Produce concise executive meeting notes in Spanish: 1) Key Points, 2) Decisions, 3) Action Items (with owners).' },
            { role: 'user', content: formatted.slice(0, 12000) }
          ],
          temperature: 0.3
        })
      });
      if (res.ok) {
        const data = await res.json();
        return data.choices?.[0]?.message?.content || formatted.slice(0, 1200);
      }
    } catch (_) {}
    return formatted.slice(0, 1200);
  }

  /**
   * Poll Recall bot status cleanly so post-meeting summary delivers even without global dashboard webhook
   */
  startCompletionMonitor(botId) {
    let attempts = 0;
    const maxAttempts = 240; // up to ~2 hours at 30s intervals
    const timer = setInterval(async () => {
      attempts += 1;
      const rec = this.meetings.get(botId);
      if (!rec || rec.summarySent || attempts > maxAttempts) {
        clearInterval(timer);
        return;
      }

      try {
        const res = await fetch(`${this.getBaseUrl()}/bot/${botId}/`, {
          headers: { 'Authorization': `Token ${this.getApiKey()}` }
        });
        if (!res.ok) return;
        const botData = await res.json();
        const latestStatus = botData.status_changes?.slice(-1)[0]?.code;
        if (latestStatus) rec.status = latestStatus;

        if (latestStatus === 'done' || latestStatus === 'fatal') {
          clearInterval(timer);
          await this.finalizeMeetingSummary(botId, latestStatus);
        }
      } catch (err) {
        console.warn(`[MeetingBot] Monitor check warning for ${botId}:`, err.message);
      }
    }, 30000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  async finalizeMeetingSummary(botId, finalStatus = 'done') {
    const rec = this.meetings.get(botId) || { botId, transcript: [], notifyWhatsApp: OWNER_WHATSAPP };
    if (rec.summarySent) return rec;
    rec.summarySent = true;
    this.saveMeeting(rec);

    const result = await this.getMeetingSummary(botId);
    const summaryText = finalStatus === 'fatal' && (!result.summary || result.summary.includes('No speech'))
      ? 'No se pudo completar la grabación de la reunión en Google Meet.'
      : (result.summary || 'Reunión finalizada.');

    rec.summary = summaryText;
    this.saveMeeting(rec);

    await sendWhatsAppMessage(
      rec.notifyWhatsApp || OWNER_WHATSAPP,
      `🎥 *Notas de Google Meet — Eva Ferrara*\n• *Enlace:* ${rec.meetingUrl || botId}\n\n${summaryText}`
    );

    if (process.env.CLICKUP_API_TOKEN && finalStatus === 'done') {
      await clickupService.createTask({
        name: `Seguimiento Google Meet (${new Date().toLocaleDateString()})`,
        description: summaryText
      });
    }
    return rec;
  }

  async handleWebhookEvent(payload) {
    const botId = payload?.data?.bot_id || payload?.bot_id;
    const eventType = payload?.event || '';
    if (!botId) return;

    const rec = this.meetings.get(botId) || { botId, transcript: [], notifyWhatsApp: OWNER_WHATSAPP };

    if (eventType.includes('transcript') && payload?.data?.transcript) {
      rec.transcript.push(payload.data.transcript);
      this.saveMeeting(rec);
    }

    if (eventType === 'bot.status_change' && payload?.data?.status?.code === 'done' && !rec.summarySent) {
      await this.finalizeMeetingSummary(botId, 'done');
    }
  }
}

module.exports = new MeetingBotService();
