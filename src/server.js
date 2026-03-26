const express = require('express');
const path = require('path');
const { searchChannels, getKeyStats } = require('./youtubeService');

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// -------------------------------------------------------------------
// POST /api/search
// Body: {
//   query: string,          required
//   minSubscribers: number, optional (default 0)
//   maxSubscribers: number, optional (default unlimited)
//   country: string,        optional (ISO 3166-1 alpha-2, e.g. "US")
//   language: string,       optional (BCP-47, e.g. "en")
//   categoryId: string,     optional (YouTube category ID, e.g. "28")
//   minVideoCount: number,  optional (default 0)
//   pageToken: string,      optional (for pagination)
//   maxResults: number,     optional (1-50, default 20)
// }
// -------------------------------------------------------------------
app.post('/api/search', async (req, res) => {
  const {
    query,
    minSubscribers,
    maxSubscribers,
    country,
    language,
    categoryId,
    minVideoCount,
    pageToken,
    maxResults,
  } = req.body;

  if (!query || typeof query !== 'string' || query.trim() === '') {
    return res.status(400).json({ error: 'query is required and must be a non-empty string.' });
  }

  try {
    const result = await searchChannels({
      query: query.trim(),
      minSubscribers: Number(minSubscribers) || 0,
      maxSubscribers: maxSubscribers != null ? Number(maxSubscribers) : Infinity,
      country: country || '',
      language: language || '',
      categoryId: categoryId || '',
      minVideoCount: Number(minVideoCount) || 0,
      pageToken: pageToken || '',
      maxResults: Number(maxResults) || 20,
    });

    res.json(result);
  } catch (err) {
    console.error('[YTCrawl] Search error:', err.message);
    const statusCode = err.message.includes('quota') ? 429 : 500;
    res.status(statusCode).json({ error: err.message });
  }
});

// GET /api/keys  – returns quota status per key (no sensitive data exposed)
app.get('/api/keys', (_req, res) => {
  res.json({ keys: getKeyStats() });
});

// Serve the SPA for any unmatched route
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[YTCrawl] Server listening on port ${PORT}`);
});
