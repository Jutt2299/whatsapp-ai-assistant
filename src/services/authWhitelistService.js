/**
 * WhatsApp Phone-Number Whitelist & Role-Based Authorization Service
 * Ensures only verified numbers can interact with Eva Ferrara and enforces
 * backend-level permission boundaries before accessing private data or tools.
 */

const DEFAULT_AUTHORIZED_USERS = [
  {
    phone: '+5218181614165',
    name: 'Jorge Gonzalez',
    role: 'owner',
    label: 'Owner — Full Executive Access',
    permissions: ['all']
  },
  {
    phone: '+5493541756548',
    name: 'Joaquín',
    role: 'technical_tester',
    label: "Jorge's Personal Assistant — Limited Technical Testing Role",
    permissions: ['chat', 'duffel_search', 'leads', 'web_search']
  }
];

class AuthWhitelistService {
  normalizePhone(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const cleaned = raw.replace(/^whatsapp:/i, '').replace(/[^\d+]/g, '');
    if (!cleaned) return '';
    return cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  }

  /**
   * Build comparable variants for a phone number (handles Mexico +521 vs +52 format)
   */
  getComparableVariants(normalizedPhone) {
    const variants = new Set([normalizedPhone]);
    if (/^\+521\d{10}$/.test(normalizedPhone)) {
      variants.add('+52' + normalizedPhone.slice(4));
    } else if (/^\+52\d{10}$/.test(normalizedPhone)) {
      variants.add('+521' + normalizedPhone.slice(3));
    }
    return variants;
  }

  phonesMatch(phoneA, phoneB) {
    const normA = this.normalizePhone(phoneA);
    const normB = this.normalizePhone(phoneB);
    if (!normA || !normB) return false;
    const variantsA = this.getComparableVariants(normA);
    const variantsB = this.getComparableVariants(normB);
    for (const v of variantsA) {
      if (variantsB.has(v)) return true;
    }
    return false;
  }

  getWhitelist() {
    const envJson = process.env.AUTHORIZED_USERS_JSON;
    if (envJson && envJson.trim() !== '') {
      try {
        const parsed = JSON.parse(envJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      } catch (err) {
        console.warn('[AuthWhitelist] Invalid AUTHORIZED_USERS_JSON, using default whitelist:', err.message);
      }
    }
    return DEFAULT_AUTHORIZED_USERS;
  }

  isWhitelistEnforced() {
    return (process.env.ENFORCE_WHITELIST || 'true').toLowerCase() !== 'false';
  }

  authorizeUser(rawFromNumber) {
    const normalized = this.normalizePhone(rawFromNumber);
    const list = this.getWhitelist();

    const matched = list.find(u => this.phonesMatch(u.phone, normalized));
    if (matched) {
      return {
        authorized: true,
        phone: normalized,
        user: {
          ...matched,
          phone: normalized,
          permissions: Array.isArray(matched.permissions) ? matched.permissions : ['chat']
        }
      };
    }

    if (!this.isWhitelistEnforced()) {
      return {
        authorized: true,
        phone: normalized,
        user: {
          phone: normalized,
          name: 'Guest',
          role: 'technical_tester',
          label: 'Unverified Guest',
          permissions: ['chat']
        }
      };
    }

    return {
      authorized: false,
      phone: normalized,
      user: null
    };
  }

  isOwner(user) {
    return Boolean(user && (user.role === 'owner' || user.role === 'developer_admin' || (Array.isArray(user.permissions) && user.permissions.includes('all'))));
  }

  hasToolPermission(user, toolName) {
    if (!user || !Array.isArray(user.permissions)) return false;
    if (this.isOwner(user)) return true;

    const toolPermissionMap = {
      search_flights: 'duffel_search',
      search_hotels: 'duffel_search',
      generate_mexico_office_leads: 'leads',
      web_search: 'web_search',
      clickup_create_task: 'clickup',
      clickup_list_tasks: 'clickup',
      google_calendar_list_events: 'calendar',
      google_calendar_create_event: 'calendar',
      gmail_search_emails: 'gmail_read',
      gmail_create_draft: 'gmail_draft',
      gmail_send_email: 'gmail_send',
      make_phone_call: 'voice_calls',
      get_recent_calls: 'voice_calls',
      join_google_meet: 'meetings',
      speak_in_meeting: 'meetings',
      get_meeting_notes: 'meetings',
      traveler_preferences: 'private_preferences',
      transaction_approval: 'transactions',
      transaction_ledger: 'transactions'
    };

    const requiredPerm = toolPermissionMap[toolName];
    if (!requiredPerm) return false;
    return user.permissions.includes(requiredPerm);
  }

  /**
   * Backend HTTP route guard for sensitive REST operations
   */
  isAuthorizedAdminRequest(req) {
    const secret = process.env.ADMIN_ACCESS_TOKEN || process.env.DATA_ENCRYPTION_SECRET;
    if (!secret) return false;
    const headerToken = req.headers['x-admin-token'] || '';
    const authHeader = req.headers['authorization'] || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    return headerToken === secret || bearer === secret;
  }

  requireOwnerApiMiddleware() {
    return (req, res, next) => {
      if (this.isAuthorizedAdminRequest(req)) {
        return next();
      }
      console.warn(`[Security Audit] Blocked unauthorized REST API access to ${req.originalUrl}`);
      return res.status(403).json({
        success: false,
        authorized: false,
        error: 'ACCESS_DENIED: Owner authorization token required for this sensitive operation.'
      });
    };
  }
}

module.exports = new AuthWhitelistService();
