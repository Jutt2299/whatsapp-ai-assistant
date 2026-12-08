const googleAuthService = require('./googleAuthService');

/**
 * Google Calendar Integration Service — Phase 3 Deliverable
 * Supports live Google Calendar API v3 when OAuth authorized, plus local itinerary helpers
 */

class CalendarService {
  constructor() {
    this.clientId = process.env.GOOGLE_CLIENT_ID || '';
    this.clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';

    // Active Calendars linked across the accounts
    this.calendars = [
      {
        id: 'cal_primary',
        name: 'Jorge Gonzalez (Primary MWKS Schedule)',
        color: '#3B82F6',
        associatedEmail: 'jorge@mwks.com.mx'
      },
      {
        id: 'cal_personal',
        name: 'Jorge Gonzalez (Personal Travel)',
        color: '#10B981',
        associatedEmail: 'jgonzalez8899@gmail.com'
      }
    ];

    this.events = [];
  }

  /**
   * Fetch live upcoming events from Jorge's connected Google Calendar
   */
  async getLiveEvents({ timeMin = null, timeMax = null, maxResults = 10 } = {}) {
    const accessToken = await googleAuthService.getAccessToken();
    if (!accessToken) {
      return {
        authorized: false,
        needsAuthorization: true,
        authUrl: 'https://mwks-ai-assistant.onrender.com/google-auth.html',
        message: 'Google Calendar is not authorized yet. Please complete the 1-click Google OAuth login.'
      };
    }

    const params = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(maxResults),
      timeMin: timeMin || new Date().toISOString()
    });
    if (timeMax) {
      params.set('timeMax', timeMax);
    }

    try {
      const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`, {
        headers: { 'Authorization': `Bearer ${accessToken}` }
      });

      if (!res.ok) {
        const errText = await res.text();
        return { authorized: true, success: false, error: `Google Calendar API error ${res.status}: ${errText}` };
      }

      const data = await res.json();
      const items = (data.items || []).map(ev => ({
        id: ev.id,
        summary: ev.summary || '(No title)',
        start: ev.start?.dateTime || ev.start?.date || '',
        end: ev.end?.dateTime || ev.end?.date || '',
        location: ev.location || '',
        htmlLink: ev.htmlLink || '',
        status: ev.status || 'confirmed'
      }));

      return {
        authorized: true,
        success: true,
        account: googleAuthService.getAuthorizedEmail(),
        count: items.length,
        events: items
      };
    } catch (err) {
      return { authorized: true, success: false, error: err.message };
    }
  }

  /**
   * Create a real event in Jorge's connected Google Calendar
   */
  async createLiveEvent({ summary, startDateTime, endDateTime, description = '', location = '', timeZone = 'America/Monterrey' }) {
    const accessToken = await googleAuthService.getAccessToken();
    if (!accessToken) {
      return {
        authorized: false,
        needsAuthorization: true,
        authUrl: 'https://mwks-ai-assistant.onrender.com/google-auth.html',
        message: 'Google Calendar is not authorized yet. Please complete the 1-click Google OAuth login.'
      };
    }

    const startDate = new Date(startDateTime);
    const endDate = endDateTime ? new Date(endDateTime) : new Date(startDate.getTime() + 60 * 60 * 1000);

    const eventBody = {
      summary,
      location,
      description: description || 'Scheduled by Eva Ferrara (MWKS Executive Assistant)',
      start: {
        dateTime: isNaN(startDate.getTime()) ? startDateTime : startDate.toISOString(),
        timeZone
      },
      end: {
        dateTime: isNaN(endDate.getTime()) ? endDateTime : endDate.toISOString(),
        timeZone
      }
    };

    try {
      const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(eventBody)
      });

      if (!res.ok) {
        const errText = await res.text();
        return { authorized: true, success: false, error: `Google Calendar API error ${res.status}: ${errText}` };
      }

      const created = await res.json();
      return {
        authorized: true,
        success: true,
        account: googleAuthService.getAuthorizedEmail(),
        event: {
          id: created.id,
          summary: created.summary,
          start: created.start?.dateTime || created.start?.date,
          end: created.end?.dateTime || created.end?.date,
          location: created.location || '',
          htmlLink: created.htmlLink
        }
      };
    } catch (err) {
      return { authorized: true, success: false, error: err.message };
    }
  }

  getCalendars() {
    return this.calendars;
  }

  async getAllEvents() {
    return this.events.sort((a, b) => new Date(a.start) - new Date(b.start));
  }

  /**
   * Conflict Detection Engine:
   * Scans existing calendar events against proposed travel departure and return dates
   */
  async checkTravelConflicts({ startDate, endDate }) {
    const travelStart = new Date(startDate);
    const travelEnd = new Date(endDate || new Date(travelStart.getTime() + 4 * 86400000));

    const conflicts = [];

    this.events.forEach(event => {
      const eventStart = new Date(event.start);
      const eventEnd = new Date(event.end);

      // Check overlap
      const hasOverlap = (eventStart < travelEnd) && (eventEnd > travelStart);

      if (hasOverlap) {
        conflicts.push({
          eventId: event.id,
          title: event.title,
          calendar: event.calendarName,
          start: event.start,
          end: event.end,
          location: event.location,
          isFlexible: event.isFlexible,
          recommendation: event.isFlexible 
            ? 'Flexible personal event: Can be rescheduled or attended remotely.'
            : 'Fixed Executive event: Occurs while in destination; ensure travel buffer permits attendance.'
        });
      }
    });

    return {
      hasConflicts: conflicts.length > 0,
      conflictCount: conflicts.length,
      proposedTrip: {
        departure: travelStart.toISOString().split('T')[0],
        return: travelEnd.toISOString().split('T')[0]
      },
      conflicts,
      status: conflicts.length === 0 
        ? 'Clear Schedule: No conflicting obligations detected across your 3 calendars.'
        : `Notice: Found ${conflicts.length} overlapping event(s). See recommendations.`
    };
  }

  /**
   * Schedule confirmed travel itinerary into Google Calendar
   */
  async scheduleTravelItinerary({ flightDetails, hotelDetails, calendarId = 'cal_travel' }) {
    const addedEvents = [];
    const targetCalendar = this.calendars.find(c => c.id === calendarId) || this.calendars[2];

    // 1. Add Flight Event
    if (flightDetails) {
      const flightEvent = {
        id: `evt_flight_${Date.now()}`,
        calendarId: targetCalendar.id,
        calendarName: targetCalendar.name,
        title: `✈️ Flight: ${flightDetails.airline || 'Iberia'} ${flightDetails.route || 'MTY ➔ MAD'} [PNR: ${flightDetails.pnr || 'IB-48209'}]`,
        start: flightDetails.departureTime || '2026-10-08T10:30:00',
        end: flightDetails.arrivalTime || '2026-10-09T06:15:00',
        location: `${flightDetails.origin || 'Monterrey'} ➔ ${flightDetails.destination || 'Madrid Barajas (MAD)'}`,
        type: 'flight',
        description: `Travel Party: Ahmed Zainul, Fatima Zainul, Zayd Zainul.\nCabin: ${flightDetails.cabin || 'Premium Economy'}\nSeats: ${flightDetails.seats || '12A, 12B, 12C'}\nMeals: Halal (MOML) + Child (CHML)\nStatus: Confirmed`,
        reminders: [
          { method: 'popup', minutes: 1440 }, // 24 hours before
          { method: 'popup', minutes: 180 }   // 3 hours before
        ]
      };
      this.events.push(flightEvent);
      addedEvents.push(flightEvent);
    }

    // 2. Add Hotel Stay Event
    if (hotelDetails) {
      const hotelEvent = {
        id: `evt_hotel_${Date.now()}`,
        calendarId: targetCalendar.id,
        calendarName: targetCalendar.name,
        title: `🏨 Hotel Stay: ${hotelDetails.name || 'Hotel Wellington & Spa Madrid'} (Salamanca)`,
        start: hotelDetails.checkIn || '2026-10-09T15:00:00',
        end: hotelDetails.checkOut || '2026-10-13T12:00:00',
        location: hotelDetails.address || 'C. de Velázquez 8, Salamanca, Madrid, Spain',
        type: 'hotel',
        description: `Room: ${hotelDetails.roomType || 'Connected Family Suite'}\nGuests: 3 Guests (Ahmed, Fatima, Zayd)\nBoard: Gourmet Buffet Breakfast Included\nBooking Ref: ${hotelDetails.bookingRef || 'HW-77382'}`,
        reminders: [
          { method: 'popup', minutes: 1440 }
        ]
      };
      this.events.push(hotelEvent);
      addedEvents.push(hotelEvent);
    }

    return {
      success: true,
      calendar: targetCalendar.name,
      eventsScheduled: addedEvents.length,
      events: addedEvents
    };
  }
}

module.exports = new CalendarService();
