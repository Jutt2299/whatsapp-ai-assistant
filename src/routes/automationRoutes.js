const express = require('express');
const router = express.Router();
const gmailService = require('../services/gmailService');
const calendarService = require('../services/calendarService');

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
router.get('/emails', async (req, res) => {
  try {
    const { accountId, query, category } = req.query;
    const emails = await gmailService.searchEmails({ accountId, query, category });
    res.json({ success: true, count: emails.length, emails });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Scan all 3 inboxes for travel bookings, PNRs, and e-tickets
router.post('/emails/scan', async (req, res) => {
  try {
    const scanReport = await gmailService.scanForTravelItineraries();
    res.json({ success: true, report: scanReport });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Draft an authorized email
router.post('/emails/draft', async (req, res) => {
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
    const calendars = calendarService.getCalendars();
    const events = await calendarService.getAllEvents();
    res.json({ success: true, calendars, events });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Check Travel Conflicts
router.post('/calendar/check-conflicts', async (req, res) => {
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
router.post('/calendar/schedule', async (req, res) => {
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
  res.json({
    success: true,
    phase: 'Phase 3 — Personal Automation (3 Gmail Accounts + Google Calendars)',
    gmailIntegration: {
      connectedAccountsCount: 3,
      authMethod: gmailService.isLiveOAuthConfigured() ? 'Live Google OAuth 2.0' : 'OAuth 2.0 Ready Sandbox',
      features: ['Confirmation Parsing', 'PNR & E-Ticket Extraction', 'Itinerary Change Detection', 'Authorized Email Drafting']
    },
    calendarIntegration: {
      activeCalendarsCount: 3,
      features: ['Automated Flight/Hotel Scheduling', 'Multi-Account Conflict Detection', 'Buffer Times & Reminders']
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
  const scope = encodeURIComponent('https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/userinfo.email');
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
    console.log('[Google OAuth] Successfully retrieved access token and refresh token!');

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
          .btn { display: inline-block; margin-top: 24px; padding: 12px 24px; background: #2563eb; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; }
        </style>
      </head>
      <body>
        <div class="card">
          <h2>✓ Google Workspace Connected!</h2>
          <p>Your Google Calendar and Gmail have been securely authorized for Maya Kohne (MWKS Executive Assistant).</p>
          <p>You can now schedule meetings and verify itineraries directly via WhatsApp.</p>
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
