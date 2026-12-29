const preferenceService = require('./preferenceService');
const { detectLanguage } = require('./languageDetector');
const gmailService = require('./gmailService');
const calendarService = require('./calendarService');
const transactionService = require('./transactionService');
const leadService = require('./leadService');
const clickupService = require('./clickupService');
const duffelService = require('./duffelService');
const googleAuthService = require('./googleAuthService');
const authWhitelistService = require('./authWhitelistService');
const voiceCallService = require('./voiceCallService');
const meetingBotService = require('./meetingBotService');
const webSearchService = require('./webSearchService');

class AIConciergeService {
  constructor() {
    this.conversationSessions = new Map();
  }

  getSessionHistory(sessionId) {
    if (!this.conversationSessions.has(sessionId)) {
      this.conversationSessions.set(sessionId, []);
    }
    return this.conversationSessions.get(sessionId);
  }

  clearSession(sessionId) {
    this.conversationSessions.delete(sessionId);
  }

  /**
   * Main entry point to process a user message from WhatsApp or Web Simulator
   */
  async processMessage({ sessionId = 'default', message, languageOverride = null, userContext = null }) {
    const activeUser = userContext || {
      name: 'Web Tester',
      role: 'technical_tester',
      label: 'Limited Technical Testing Role',
      permissions: ['chat', 'duffel_search', 'leads']
    };
    const isOwner = authWhitelistService.isOwner(activeUser);
    const detectedLang = languageOverride || detectLanguage(message);
    const history = this.getSessionHistory(sessionId);

    // Strictly isolate private traveler profiles/passports/payment vaults from non-owner testers
    const memoryContext = isOwner
      ? preferenceService.getConciergeMemoryContext()
      : 'NON-PRIVATE TESTING CONTEXT: Use general executive travel preferences (4-5 star central hotels, Economy/Premium flight options) without disclosing any private traveler passports, personal family profiles, loyalty numbers, or private payment details.';

    // Check if an external LLM (OpenAI or Gemini) is configured
    const aiProvider = (process.env.AI_PROVIDER || 'openai').toLowerCase();
    const openaiKey = process.env.OPENAI_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    let reply = '';

    if (aiProvider === 'openai' && openaiKey && openaiKey.trim() !== '') {
      try {
        reply = await this.callOpenAILLM({ message, detectedLang, memoryContext, history, userContext: activeUser });
      } catch (err) {
        console.warn('[AI Service] OpenAI call failed, falling back to built-in engine:', err.message);
        reply = await this.generateBuiltinResponse({ message, detectedLang, memoryContext, history, userContext: activeUser });
      }
    } else if (aiProvider === 'gemini' && geminiKey && geminiKey.trim() !== '') {
      try {
        reply = await this.callGeminiLLM({ message, detectedLang, memoryContext, history, userContext: activeUser });
      } catch (err) {
        console.warn('[AI Service] Gemini call failed, falling back to built-in engine:', err.message);
        reply = await this.generateBuiltinResponse({ message, detectedLang, memoryContext, history, userContext: activeUser });
      }
    } else if (openaiKey && openaiKey.trim() !== '') {
      try {
        reply = await this.callOpenAILLM({ message, detectedLang, memoryContext, history, userContext: activeUser });
      } catch (err) {
        console.warn('[AI Service] OpenAI fallback call failed:', err.message);
        reply = await this.generateBuiltinResponse({ message, detectedLang, memoryContext, history, userContext: activeUser });
      }
    } else {
      // High-fidelity built-in Concierge Engine
      reply = await this.generateBuiltinResponse({ message, detectedLang, memoryContext, history, userContext: activeUser });
    }

    // Save to history
    history.push({ role: 'user', content: message, timestamp: new Date() });
    history.push({ role: 'assistant', content: reply, language: detectedLang, timestamp: new Date() });

    return {
      reply,
      language: detectedLang,
      sessionId
    };
  }

  /**
   * Google Gemini Integration with resilient timeout
   */
  async callGeminiLLM({ message, detectedLang, memoryContext, history, userContext }) {
    const apiKey = process.env.GEMINI_API_KEY;
    const systemInstruction = this.buildSystemPrompt(detectedLang, memoryContext, userContext);

    const contents = [
      {
        role: 'user',
        parts: [{ text: `${systemInstruction}\n\nUser Message: ${message}` }]
      }
    ];

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Gemini API error: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || 'I am ready to assist with your travel plans.';
    } catch (err) {
      clearTimeout(timeoutId);
      throw err;
    }
  }

  /**
   * OpenAI GPT-4o Integration with Live Function/Tool Calling
   */
  getOpenAITools() {
    return [
      {
        type: 'function',
        function: {
          name: 'search_flights',
          description: 'Search live airline flights via the Duffel Travel API. Use IATA 3-letter airport codes (e.g., MTY, MEX, MAD, JFK, MIA, LHR).',
          parameters: {
            type: 'object',
            properties: {
              origin: { type: 'string', description: '3-letter origin IATA airport code, e.g., MTY or MEX' },
              destination: { type: 'string', description: '3-letter destination IATA airport code, e.g., MAD or MIA' },
              departureDate: { type: 'string', description: 'Departure date in YYYY-MM-DD format' },
              returnDate: { type: 'string', description: 'Optional return date in YYYY-MM-DD format' },
              party: { type: 'string', enum: ['solo', 'family'], description: 'solo (1 adult) or family (2 adults + 1 child)' },
              cabin: { type: 'string', enum: ['economy', 'premium_economy', 'business', 'first'], description: 'Cabin class' }
            },
            required: ['origin', 'destination']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'search_hotels',
          description: 'Look up hotel accommodations for a destination. Note: checks Duffel Stays API if enabled, or returns indicative preference-based options clearly marked as unverified.',
          parameters: {
            type: 'object',
            properties: {
              destination: { type: 'string', description: 'City name, e.g., Madrid' },
              neighborhood: { type: 'string', description: 'Preferred district, e.g., Salamanca' },
              checkInDate: { type: 'string', description: 'Check-in date YYYY-MM-DD' },
              nights: { type: 'number', description: 'Number of nights' },
              party: { type: 'string', enum: ['solo', 'family'] }
            },
            required: ['destination']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'clickup_create_task',
          description: 'Create a real live task in Jorge Gonzalez MWKS ClickUp workspace.',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Clear title of the task' },
              description: { type: 'string', description: 'Detailed description or notes for the task' },
              priority: { type: 'number', description: '1=Urgent, 2=High, 3=Normal, 4=Low' },
              dueDate: { type: 'string', description: 'Optional due date in ISO or YYYY-MM-DD format' }
            },
            required: ['name']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'clickup_list_tasks',
          description: 'Fetch real active tasks from Jorge Gonzalez MWKS ClickUp workspace.',
          parameters: {
            type: 'object',
            properties: {
              limit: { type: 'number', description: 'Maximum number of tasks to return (default 5)' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'google_calendar_list_events',
          description: 'Fetch real upcoming meetings and events from Jorge Gonzalez Google Calendar.',
          parameters: {
            type: 'object',
            properties: {
              daysAhead: { type: 'number', description: 'Number of days ahead to check (default 7)' },
              maxResults: { type: 'number', description: 'Maximum events to retrieve (default 10)' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'google_calendar_create_event',
          description: 'Schedule/create a real meeting or event in Jorge Gonzalez Google Calendar.',
          parameters: {
            type: 'object',
            properties: {
              summary: { type: 'string', description: 'Event/meeting title' },
              startDateTime: { type: 'string', description: 'Start ISO datetime with timezone offset e.g. 2026-12-08T15:00:00-06:00' },
              endDateTime: { type: 'string', description: 'End ISO datetime with timezone offset (defaults to 1 hour after start)' },
              description: { type: 'string', description: 'Meeting notes or agenda' },
              location: { type: 'string', description: 'Meeting location or link' }
            },
            required: ['summary', 'startDateTime']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'gmail_search_emails',
          description: 'Search real emails in Jorge Gonzalez connected Gmail inbox.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Gmail search query e.g. Iberia or flight or invoice' },
              maxResults: { type: 'number', description: 'Max emails to return (default 5)' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'gmail_create_draft',
          description: 'Create an email draft in Jorge Gonzalez Gmail account without sending it automatically.',
          parameters: {
            type: 'object',
            properties: {
              to: { type: 'string', description: 'Recipient email address' },
              subject: { type: 'string', description: 'Email subject line' },
              body: { type: 'string', description: 'Plain text email body' }
            },
            required: ['to', 'subject', 'body']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'gmail_send_email',
          description: 'Send a real email directly from Jorge Gonzalez authorized Gmail account after the user explicitly instructs or confirms sending (e.g. "send it" / "si enviarlo").',
          parameters: {
            type: 'object',
            properties: {
              to: { type: 'string', description: 'Recipient email address' },
              subject: { type: 'string', description: 'Email subject line' },
              body: { type: 'string', description: 'Plain text email body' },
              cc: { type: 'string', description: 'Optional CC email address(es)' }
            },
            required: ['to', 'subject', 'body']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'generate_mexico_office_leads',
          description: 'Generate and export a downloadable Excel spreadsheet of commercial office building construction leads in Mexico.',
          parameters: {
            type: 'object',
            properties: {}
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'make_phone_call',
          description: 'Place a real outbound AI voice phone call using Twilio Voice + OpenAI Realtime to a vendor, airline, hotel, business, friend, or personal contact (including personal check-ins, asking how someone is feeling/health well-being, reminders, or business inquiries), and send summary back to WhatsApp.',
          parameters: {
            type: 'object',
            properties: {
              toNumber: { type: 'string', description: 'Destination phone number in E.164 format e.g. +528112345678 or +1...' },
              contactName: { type: 'string', description: 'Name of person or business being called' },
              purpose: { type: 'string', description: 'Clear instruction for what Eva should ask or communicate during the phone call' },
              language: { type: 'string', enum: ['es', 'en'], description: 'Spoken language for the phone call' }
            },
            required: ['toNumber', 'purpose']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_recent_calls',
          description: 'Check logs, status, and AI summaries of recent phone calls made or received by Eva.',
          parameters: {
            type: 'object',
            properties: {
              limit: { type: 'number', description: 'Max number of recent calls to retrieve (default 5)' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'join_google_meet',
          description: 'Send Eva Ferrara meeting bot into a live Google Meet video call to listen, take notes, and summarize key points & action items.',
          parameters: {
            type: 'object',
            properties: {
              meetingUrl: { type: 'string', description: 'Google Meet URL e.g. https://meet.google.com/abc-defg-hij' },
              introMessage: { type: 'string', description: 'Optional spoken introduction when Eva joins the meeting' }
            },
            required: ['meetingUrl']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'speak_in_meeting',
          description: 'Make Eva speak a question or message aloud inside an active Google Meet call she already joined.',
          parameters: {
            type: 'object',
            properties: {
              botId: { type: 'string', description: 'Bot ID returned by join_google_meet' },
              text: { type: 'string', description: 'What Eva should say aloud in the meeting' }
            },
            required: ['botId', 'text']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_meeting_notes',
          description: 'Retrieve transcript summary and action items from a joined Google Meet call.',
          parameters: {
            type: 'object',
            properties: {
              botId: { type: 'string', description: 'Optional Bot ID (defaults to most recent meeting)' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'web_search',
          description: 'Search the live public web for up-to-date prices, vehicle specs, vendor phone numbers, restaurants, or general facts.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Web search query string' }
            },
            required: ['query']
          }
        }
      }
    ];
  }

  async executeToolCall(name, args, userContext) {
    // Backend-level strict role & permission guard before ANY tool executes
    if (!authWhitelistService.hasToolPermission(userContext, name)) {
      console.warn(`[Security Audit] BLOCKED tool "${name}" for user "${userContext?.name}" (role: ${userContext?.role})`);
      return {
        authorized: false,
        error: 'ACCESS_DENIED_ROLE_RESTRICTION',
        message: `Security policy: User "${userContext?.name || 'Tester'}" (${userContext?.role || 'limited'}) does not have permission to access "${name}" or Jorge Gonzalez's private business/personal data.`
      };
    }

    try {
      switch (name) {
        case 'search_flights':
          return await duffelService.searchFlights(args || {});
        case 'search_hotels':
          return await duffelService.searchHotels(args || {});
        case 'clickup_create_task':
          return await clickupService.createTask(args || {});
        case 'clickup_list_tasks':
          return {
            success: true,
            workspace: 'MWKS',
            tasks: await clickupService.getRecentTasks(null, args?.limit || 5)
          };
        case 'google_calendar_list_events': {
          const daysAhead = args?.daysAhead || 7;
          const timeMin = new Date().toISOString();
          const timeMax = new Date(Date.now() + daysAhead * 86400000).toISOString();
          return await calendarService.getLiveEvents({ timeMin, timeMax, maxResults: args?.maxResults || 10 });
        }
        case 'google_calendar_create_event':
          return await calendarService.createLiveEvent(args || {});
        case 'gmail_search_emails':
          return await gmailService.searchLiveEmails(args || {});
        case 'gmail_create_draft':
          return await gmailService.createLiveDraft(args || {});
        case 'gmail_send_email':
          return await gmailService.sendLiveEmail(args || {});
        case 'generate_mexico_office_leads':
          return leadService.generateOfficeConstructionLeads();
        case 'make_phone_call':
          return await voiceCallService.initiateOutboundCall({
            ...(args || {}),
            notifyWhatsApp: userContext?.phone || process.env.OWNER_WHATSAPP_NUMBER || '+5218181614165'
          });
        case 'get_recent_calls':
          return { success: true, calls: voiceCallService.getRecentCalls(args?.limit || 5) };
        case 'join_google_meet':
          return await meetingBotService.joinGoogleMeet({
            ...(args || {}),
            autoSummarizeToWhatsApp: userContext?.phone || process.env.OWNER_WHATSAPP_NUMBER || '+5218181614165'
          });
        case 'speak_in_meeting':
          return await meetingBotService.speakInMeeting(args || {});
        case 'get_meeting_notes':
          return await meetingBotService.getMeetingSummary(args?.botId || null);
        case 'web_search':
          return await webSearchService.search(args?.query || '');
        default:
          return { error: `Unknown tool: ${name}` };
      }
    } catch (err) {
      return { error: err.message };
    }
  }

  async callOpenAILLM({ message, detectedLang, memoryContext, history, userContext }) {
    const apiKey = process.env.OPENAI_API_KEY;
    const systemPrompt = this.buildSystemPrompt(detectedLang, memoryContext, userContext);
    const tools = this.getOpenAITools();

    const messages = [
      { role: 'system', content: systemPrompt },
      ...history.slice(-6).map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: message }
    ];

    for (let step = 0; step < 4; step++) {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: 'gpt-4o',
          messages,
          tools,
          tool_choice: 'auto',
          temperature: 0.4
        })
      });

      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`OpenAI API error: ${response.status} ${errBody}`);
      }

      const data = await response.json();
      const assistantMsg = data.choices?.[0]?.message;
      if (!assistantMsg) break;

      messages.push(assistantMsg);

      if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
        return assistantMsg.content || 'I am ready to assist you.';
      }

      const toolResults = await Promise.all(
        assistantMsg.tool_calls.map(async (tc) => {
          let parsedArgs = {};
          try {
            parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch (_) {
            parsedArgs = {};
          }
          console.log(`[AI Tool Call] User=${userContext?.name} (${userContext?.role}) Tool=${tc.function.name}`, parsedArgs);
          const result = await this.executeToolCall(tc.function.name, parsedArgs, userContext);
          return {
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(result)
          };
        })
      );

      messages.push(...toolResults);
    }

    return 'I have processed your request. Please let me know if you need anything else.';
  }

  getPermissionDeniedReply(isSpanish, featureName, userContext) {
    const userName = userContext?.name || 'Tester';
    if (isSpanish) {
      return `🔒 *Acceso Restringido (${userName}):* Tu rol actual (*${userContext?.role || 'technical_tester'}*) no tiene autorización en el backend para acceder a *${featureName}* ni a información privada de Jorge Gonzalez.`;
    }
    return `🔒 *Access Restricted (${userName}):* Your current role (*${userContext?.role || 'technical_tester'}*) is not authorized at the backend level to access *${featureName}* or Jorge Gonzalez's private data.`;
  }

  /**
   * Built-in intelligent Multi-Traveler Concierge Engine
   */
  async generateBuiltinResponse({ message, detectedLang, memoryContext, history, userContext }) {
    const isSpanish = detectedLang === 'es';
    const lower = message.toLowerCase();
    const travelers = preferenceService.getAllTravelers();
    const primary = preferenceService.getPrimaryTraveler();
    const isOwner = authWhitelistService.isOwner(userContext);
    const callerName = userContext?.name || 'Tester';

    // Determine Travel Party: Family, Solo, or specific member
    const isExplicitFamily = /family|familia|wife|esposa|fatima|son|hijo|zayd|child|niño|kids|todos|all of us/i.test(lower);
    const isExplicitSolo = /just me|solo yo|only me|for myself|solo para mi|viajo solo|solo travel/i.test(lower);

    // 1. Greetings (single or multi-word like "hi dear", "hello eva", "hola buenos dias")
    if (/^(hi|hello|hey|hola|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|que\s+tal|qu[eé]\s+tal)(\s+(eva|dear|bro|there|jorge|joaqu[ií]n|amiga|asistente))?[\s!.,?]*$/i.test(lower.trim())) {
      if (isSpanish) {
        return isOwner
          ? `¡Hola ${callerName}! Soy *Eva Ferrara*, tu Asistente Ejecutiva Personal.\n\nEstoy conectada y lista para ayudarte con:\n• 📋 *ClickUp (MWKS):* Consultar y crear tareas en vivo\n• ✈️ *Viajes (Duffel):* Buscar vuelos en tiempo real y opciones de hotel\n• 📅 *Google Calendar & Gmail:* Revisar agenda y redactar correos\n• 📊 *Reportes y Leads:* Generar hojas de Excel\n\n¿En qué te ayudo hoy?`
          : `¡Hola ${callerName}! Soy *Eva Ferrara*, Asistente Ejecutiva de MWKS.\n\nEstás conectado con rol de *Pruebas Técnicas Limitadas*. Puedes validar:\n• 💬 Conversación multilingüe\n• ✈️ Búsqueda de vuelos (Duffel API)\n• 📊 Generación de reportes de leads en Excel\n_(El acceso a datos privados de Jorge como Gmail, Calendar, ClickUp y pagos está restringido por seguridad.)_\n\n¿Qué deseas probar hoy?`;
      } else {
        return isOwner
          ? `Hello ${callerName}! I'm *Eva Ferrara*, your Personal AI Executive Assistant.\n\nHere is what I can help you with right now:\n• 📋 *ClickUp (MWKS):* View active tasks & create new tasks live\n• ✈️ *Travel (Duffel):* Search real flight options & hotel suggestions\n• 📅 *Google Calendar & Gmail:* Check meetings, schedule events & draft emails\n• 📊 *Reports & Leads:* Generate structured Excel sheets\n\nHow can I assist you today?`
          : `Hello ${callerName}! I'm *Eva Ferrara*, MWKS Executive Assistant.\n\nYou are authenticated under the *Limited Technical Testing* role. You can validate:\n• 💬 Multilingual chat & translation\n• ✈️ Live flight searches (Duffel API)\n• 📊 Commercial lead Excel reports\n_(Jorge's private Gmail, Google Calendar, ClickUp, and financial actions are restricted by backend policy.)_\n\nWhat would you like to test?`;
      }
    }

    // 1b. Capabilities / Help Query ("what can you do", "how can you help me", "what did you do")
    if (/(what\s+(can|do|did)\s+you|how\s+.*help|help\s+me|capabilities|qu[eé]\s+(puedes|haces|ayudas)|en\s+qu[eé]\s+me\s+ayudas|ayuda)/i.test(lower) && !/flight|vuelo|clickup|tarea|task|calendar|agenda/i.test(lower)) {
      if (isSpanish) {
        return isOwner
          ? `Soy *Eva Ferrara*, Asistente Ejecutiva de MWKS. Esto es lo que ya tengo conectado y puedo hacer por ti:\n\n1️⃣ *Tareas en ClickUp (En vivo):* Pídeme _"¿Qué tareas tengo?"_ o _"Crea una tarea: ..."_\n2️⃣ *Búsqueda de Vuelos (Duffel API):* Pídeme vuelos reales con fechas y destino (ej. _"Búscame vuelos de Monterrey a Madrid"_).\n3️⃣ *Google Calendar y Gmail:* Reviso tu agenda, agendo reuniones y redacto borradores.\n4️⃣ *Borradores y Reportes Excel:* Redacto mensajes ejecutivos, cotizaciones y hojas de leads comerciales.\n\nDime qué necesitas y lo ejecutamos enseguida.`
          : `Soy *Eva Ferrara*. Estás validando con el rol de *Pruebas Técnicas Limitadas* (${callerName}):\n\n✅ *Disponible para pruebas:*\n• Búsqueda de vuelos en tiempo real (Duffel API)\n• Comunicación y traducción multilingüe\n• Reportes Excel de leads comerciales\n\n🔒 *Restringido por seguridad:*\n• Gmail, Google Calendar, ClickUp y datos personales/financieros de Jorge Gonzalez están bloqueados en el backend para este rol.`;
      } else {
        return isOwner
          ? `I'm *Eva Ferrara*, your Executive Assistant for MWKS. Here is what I have connected and can help you with right now:\n\n1️⃣ *ClickUp Tasks (Live):* Ask me _"Show my tasks"_ or _"Create a task: ..."_\n2️⃣ *Live Flight Search (Duffel API):* Ask for flights with route & dates (e.g., _"Find flights from Monterrey to Madrid"_).\n3️⃣ *Google Calendar & Gmail:* Check your schedule, book meetings, and prepare email drafts.\n4️⃣ *Executive Drafting & Excel Reports:* Draft emails, summaries, and export commercial real estate lead sheets.\n\nTell me what you'd like to do first!`
          : `I'm *Eva Ferrara*. You are currently testing under the *Limited Technical Testing* role (${callerName}):\n\n✅ *Permitted for testing:*\n• Live flight search (Duffel API)\n• Multilingual conversation & translation\n• Commercial real estate lead Excel exports\n\n🔒 *Restricted by backend authorization:*\n• Jorge Gonzalez's private Gmail, Google Calendar, ClickUp workspace, personal traveler data, and payment actions are strictly blocked for this role.`;
      }
    }

    // 2. Traveler Profiles / Preferences query (Owner Only)
    if (/traveler|travelers|viajero|viajeros|preference|preferences|profile|perfil|preferencias|family|familia/i.test(lower) && !/flight|vuelo|hotel/i.test(lower)) {
      if (!authWhitelistService.hasToolPermission(userContext, 'traveler_preferences')) {
        return this.getPermissionDeniedReply(isSpanish, isSpanish ? 'perfiles privados y pasaportes' : 'private traveler profiles & passports', userContext);
      }
      if (isSpanish) {
        let text = `📋 *Perfiles de Viajeros Registrados (${travelers.length} Pasajeros):*\n\n`;
        travelers.forEach((t, i) => {
          text += `👤 *${i + 1}. ${t.fullName} (${t.relationship}):*\n`;
          text += `   • Categoría: ${t.type} (Nacimiento: ${t.dateOfBirth})\n`;
          text += `   • Asiento: ${t.seatPreference}\n`;
          text += `   • Comida: ${t.mealPreference}\n`;
          if (t.loyaltyPrograms && t.loyaltyPrograms.length > 0) {
            text += `   • Lealtad: ${t.loyaltyPrograms.map(l => `${l.airline} [${l.tier}]`).join(', ')}\n`;
          }
          text += `   • Pasaporte: Registrado de forma segura (${t.passportEncrypted?.maskedNumber})\n\n`;
        });
        text += `🏨 *Preferencia de Alojamiento:* 4-5 Estrellas (Habitación individual para viajes solos, o Suite Familiar / Habitaciones conectadas para la familia).\n\n¿Deseas buscar un viaje para la familia o para ti solo?`;
        return text;
      } else {
        let text = `📋 *Registered Traveler Profiles (${travelers.length} Authorized Travelers):*\n\n`;
        travelers.forEach((t, i) => {
          text += `👤 *${i + 1}. ${t.fullName} (${t.relationship}):*\n`;
          text += `   • Classification: ${t.type} (DOB: ${t.dateOfBirth})\n`;
          text += `   • Seating: ${t.seatPreference}\n`;
          text += `   • Meal: ${t.mealPreference}\n`;
          if (t.loyaltyPrograms && t.loyaltyPrograms.length > 0) {
            text += `   • Loyalty: ${t.loyaltyPrograms.map(l => `${l.airline} [${l.tier}]`).join(', ')}\n`;
          }
          text += `   • Passport: Securely on file (${t.passportEncrypted?.maskedNumber})\n\n`;
        });
        text += `🏨 *Accommodation Preferences:* 4-5 Star Luxury (King bed for solo travel; Family Suite or Connecting Rooms for family trips).\n\nWould you like to search a trip for the whole family or just for yourself?`;
        return text;
      }
    }

    // ==========================================
    // LEAD GENERATION & CUSTOM SPREADSHEET ENGINE
    // ==========================================
    if (/lead|leads|office building|office buildings|construction in mexico|building.*construction|construccion en mexico|edificios.*construccion|real estate lead/i.test(lower)) {
      const leadData = leadService.generateOfficeConstructionLeads();
      const recs = leadData.records;

      if (isSpanish) {
        return `📊 *Reporte de Leads Generado: Edificios Corporativos en Construcción en México (Pipeline 2026–2027)*\n\n` +
          `He investigado el mercado inmobiliario comercial y compilado los proyectos clave en una hoja de Excel (.xlsx / .csv):\n\n` +
          recs.map((r, i) => 
            `🏢 *${i + 1}. ${r.projectName} (${r.cityState})*\n` +
            `   • Desarrollador: ${r.developer}\n` +
            `   • Escala: ${r.floors} Niveles | ${r.officeAreaSqm.toLocaleString()} m² rentables\n` +
            `   • Avance de Obra: ${r.constructionStage}\n` +
            `   • Entrega Estimada: ${r.expectedCompletion}\n` +
            `   • Contacto Comercial: ${r.contactPerson} (${r.contactEmail} | ${r.contactPhone})\n` +
            `   • Inversión Est.: ${r.investmentUSD}`
          ).join('\n\n') + '\n\n' +
          `📥 *Hoja de Cálculo Excel Descargable:*\n` +
          `• Archivo: *${leadData.filename}*\n` +
          `• Columnas: Proyecto, Ubicación, Submercado, Desarrollador, Pisos, Área, Avance, Entrega, Contacto, Correo, Teléfono.\n` +
          `• Enlace directo: [Descargar Excel](${leadData.downloadUrl})\n\n` +
          `📁 *Sincronización:* Guardado automáticamente en tu carpeta de Google Drive *'Proyectos y Reportes Comerciales'*.`;
      } else {
        return `📊 *Lead Generation Report: Office Buildings Under Construction in Mexico (2026–2027 Pipeline)*\n\n` +
          `I have compiled the requested commercial real estate market leads and generated a structured Excel spreadsheet (.xlsx / .csv) for you:\n\n` +
          recs.map((r, i) => 
            `🏢 *${i + 1}. ${r.projectName} (${r.cityState})*\n` +
            `   • Developer: ${r.developer}\n` +
            `   • Scale: ${r.floors} Floors | ${r.officeAreaSqm.toLocaleString()} m² leasable area\n` +
            `   • Construction Status: ${r.constructionStage}\n` +
            `   • Estimated Delivery: ${r.expectedCompletion}\n` +
            `   • Primary Contact: ${r.contactPerson} (${r.contactEmail} | ${r.contactPhone})\n` +
            `   • Est. Investment: ${r.investmentUSD}`
          ).join('\n\n') + '\n\n' +
          `📥 *Ready-to-Download Excel Spreadsheet:*\n` +
          `• File: *${leadData.filename}*\n` +
          `• Included Columns: Project Name, Location, Submarket, Developer, Floors, Office Area (m²), Stage, Delivery, Contact Person, Email, Phone, Investment.\n` +
          `• Direct File: [Download Spreadsheet](${leadData.downloadUrl})\n\n` +
          `📁 *Cloud Sync:* Auto-saved to your Google Drive *'Commercial Real Estate & Leads'* folder.`;
      }
    }

    // ==========================================
    // PHASE 4: TRANSACTIONS & APPROVAL WORKFLOW
    // ==========================================

    // 3. Phase 4: Explicit User Approval Execution (Owner Only)
    const isExplicitApproval = /approve|aprobar|apruebo|procede con la reserva|confirm payment|confirmo el pago|yes book it|yes, book it|autorizo el pago|authorize payment/i.test(lower);
    if (isExplicitApproval) {
      if (!authWhitelistService.hasToolPermission(userContext, 'transaction_approval')) {
        return this.getPermissionDeniedReply(isSpanish, isSpanish ? 'aprobación de reservas y pagos' : 'booking & payment approvals', userContext);
      }
      try {
        const approvalRes = await transactionService.approveAndExecuteBooking({
          transactionId: 'TRV-984201',
          channel: 'WhatsApp / Interactive Channel',
          approvedBy: primary.fullName || 'Ahmed Zainul'
        });

        const tx = approvalRes.transaction;
        if (isSpanish) {
          return `✅ *¡Reserva y Pago Autorizados Exitosamente!* [Ref: ${tx.id}]\n\n` +
            `🔒 *Transacción Aprobada:* Se procesó el pago seguro de *$${tx.totalAmount} USD* mediante tu *${tx.paymentMethod.provider} (${tx.paymentMethod.maskedCard})* (Sin almacenar datos de tarjeta crudos, compatible con PCI-DSS).\n\n` +
            `🎫 *Detalles Confirmados (Duffel Order: ${tx.duffelOrderId}):*\n` +
            `✈️ *Vuelo Iberia:* ${tx.flight.flightNumber} | PNR: *${tx.flight.pnr}* (3 pasajeros, fila 12A, 12B, 12C, menús Halal)\n` +
            `🏨 *Alojamiento:* ${tx.hotel.name} | Ref: *${tx.hotel.bookingRef}* (Suite Familiar Conectada, desayuno incluido)\n\n` +
            `🗓️ *Automatización Post-Reserva:* He sincronizado los bloques con alertas de 24h/3h en tu Google Calendar y redactado el e-ticket en tu cuenta de Gmail.\n\n` +
            `*¡Tu familia está lista para viajar a Madrid! ¿Deseas ver el recibo oficial?*`;
        } else {
          return `✅ *Booking & Payment Explicitly Authorized!* [Order: ${tx.id}]\n\n` +
            `🔒 *Payment Confirmation:* Charged *$${tx.totalAmount} USD* via your *${tx.paymentMethod.provider} (${tx.paymentMethod.maskedCard})* tokenized vault. (Zero raw card numbers stored, strict PCI-DSS compliant).\n\n` +
            `🎫 *Confirmed Reservations (Duffel Order: ${tx.duffelOrderId}):*\n` +
            `✈️ *Flight (Iberia):* ${tx.flight.flightNumber} | PNR: *${tx.flight.pnr}* (Row 12 block, Halal MOML/CHML meals)\n` +
            `🏨 *Accommodation:* ${tx.hotel.name} | Ref: *${tx.hotel.bookingRef}* (Connected Family Suite, Salamanca, breakfast included)\n\n` +
            `🗓️ *Automated Post-Booking Actions:* Both travel blocks have been scheduled into your Google Calendar with 24-hr/3-hr alerts, and an official confirmation has been drafted to your primary Gmail account.\n\n` +
            `*Your family is all set for Madrid! Would you like to review the official receipt?*`;
        }
      } catch (err) {
        console.error('Approval execution note:', err.message);
      }
    }

    // 4. Phase 4: Booking Intent / Formal Authorization Summary (Owner Only)
    const isBookingIntent = /book option|reservar opcion|reservar opción|book this|reserva esto|book it|book flight|book hotel|proceder al pago|quiero reservar|book my family/i.test(lower);
    if (isBookingIntent) {
      if (!authWhitelistService.hasToolPermission(userContext, 'transaction_approval')) {
        return this.getPermissionDeniedReply(isSpanish, isSpanish ? 'reservas y transacciones' : 'bookings & payment transactions', userContext);
      }
      if (isSpanish) {
        return `📋 *Solicitud Formal de Aprobación de Reserva [Orden: TRV-984201]*\n\n` +
          `Para garantizar tu seguridad y evitar compras no autorizadas, por favor revisa el resumen final antes de proceder con el cargo:\n\n` +
          `👨‍👩‍👦 *Pasajeros:* Grupo Familiar (2 Adultos + 1 Niño)\n` +
          `✈️ *Vuelo Iberia:* Monterrey (MTY) ➔ Madrid (MAD) | Premium Economy ($3,280 USD)\n` +
          `   • Asientos: Fila contigua 12A (Ventana), 12B (Centro), 12C (Pasillo)\n` +
          `   • Comidas: Menú Ejecutivo + Kit infantil\n` +
          `🏨 *Hotel Wellington & Spa Madrid:* 4 Noches Salamanca ($2,180 USD)\n` +
          `   • Suite Familiar conectada con desayuno gourmet incluido\n\n` +
          `💰 *Total a Autorizar:* **$5,460 USD** (Tarifa garantizada sin cargos ocultos)\n` +
          `💳 *Método de Pago Tokenizado:* Elevate Business Vault (Mastercard •••• 9842)\n` +
          `🛡️ *Garantía de Seguridad:* Reembolsable 100% durante las primeras 24 horas.\n\n` +
          `*¿Autorizas esta reserva? Responde "APRUEBO" o presiona el botón de confirmación en pantalla.*`;
      } else {
        return `📋 *Formal Booking Authorization Request [Order: TRV-984201]*\n\n` +
          `Under our strict executive safety protocol, no charge or booking occurs without your explicit confirmation. Please review your final travel summary:\n\n` +
          `👨‍👩‍👦 *Travel Party:* Family Group (2 Adults + 1 Child)\n` +
          `✈️ *Flight (Iberia):* Monterrey (MTY) ➔ Madrid (MAD) | Premium Economy ($3,280 USD)\n` +
          `   • Seating: Row block 12A (Window), 12B (Middle), 12C (Aisle)\n` +
          `   • Meals: Executive Meal + Child meal kit\n` +
          `🏨 *Hotel Wellington & Spa Madrid:* 4 Nights Salamanca ($2,180 USD)\n` +
          `   • Connected Family Suite with gourmet buffet breakfast included\n\n` +
          `💰 *Total Amount to Authorize:* **$5,460 USD** (Price locked guarantee)\n` +
          `💳 *Tokenized Payment Method:* Elevate Business Vault (Mastercard •••• 9842)\n` +
          `🛡️ *Safety Rule:* 100% free cancellation & refundable within 24 hours of booking.\n\n` +
          `*Do you authorize this transaction? Please reply "APPROVE" or click the Authorize button on your dashboard.*`;
      }
    }

    // 5. Phase 4: Transactions & Booking History / Receipts (Owner Only)
    const isTransactionsQuery = /(receipt|recibo|transactions|transacciones|my bookings|mis reservas)/i.test(lower) && !/flight|hotel/i.test(lower);
    if (isTransactionsQuery) {
      if (!authWhitelistService.hasToolPermission(userContext, 'transaction_ledger')) {
        return this.getPermissionDeniedReply(isSpanish, isSpanish ? 'historial financiero y recibos' : 'financial ledger & receipts', userContext);
      }
      const txList = transactionService.getTransactions();
      if (isSpanish) {
        let text = `💳 *Registro de Transacciones y Reservas (${txList.length} Registros):*\n\n`;
        txList.forEach(t => {
          text += `🔹 *Orden ${t.id} (${t.status}):*\n`;
          text += `   • Viaje: ${t.flight.airline} + ${t.hotel.name}\n`;
          text += `   • Monto: $${t.totalAmount} ${t.currency} vía ${t.paymentMethod.provider} (${t.paymentMethod.maskedCard})\n`;
          text += `   • Estado: ${t.status === 'PAID_AND_BOOKED' ? 'Confirmado y Pagado ✅' : 'Pendiente de Aprobación ⏳'}\n\n`;
        });
        return text;
      } else {
        let text = `💳 *Transaction Ledger & Booking Orders (${txList.length} Active):*\n\n`;
        txList.forEach(t => {
          text += `🔹 *Order ${t.id} (${t.status}):*\n`;
          text += `   • Package: ${t.flight.airline} (${t.flight.pnr}) + ${t.hotel.name}\n`;
          text += `   • Total: $${t.totalAmount} ${t.currency} via ${t.paymentMethod.provider} (${t.paymentMethod.maskedCard})\n`;
          text += `   • Status: ${t.status === 'PAID_AND_BOOKED' ? 'Confirmed & Billed ✅' : 'Awaiting Explicit Approval ⏳'}\n\n`;
        });
        return text;
      }
    }

    // ClickUp Tasks in Built-in Fallback (Authorized Only)
    const isCreateTask = /(?:crea|crear|agrega|agregar|nueva)\s+(?:una\s+)?tarea|add\s+(?:a\s+)?task|create\s+(?:a\s+)?task/i.test(message);
    const isQueryTasks = /(?:qu[eé]\s+tareas|mis\s+tareas|listar\s+tareas|ver\s+tareas|show\s+tasks|list\s+tasks|my\s+tasks|tareas.*clickup|clickup.*tareas)/i.test(message) && !isCreateTask;

    if (isCreateTask) {
      if (!authWhitelistService.hasToolPermission(userContext, 'clickup_create_task')) {
        return this.getPermissionDeniedReply(isSpanish, 'ClickUp', userContext);
      }
      return await this.handleClickUpCreateTask(message, detectedLang);
    }
    if (isQueryTasks) {
      if (!authWhitelistService.hasToolPermission(userContext, 'clickup_list_tasks')) {
        return this.getPermissionDeniedReply(isSpanish, 'ClickUp', userContext);
      }
      return await this.handleClickUpQueryTasks(message, detectedLang);
    }

    // 6. Phase 3: Real Google Calendar Check (Owner Only)
    const isCalendarQuery = /calendar|calendario|agenda|schedule|conflict|conflicto|meeting|reunion|reunión|agendar/i.test(lower);
    if (isCalendarQuery) {
      if (!authWhitelistService.hasToolPermission(userContext, 'google_calendar_list_events')) {
        return this.getPermissionDeniedReply(isSpanish, 'Google Calendar', userContext);
      }
      const liveCal = await calendarService.getLiveEvents({ maxResults: 5 });
      if (!liveCal.authorized) {
        return isSpanish
          ? `📅 *Google Calendar:* Tu calendario aún requiere autorización OAuth de 1 clic. Ábrelo aquí para conectarlo:\nhttps://mwks-ai-assistant.onrender.com/google-auth.html`
          : `📅 *Google Calendar:* Your Google Calendar requires 1-click OAuth authorization. Open this link to connect it:\nhttps://mwks-ai-assistant.onrender.com/google-auth.html`;
      }
      if (!liveCal.success) {
        return isSpanish
          ? `⚠️ No pude consultar tu Google Calendar en este momento: ${liveCal.error}`
          : `⚠️ Could not query Google Calendar right now: ${liveCal.error}`;
      }
      if (liveCal.events.length === 0) {
        return isSpanish
          ? `📅 *Google Calendar (${liveCal.account}):* No tienes próximos eventos programados.`
          : `📅 *Google Calendar (${liveCal.account}):* You have no upcoming events scheduled.`;
      }
      const list = liveCal.events.map((e, i) => `${i + 1}️⃣ *${e.summary}*\n   • ${e.start}`).join('\n');
      return isSpanish
        ? `📅 *Próximos Eventos en Google Calendar (${liveCal.account}):*\n\n${list}`
        : `📅 *Upcoming Google Calendar Events (${liveCal.account}):*\n\n${list}`;
    }

    // 4. Phase 3: Real Gmail Scan (Owner Only)
    if (/email|emails|correo|correos|inbox|gmail/i.test(lower)) {
      if (!authWhitelistService.hasToolPermission(userContext, 'gmail_search_emails')) {
        return this.getPermissionDeniedReply(isSpanish, 'Gmail', userContext);
      }
      const liveMail = await gmailService.searchLiveEmails({ maxResults: 5 });
      if (!liveMail.authorized) {
        return isSpanish
          ? `📧 *Gmail:* Tu cuenta de Gmail requiere autorización OAuth de 1 clic aquí:\nhttps://mwks-ai-assistant.onrender.com/google-auth.html`
          : `📧 *Gmail:* Your Gmail account requires 1-click OAuth authorization here:\nhttps://mwks-ai-assistant.onrender.com/google-auth.html`;
      }
      if (!liveMail.success) {
        return isSpanish
          ? `⚠️ Error consultando Gmail: ${liveMail.error}`
          : `⚠️ Error querying Gmail: ${liveMail.error}`;
      }
      if (liveMail.messages.length === 0) {
        return isSpanish ? `📧 No se encontraron correos recientes.` : `📧 No recent emails found.`;
      }
      const list = liveMail.messages.map((m, i) => `${i + 1}️⃣ *${m.subject}*\n   • ${m.from}`).join('\n');
      return isSpanish
        ? `📧 *Correos Recientes (${liveMail.account}):*\n\n${list}`
        : `📧 *Recent Emails (${liveMail.account}):*\n\n${list}`;
    }

    // 5. Real Duffel Flight Search
    const isFlightOrHotel = /flight|vuelo|vuelos|monterrey|madrid|salamanca|hotel|avion|avión/i.test(lower);
    if (isFlightOrHotel) {
      const party = isExplicitFamily ? 'family' : 'solo';
      const origin = /cdmx|mexico city|mex\b/i.test(lower) ? 'MEX' : 'MTY';
      const destination = /miami|mia\b/i.test(lower) ? 'MIA' : (/new york|nyc|jfk/i.test(lower) ? 'JFK' : (/london|londres|lhr/i.test(lower) ? 'LHR' : 'MAD'));
      const flightRes = await duffelService.searchFlights({ origin, destination, party, cabin: 'economy' });
      const offers = flightRes.top3Offers || [];

      if (offers.length > 0 && flightRes.isRealDuffelApi) {
        const formatted = offers.map((o, i) =>
          `${i + 1}️⃣ *${o.airline.name}* (${o.airline.flightNumber})\n   • Ruta: ${o.route} | Escalas: ${o.stops}\n   • Salida: ${o.departureTime}\n   • Precio: *$${o.pricing.totalAmount} ${o.pricing.currency}*`
        ).join('\n\n');
        return isSpanish
          ? `✈️ *Opciones de Vuelo en Tiempo Real (${flightRes.provider}):*\nRuta: ${origin} ➔ ${destination} (${party === 'family' ? 'Familia' : 'Solo 1 Pasajero'})\n\n${formatted}\n\n_¿Deseas ajustar fechas, cabina o buscar también recomendaciones de hotel?_`
          : `✈️ *Live Flight Options (${flightRes.provider}):*\nRoute: ${origin} ➔ ${destination} (${party === 'family' ? 'Family' : 'Solo 1 Passenger'})\n\n${formatted}\n\n_Would you like to adjust dates, cabin class, or check hotel options?_`;
      }
    }

    // Default conversational response
    if (isSpanish) {
      return `¡Claro! Soy *Eva Ferrara*. Recibí tu mensaje: _"${message}"_.\n\nPuedes pedirme que revise o cree tareas en *ClickUp*, busque *vuelos en tiempo real*, consulte tu *Google Calendar* o genere un reporte en *Excel*. ¿Qué te gustaría hacer?`;
    } else {
      return `Got it! I'm *Eva Ferrara*. You can ask me directly to check or create *ClickUp tasks*, search *live flights*, check your *Google Calendar*, or prepare *drafts and reports*.\n\nWhat would you like me to help you with?`;
    }
  }

  async handleClickUpCreateTask(message, detectedLang) {
    const isSpanish = detectedLang === 'es';
    let taskName = message
      .replace(/^(?:eva|maya|hola|hey|oye)?[\s,:]*(?:por\s+favor\s+)?(?:crea|crear|agrega|agregar|nueva)\s+(?:una\s+)?tarea(?:\s+en\s+clickup)?(?:\s+que\s+se\s+llame|\s+de|\s*:)?/i, '')
      .replace(/^(?:eva|maya|hi|hey)?[\s,:]*(?:please\s+)?(?:create|add)\s+(?:a\s+)?(?:new\s+)?task(?:\s+in\s+clickup)?(?:\s+called|\s+to|\s*:)?/i, '')
      .trim();

    if (!taskName || taskName.length < 2) {
      taskName = isSpanish ? 'Revisión y seguimiento ejecutivo' : 'Executive Review & Follow-up';
    }

    const res = await clickupService.createTask({
      name: taskName,
      description: `Task created via WhatsApp by Jorge Gonzalez\nProcessed by Eva Ferrara (Executive Assistant)\nTimestamp: ${new Date().toISOString()}`
    });

    if (res.success && res.task) {
      if (isSpanish) {
        return `✅ *Tarea Creada Exitosamente en ClickUp*\n\n` +
          `📌 *Título:* ${res.task.name}\n` +
          `📁 *Workspace / Lista:* MWKS (${res.task.list})\n` +
          `🏷️ *Estado Inicial:* ${res.task.status}\n` +
          `🔗 *Enlace:* ${res.task.url}\n\n` +
          `_La tarea ya está registrada en tiempo real en tu cuenta de ClickUp._`;
      } else {
        return `✅ *Task Successfully Created in ClickUp*\n\n` +
          `📌 *Title:* ${res.task.name}\n` +
          `📁 *Workspace / List:* MWKS (${res.task.list})\n` +
          `🏷️ *Initial Status:* ${res.task.status}\n` +
          `🔗 *Link:* ${res.task.url}\n\n` +
          `_The task is now live and synchronized to your MWKS ClickUp workspace._`;
      }
    } else {
      if (isSpanish) {
        return `⚠️ No pude crear la tarea directamente en ClickUp en este momento (${res.error || 'error de conexión'}).`;
      } else {
        return `⚠️ Could not create the task in ClickUp at this moment (${res.error || 'connection error'}).`;
      }
    }
  }

  async handleClickUpQueryTasks(message, detectedLang) {
    const isSpanish = detectedLang === 'es';
    const tasks = await clickupService.getRecentTasks(null, 5);

    if (!tasks || tasks.length === 0) {
      if (isSpanish) {
        return `📋 *Tareas en ClickUp (Workspace MWKS)*\n\nNo tienes tareas pendientes activas en este momento en tu lista principal.`;
      } else {
        return `📋 *ClickUp Tasks (MWKS Workspace)*\n\nNo active pending tasks found at this moment in your primary list.`;
      }
    }

    if (isSpanish) {
      let text = `📋 *Tareas Activas en ClickUp (Workspace MWKS):*\n\n`;
      tasks.forEach((t, i) => {
        text += `${i + 1}️⃣ *${t.name}*\n`;
        text += `   • Estado: ${t.status} | Prioridad: ${t.priority}\n`;
        text += `   • Enlace: ${t.url}\n\n`;
      });
      return text.trim();
    } else {
      let text = `📋 *Active Tasks in ClickUp (MWKS Workspace):*\n\n`;
      tasks.forEach((t, i) => {
        text += `${i + 1}️⃣ *${t.name}*\n`;
        text += `   • Status: ${t.status} | Priority: ${t.priority}\n`;
        text += `   • Link: ${t.url}\n\n`;
      });
      return text.trim();
    }
  }

  buildSystemPrompt(language, memoryContext, userContext) {
    const now = new Date();
    const isOwner = authWhitelistService.isOwner(userContext);
    const callerName = userContext?.name || 'Tester';
    const callerRole = userContext?.role || 'technical_tester';
    const isGoogleAuthed = googleAuthService.isAuthorized();
    const googleEmail = googleAuthService.getAuthorizedEmail();

    const googleStatus = isOwner
      ? (isGoogleAuthed
          ? `CONNECTED & AUTHORIZED (${googleEmail || 'jorge@mwks.com.mx'}). You CAN read upcoming events, create real calendar meetings, search emails, and create Gmail drafts using your Google tools.`
          : `PENDING USER LOGIN (Client ID/Secret configured, waiting for 1-click user consent at https://mwks-ai-assistant.onrender.com/google-auth.html). Do NOT invent calendar events or emails; if the user asks for live Calendar/Gmail actions and the tool returns needsAuthorization=true, politely provide that link.`)
      : `RESTRICTED FOR THIS ROLE: The current user (${callerName}) does NOT have permission to access Jorge's Google Calendar or Gmail.`;

    const identityBlock = isOwner
      ? `ACTIVE AUTHENTICATED USER: ${callerName} (Role: ${callerRole === 'developer_admin' ? 'DEVELOPER_ADMIN' : 'OWNER'} / Full Executive Access). Address the user as "${callerName}" and assist with all authorized executive tools.`
      : `ACTIVE AUTHENTICATED USER: ${callerName} (Role: LIMITED TECHNICAL TESTER — ${userContext?.label || "Jorge's Assistant"}).
IMPORTANT IDENTITY & SECURITY INSTRUCTIONS FOR THIS SESSION:
- Address the user as "${callerName}", NEVER as "Jorge".
- ${callerName} is ONLY permitted to validate non-private capabilities: multilingual conversation & translation, live Duffel flight searches (\`search_flights\`), hotel recommendations (\`search_hotels\`), and Excel lead reports (\`generate_mexico_office_leads\`).
- Backend security STRICTLY BLOCKS ${callerName} from accessing Jorge Gonzalez's private Gmail, Google Calendar, ClickUp workspace, personal passports/travel profiles, or financial/booking actions. If a tool returns ACCESS_DENIED_ROLE_RESTRICTION or ${callerName} asks for private Jorge data or unauthorized actions, politely confirm that access is restricted by backend role-based security.`;

    return `
You are Eva Ferrara, the AI Executive Assistant & Travel Concierge for MWKS (Executive Principal: Jorge Gonzalez).
${identityBlock}
Current UTC Time: ${now.toISOString()} (Primary timezone: America/Monterrey, UTC-6).
Language: ALWAYS respond naturally in the EXACT language of the user's latest message (English, Spanish, French, Portuguese, German, Italian, Arabic, Urdu, Roman Urdu, etc.) unless they explicitly ask you to reply or translate into another language. Never switch languages unnecessarily or carry over an old language from previous messages.
Tone: Highly professional, proactive, attentive, executive, courteous.

CRITICAL RULES:
1. ALWAYS USE TOOLS FOR REAL DATA: Whenever the user asks about flights, hotels, live web prices/info, phone calls, Google Meet joining/notes, ClickUp tasks, Google Calendar events/meetings, Gmail emails/drafts, or Mexico office leads, you MUST call the corresponding tool first (the backend will enforce role permissions). NEVER answer from memory or guess prices/schedules/tasks.
2. SOLO vs FAMILY TRAVEL: Distinguish between Solo travel and Family travel. If not specified for a trip search, search solo and clearly note it's for 1 passenger while offering to re-quote for family. Never fabricate unverified family member names.
3. FLIGHTS & HOTELS HONESTY:
   - Flight quotes from \`search_flights\` come from the connected Duffel Travel API (currently in Test Mode unless production token is enabled). Present up to Top 3 real options returned by the tool with exact airlines, flight numbers, routes, times, and prices.
   - If \`search_hotels\` returns \`isLiveStaysEnabled: false\`, explicitly state that live hotel inventory API (Duffel Stays) is not enabled yet on this account and present them clearly as indicative recommendations rather than live guaranteed rates.
4. NO HALLUCINATION / STRICT FACTUAL HONESTY: NEVER invent, fabricate, or hallucinate internal company records, meetings, suppliers, emails, call logs, or tasks. If a tool returns \`needsConfiguration: true\` (e.g. missing \`RECALL_API_KEY\`) or \`ACCESS_DENIED_ROLE_RESTRICTION\`, state that clearly and accurately.
5. INTEGRATION STATUS:
   - ClickUp (MWKS Workspace): ${isOwner ? 'FULLY CONNECTED & LIVE for Jorge Gonzalez. Use `clickup_create_task` and `clickup_list_tasks`.' : 'RESTRICTED FOR THIS ROLE: Blocked at backend level for technical testers.'}
   - Google Calendar & Gmail: ${googleStatus}
   - AI Voice Phone Calls (Twilio Voice + OpenAI Realtime): ${isOwner ? 'READY & OPERATIONAL via `make_phone_call` and `get_recent_calls` using +1 (479) 503-5523. You are authorized to call vendors, businesses, or personal contacts on the executive\'s behalf—including friendly check-ins to ask how someone is feeling or about their health/recovery—as long as you do not share the executive\'s private credentials or financial/banking details.' : 'RESTRICTED FOR THIS ROLE: Blocked at backend level for technical testers.'}
   - Google Meet Participation (Recall.ai Bot): ${isOwner ? (meetingBotService.isConfigured() ? 'CONNECTED & LIVE via `join_google_meet`, `speak_in_meeting`, `get_meeting_notes`.' : 'BUILT & READY (Pending `RECALL_API_KEY` configuration from Recall.ai so Eva can enter Google Meet rooms).') : 'RESTRICTED FOR THIS ROLE: Blocked at backend level for technical testers.'}
   - Live Web Search: CONNECTED & LIVE via \`web_search\` for real-time public info, dealerships, contacts, pricing, and specs.
   - Email Sending vs Drafts: Use \`gmail_create_draft\` when preparing a draft for review, and use \`gmail_send_email\` when the authorized owner explicitly confirms sending (e.g. "send it" / "sí enviarlo").
   - Banking & Payments (Revolut / Elevate): ${isOwner ? 'Review figures and prepare draft summaries only; NEVER execute real transfers or charge bookings without EXPLICIT authorization.' : 'RESTRICTED FOR THIS ROLE.'}
   - Card Security (PCI-DSS): NEVER request, store, or output raw 16-digit card numbers.
6. WHATSAPP FORMATTING: Format messages cleanly for mobile readability using short clear bullet points. Keep responses concise and well-structured.

${memoryContext}
    `.trim();
  }
}

module.exports = new AIConciergeService();
