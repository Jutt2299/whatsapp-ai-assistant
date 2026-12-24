const fs = require('fs');
const path = require('path');

const TOKEN_FILE_PATH = path.join(__dirname, '../data/google_tokens.json');

class GoogleAuthService {
  constructor() {
    this.tokens = this.loadTokensFromDisk();
  }

  loadTokensFromDisk() {
    try {
      if (fs.existsSync(TOKEN_FILE_PATH)) {
        const raw = fs.readFileSync(TOKEN_FILE_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.refresh_token || parsed.access_token)) {
          return parsed;
        }
      }
    } catch (err) {
      console.warn('[GoogleAuth] Failed to read token file:', err.message);
    }

    if (process.env.GOOGLE_REFRESH_TOKEN) {
      return {
        refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
        email: process.env.GOOGLE_AUTHORIZED_EMAIL || 'jorge@mwks.com.mx',
        expiry_date: 0
      };
    }

    return null;
  }

  async persistRenderEnvVar(key, value) {
    const apiKey = process.env.RENDER_API_KEY;
    const serviceId = process.env.RENDER_SERVICE_ID;
    if (!apiKey || !serviceId || !value) return false;

    try {
      const res = await fetch(`https://api.render.com/v1/services/${serviceId}/env-vars/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({ value: String(value) })
      });
      if (!res.ok) {
        const errText = await res.text();
        console.warn(`[GoogleAuth] Render env sync failed for ${key}: ${res.status} ${errText}`);
        return false;
      }
      console.log(`[GoogleAuth] Persisted ${key} to Render environment variables.`);
      return true;
    } catch (err) {
      console.warn(`[GoogleAuth] Render env sync error for ${key}:`, err.message);
      return false;
    }
  }

  async saveTokens(tokenData, userEmail = null) {
    const existingRefresh = this.tokens?.refresh_token;
    const nextRefreshToken = tokenData.refresh_token || existingRefresh || process.env.GOOGLE_REFRESH_TOKEN || null;
    const resolvedEmail = userEmail || this.tokens?.email || process.env.GOOGLE_AUTHORIZED_EMAIL || 'jorge@mwks.com.mx';
    const expiryDate = tokenData.expires_in
      ? Date.now() + (tokenData.expires_in - 60) * 1000
      : Date.now() + 3000 * 1000;

    this.tokens = {
      access_token: tokenData.access_token,
      refresh_token: nextRefreshToken,
      expiry_date: expiryDate,
      scope: tokenData.scope || '',
      email: resolvedEmail,
      updated_at: new Date().toISOString()
    };

    try {
      const dir = path.dirname(TOKEN_FILE_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(TOKEN_FILE_PATH, JSON.stringify(this.tokens, null, 2), 'utf8');
      console.log('[GoogleAuth] Tokens saved for:', this.tokens.email);
    } catch (err) {
      console.warn('[GoogleAuth] Could not write token file:', err.message);
    }

    // Persist refresh token across Render sleep/restarts when newly granted
    if (tokenData.refresh_token) {
      await Promise.all([
        this.persistRenderEnvVar('GOOGLE_REFRESH_TOKEN', tokenData.refresh_token),
        this.persistRenderEnvVar('GOOGLE_AUTHORIZED_EMAIL', resolvedEmail)
      ]);
    }

    return this.tokens;
  }

  isAuthorized() {
    if (!this.tokens) {
      this.tokens = this.loadTokensFromDisk();
    }
    return Boolean(this.tokens && (this.tokens.refresh_token || (this.tokens.access_token && Date.now() < (this.tokens.expiry_date || 0))));
  }

  getAuthorizedEmail() {
    return this.tokens?.email || null;
  }

  getRefreshToken() {
    return this.tokens?.refresh_token || process.env.GOOGLE_REFRESH_TOKEN || null;
  }

  async getAccessToken() {
    if (!this.tokens) {
      this.tokens = this.loadTokensFromDisk();
    }
    if (!this.tokens) {
      return null;
    }

    if (this.tokens.access_token && this.tokens.expiry_date && Date.now() < this.tokens.expiry_date) {
      return this.tokens.access_token;
    }

    const refreshToken = this.getRefreshToken();
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

    if (!refreshToken || !clientId || !clientSecret) {
      return null;
    }

    try {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token'
        })
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error('[GoogleAuth] Token refresh failed:', res.status, errText);
        return null;
      }

      const refreshed = await res.json();
      await this.saveTokens(refreshed, this.tokens.email);
      return this.tokens.access_token;
    } catch (err) {
      console.error('[GoogleAuth] Token refresh error:', err.message);
      return null;
    }
  }
}

module.exports = new GoogleAuthService();
