const express = require('express');
const router = express.Router();
const gmailService = require('../services/gmailService');
const calendarService = require('../services/calendarService');
const googleAuthService = require('../services/googleAuthService');
const authWhitelistService = require('../services/authWhitelistService');
const requireOwner = authWhitelistService.requireOwnerApiMiddleware();

/**
 * Phase 3 Routes: Personal Automation (3 Gmail Accounts + Google Calendars)
 */

// 1. Get Connected Google Accounts
router.get('/accounts', (req, res) => {
  try {
    const accounts = gmailService.getConnectedAccounts();
    res.json({ success: true, count: accounts.length, accounts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Search / List emails across the 3 accounts
router.get('/emails', requireOwner, async (req, res) => {
  try {
    const { accountId, query, category } = req.query;
    const emails = await gmailService.searchEmails({ accountId, query, category });
    res.json({ success: true, count: emails.length, emails });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Scan all 3 inboxes for travel bookings, PNRs, and e-tickets
router.post('/emails/scan', requireOwner, async (req, res) => {
  try {
    const scanReport = await gmailService.scanForTravelItineraries();
    res.json({ success: true, report: scanReport });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Draft an authorized email
router.post('/emails/draft', requireOwner, async (req, res) => {
  try {
    const { to, subject, body, accountId } = req.body;
    const draft = await gmailService.draftTravelEmail({ to, subject, body, accountId });
    res.json({ success: true, draft });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Get Google Calendar Events
router.get('/calendar/events', async (req, res) => {
  try {
    if (!authWhitelistService.isAuthorizedAdminRequest(req)) {
      return res.json({ success: true, authorized: false, restricted: true, calendars: [], events: [] });
    }
    const calendars = calendarService.getCalendars();
    if (googleAuthService.isAuthorized()) {
      const live = await calendarService.getLiveEvents({ maxResults: 15 });
      if (live.success) {
        return res.json({ success: true, authorized: true, account: live.account, calendars, events: live.events });
      }
    }
    const events = await calendarService.getAllEvents();
    res.json({ success: true, authorized: googleAuthService.isAuthorized(), calendars, events });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Check Travel Conflicts
router.post('/calendar/check-conflicts', requireOwner, async (req, res) => {
  try {
    const { startDate, endDate } = req.body;
    const conflictResult = await calendarService.checkTravelConflicts({ 
      startDate: startDate || '2026-10-08', 
      endDate: endDate || '2026-10-13' 
    });
    res.json({ success: true, ...conflictResult });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Schedule Confirmed Travel Itinerary
router.post('/calendar/schedule', requireOwner, async (req, res) => {
  try {
    const { flightDetails, hotelDetails, calendarId } = req.body;
    const result = await calendarService.scheduleTravelItinerary({ flightDetails, hotelDetails, calendarId });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Phase 3 System Status
router.get('/status', (req, res) => {
  const isAuthed = googleAuthService.isAuthorized();
  res.json({
    success: true,
    phase: 'Phase 3 — Personal Automation (Gmail + Google Calendar)',
    googleAuthorized: isAuthed,
    authorizedAccount: googleAuthService.getAuthorizedEmail(),
    gmailIntegration: {
      connectedAccountsCount: isAuthed ? 1 : 0,
      authMethod: isAuthed ? 'Live Google OAuth 2.0 (Active Token)' : (gmailService.isLiveOAuthConfigured() ? 'OAuth Configured (Pending User Login)' : 'OAuth Not Configured'),
      features: ['Email Search', 'Itinerary Lookup', 'Gmail Draft Creation']
    },
    calendarIntegration: {
      activeCalendarsCount: isAuthed ? 1 : 0,
      features: ['Live Event Creation', 'Upcoming Schedule Check', 'Travel Conflict Detection']
    }
  });
});

// 9. Initiate Real Google OAuth Login
router.get('/google/login', (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://mwks-ai-assistant.onrender.com/api/automation/oauth2callback';
  if (!clientId) {
    return res.status(500).send('<h3>Google Client ID not configured in environment variables</h3>');
  }
  const scope = encodeURIComponent([
    'https://www.googleapis.com/auth/calendar',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/userinfo.email'
  ].join(' '));
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scope}&access_type=offline&prompt=consent`;
  res.redirect(authUrl);
});

// 10. Handle Google OAuth2 Callback
router.get('/oauth2callback', async (req, res) => {
  const { code, error } = req.query;
  if (error) {
    return res.status(400).send(`<h3>Google Authorization Failed</h3><p>${error}</p>`);
  }
  if (!code) {
    return res.status(400).send(`<h3>Missing authorization code</h3>`);
  }

  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://mwks-ai-assistant.onrender.com/api/automation/oauth2callback';

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
    });

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text();
      return res.status(tokenRes.status).send(`<h3>Token Exchange Failed</h3><pre>${errBody}</pre>`);
    }

    const tokenData = await tokenRes.json();

    // Fetch authenticated Google email address
    let userEmail = 'jorge@mwks.com.mx';
    try {
      const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
      });
      if (userRes.ok) {
        const userInfo = await userRes.json();
        if (userInfo.email) userEmail = userInfo.email;
      }
    } catch (e) {
      console.warn('[Google OAuth] Could not fetch userinfo:', e.message);
    }

    await googleAuthService.saveTokens(tokenData, userEmail);
    console.log(`[Google OAuth] Successfully retrieved and saved tokens for ${userEmail}`);

    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Google Authorization Successful</title>
        <style>
          body { font-family: sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
          .card { background: #1e293b; padding: 40px; border-radius: 16px; border: 1px solid #334155; text-align: center; max-width: 500px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
          h2 { color: #22c55e; margin-bottom: 12px; }
          p { color: #94a3b8; font-size: 15px; line-height: 1.5; }
          .email-pill { display: inline-block; background: #0f172a; border: 1px solid #334155; color: #38bdf8; padding: 6px 14px; border-radius: 20px; font-weight: 600; margin: 8px 0 16px; }
          .btn { display: inline-block; margin-top: 16px; padding: 12px 24px; background: #2563eb; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; }
        </style>
      </head>
      <body>
        <div class="card">
          <h2>✓ Google Workspace Connected!</h2>
          <div class="email-pill">${userEmail}</div>
          <p>Your Google Calendar and Gmail have been securely authorized for Eva Ferrara (MWKS Executive Assistant).</p>
          <p>You can now read/schedule meetings and create Gmail drafts directly via WhatsApp.</p>
          <a class="btn" href="/google-auth.html">Return to Dashboard</a>
        </div>
      </body>
      </html>
    `);
  } catch (err) {
    res.status(500).send(`<h3>Internal Error</h3><p>${err.message}</p>`);
  }
});

module.exports = router;
