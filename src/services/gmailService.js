const googleAuthService = require('./googleAuthService');

/**
 * Gmail Integration Service — Phase 3 Deliverable
 * Supports Live Google OAuth 2.0 Gmail API when authorized
 */

class GmailService {
  constructor() {
    this.clientId = process.env.GOOGLE_CLIENT_ID || '';
    this.clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
    this.redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://mwks-ai-assistant.onrender.com/api/automation/oauth2callback';

    // Connected Google Accounts configured for Jorge Gonzalez (MWKS / Personal)
    this.accounts = [
      {
        id: 'acc_01',
        email: 'jorge@mwks.com.mx',
        label: 'Business Gmail (MWKS Executive)',
        owner: 'Jorge Gonzalez',
        status: 'OAuth 2.0 Ready',
        color: '#2563EB',
        isDefault: true
      },
      {
        id: 'acc_02',
        email: 'jgonzalez8899@gmail.com',
        label: 'Personal Gmail & Travel Channel',
        owner: 'Jorge Gonzalez (Personal)',
        status: 'OAuth 2.0 Ready',
        color: '#10B981',
        isDefault: false
      }
    ];

    this.mockInbox = [];
  }

  /**
   * Search live Gmail messages using authorized OAuth token
   */
  async searchLiveEmails({ query = '', maxResults = 5 } = {}) {
    const accessToken = await googleAuthService.getAccessToken();
    if (!accessToken) {
      return {
        authorized: false,
        needsAuthorization: true,
        authUrl: 'https://mwks-ai-assistant.onrender.com/google-auth.html',
        message: 'Gmail is not authorized yet. Please complete the 1-click Google OAuth login.'
      };
    }

    try {
      const params = new URLSearchParams({ maxResults: String(maxResults) });
      if (query) params.set('q', query);

      const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`, {
        headers: { 'Authorization': `Bearer ${accessToken}` }
      });

      if (!listRes.ok) {
        const errText = await listRes.text();
        return { authorized: true, success: false, error: `Gmail API error ${listRes.status}: ${errText}` };
      }

      const listData = await listRes.json();
      const messageRefs = listData.messages || [];

      const messages = await Promise.all(
        messageRefs.slice(0, maxResults).map(async (ref) => {
          const msgRes = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${ref.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
            { headers: { 'Authorization': `Bearer ${accessToken}` } }
          );
          if (!msgRes.ok) return null;
          const msg = await msgRes.json();
          const headers = msg.payload?.headers || [];
          const getHeader = (name) => headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
          return {
            id: msg.id,
            from: getHeader('From'),
            subject: getHeader('Subject') || '(No Subject)',
            date: getHeader('Date'),
            snippet: msg.snippet || ''
          };
        })
      );

      return {
        authorized: true,
        success: true,
        account: googleAuthService.getAuthorizedEmail(),
        count: messages.filter(Boolean).length,
        messages: messages.filter(Boolean)
      };
    } catch (err) {
      return { authorized: true, success: false, error: err.message };
    }
  }

  buildRawMimeMessage({ to, subject, body, cc = '', bcc = '' }) {
    const encodedSubject = `=?UTF-8?B?${Buffer.from(String(subject || ''), 'utf8').toString('base64')}?=`;
    const headers = [`To: ${to}`];
    if (cc) headers.push(`Cc: ${cc}`);
    if (bcc) headers.push(`Bcc: ${bcc}`);
    headers.push(`Subject: ${encodedSubject}`);
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('');
    headers.push(body || '');
    return Buffer.from(headers.join('\r\n'), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  async postGmailMessage(endpointPath, payload) {
    const accessToken = await googleAuthService.getAccessToken();
    if (!accessToken) {
      return {
        authorized: false,
        needsAuthorization: true,
        authUrl: 'https://mwks-ai-assistant.onrender.com/google-auth.html',
        message: 'Gmail is not authorized yet. Please complete the 1-click Google OAuth login.'
      };
    }

    try {
      const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${endpointPath}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text();
        return { authorized: true, success: false, error: `Gmail API error ${res.status}: ${errText}` };
      }

      return { authorized: true, success: true, data: await res.json() };
    } catch (err) {
      return { authorized: true, success: false, error: err.message };
    }
  }

  /**
   * Create a real Gmail draft in the user's authorized Gmail account
   */
  async createLiveDraft({ to, subject, body, cc = '', bcc = '' }) {
    const raw = this.buildRawMimeMessage({ to, subject, body, cc, bcc });
    const res = await this.postGmailMessage('drafts', { message: { raw } });
    if (!res.success) return res;

    return {
      authorized: true,
      success: true,
      account: googleAuthService.getAuthorizedEmail(),
      draftId: res.data.id,
      to,
      subject,
      status: 'Saved in Gmail Drafts (Awaiting your confirmation to send)'
    };
  }

  /**
   * Send a real email directly from the user's authorized Gmail account
   */
  async sendLiveEmail({ to, subject, body, cc = '', bcc = '' }) {
    const raw = this.buildRawMimeMessage({ to, subject, body, cc, bcc });
    const res = await this.postGmailMessage('messages/send', { raw });
    if (!res.success) return res;

    return {
      authorized: true,
      success: true,
      account: googleAuthService.getAuthorizedEmail(),
      messageId: res.data.id,
      threadId: res.data.threadId || null,
      to,
      subject,
      status: 'Email sent successfully via Gmail'
    };
  }

  isLiveOAuthConfigured() {
    return Boolean(this.clientId && this.clientSecret);
  }

  getConnectedAccounts() {
    return this.accounts.map(acc => ({
      ...acc,
      isLiveOAuth: this.isLiveOAuthConfigured()
    }));
  }

  /**
   * Search emails across one or all 3 accounts
   */
  async searchEmails({ accountId, query = '', category = null }) {
    let results = [...this.mockInbox];

    if (accountId && accountId !== 'all') {
      results = results.filter(m => m.accountId === accountId);
    }

    if (category) {
      results = results.filter(m => m.category.toLowerCase().includes(category.toLowerCase()));
    }

    if (query) {
      const q = query.toLowerCase();
      results = results.filter(m =>
        m.subject.toLowerCase().includes(q) ||
        m.snippet.toLowerCase().includes(q) ||
        m.sender.toLowerCase().includes(q)
      );
    }

    return results;
  }

  /**
   * Scan all 3 inboxes for travel-specific booking details
   */
  async scanForTravelItineraries() {
    const travelEmails = this.mockInbox.filter(m => 
      ['Flight Confirmation', 'Hotel Confirmation', 'Itinerary Update'].includes(m.category)
    );

    return {
      scannedAccountsCount: this.accounts.length,
      accountsScanned: this.accounts.map(a => a.email),
      totalTravelItemsFound: travelEmails.length,
      items: travelEmails.map(t => ({
        account: t.accountEmail,
        type: t.category,
        title: t.subject,
        date: t.date,
        details: t.parsedData
      }))
    };
  }

  /**
   * Prepare an authorized email draft for the user
   */
  async draftTravelEmail({ to, subject, body, accountId = 'acc_01' }) {
    const sender = this.accounts.find(a => a.id === accountId) || this.accounts[0];
    return {
      draftId: `draft_${Date.now()}`,
      from: `${sender.owner} <${sender.email}>`,
      to,
      subject,
      body,
      status: 'Ready for Review (Requires Explicit Approval)',
      requiresApproval: true
    };
  }
}

module.exports = new GmailService();
