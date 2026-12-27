/**
 * Live Web Search Service
 * Uses Tavily / Serper when configured, with Wikipedia REST fallback for entity & spec lookups.
 */
class WebSearchService {
  async search(query, maxResults = 5) {
    if (!query || typeof query !== 'string') {
      return { success: false, error: 'Search query is required.' };
    }

    // 1. Live Tavily Web Search (if configured)
    if (process.env.TAVILY_API_KEY) {
      try {
        const res = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: process.env.TAVILY_API_KEY,
            query,
            max_results: maxResults
          })
        });
        if (res.ok) {
          const data = await res.json();
          const results = (data.results || []).map(r => ({
            title: r.title,
            url: r.url,
            snippet: r.content
          }));
          return { success: true, provider: 'Tavily Live Web', query, count: results.length, results };
        }
      } catch (err) {
        console.warn('[WebSearch] Tavily error:', err.message);
      }
    }

    // 2. Live Serper Google Search (if configured)
    if (process.env.SERPER_API_KEY) {
      try {
        const res = await fetch('https://google.serper.dev/search', {
          method: 'POST',
          headers: {
            'X-API-KEY': process.env.SERPER_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ q: query, num: maxResults })
        });
        if (res.ok) {
          const data = await res.json();
          const results = (data.organic || []).slice(0, maxResults).map(r => ({
            title: r.title,
            url: r.link,
            snippet: r.snippet
          }));
          return { success: true, provider: 'Serper Google Search', query, count: results.length, results };
        }
      } catch (err) {
        console.warn('[WebSearch] Serper error:', err.message);
      }
    }

    // 3. Wikipedia API fallback for public entities & specifications
    const results = [];
    for (const lang of ['es', 'en']) {
      try {
        const res = await fetch(
          `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json`,
          { headers: { 'User-Agent': 'EvaFerraraAssistant/1.0' } }
        );
        if (res.ok) {
          const data = await res.json();
          const clean = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
          for (const item of (data.query?.search || [])) {
            results.push({
              title: item.title,
              url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/\s+/g, '_'))}`,
              snippet: clean(item.snippet)
            });
          }
          if (results.length > 0) break;
        }
      } catch (_) {}
    }

    return {
      success: results.length > 0,
      provider: results.length > 0 ? 'Wikipedia Reference' : 'None',
      needsLiveSearchKey: !process.env.TAVILY_API_KEY && !process.env.SERPER_API_KEY,
      query,
      count: results.length,
      results: results.slice(0, maxResults),
      note: !process.env.TAVILY_API_KEY && !process.env.SERPER_API_KEY
        ? 'Real-time web pricing search requires TAVILY_API_KEY or SERPER_API_KEY; only encyclopedic summary info is available.'
        : undefined
    };
  }
}

module.exports = new WebSearchService();
