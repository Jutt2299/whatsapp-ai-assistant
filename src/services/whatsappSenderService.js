const https = require('https');
const querystring = require('querystring');

/**
 * Shared WhatsApp Outbound Delivery Helper
 * Used by webhook replies, post-call summaries, and post-meeting reports.
 */
function sendSingleWhatsAppMessage(to, bodyChunk) {
  return new Promise((resolve) => {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const fromNumber = process.env.TWILIO_WHATSAPP_NUMBER || 'whatsapp:+14795035523';

    if (!accountSid || !authToken) {
      console.error('[Twilio Outbound Error] Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN');
      return resolve(null);
    }

    const formattedTo = to.startsWith('whatsapp:') ? to : `whatsapp:${to}`;
    const postData = querystring.stringify({
      From: fromNumber,
      To: formattedTo,
      Body: bodyChunk
    });

    const req = https.request({
      hostname: 'api.twilio.com',
      port: 443,
      path: `/2010-04-01/Accounts/${accountSid}/Messages.json`,
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(postData)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            console.log(`[Twilio Outbound Success] Delivered to ${formattedTo}: SID ${parsed.sid}`);
          } else {
            console.error(`[Twilio Outbound Error ${parsed.code}] ${parsed.message}`);
          }
          resolve(parsed);
        } catch (e) {
          resolve(data);
        }
      });
    });

    req.on('error', (err) => {
      console.error('[Twilio Outbound Network Error]', err);
      resolve(null);
    });

    req.write(postData);
    req.end();
  });
}

async function sendWhatsAppMessage(to, body) {
  if (!body || !to) return;

  const MAX_CHUNK_SIZE = 1500;
  if (body.length <= MAX_CHUNK_SIZE) {
    return await sendSingleWhatsAppMessage(to, body);
  }

  const chunks = [];
  let remaining = body;
  while (remaining.length > 0) {
    if (remaining.length <= MAX_CHUNK_SIZE) {
      chunks.push(remaining);
      break;
    }
    let splitIdx = remaining.lastIndexOf('\n', MAX_CHUNK_SIZE);
    if (splitIdx === -1 || splitIdx < 800) {
      splitIdx = remaining.lastIndexOf('. ', MAX_CHUNK_SIZE);
      if (splitIdx !== -1) splitIdx += 1;
    }
    if (splitIdx === -1 || splitIdx < 500) {
      splitIdx = MAX_CHUNK_SIZE;
    }
    chunks.push(remaining.substring(0, splitIdx).trim());
    remaining = remaining.substring(splitIdx).trim();
  }

  for (let i = 0; i < chunks.length; i++) {
    await sendSingleWhatsAppMessage(to, chunks[i]);
    if (i < chunks.length - 1) {
      await new Promise(r => setTimeout(r, 600));
    }
  }
}

module.exports = {
  sendWhatsAppMessage
};
