const axios = require('axios');

// -------------------------------------------------------------------
// API key pool – loaded once at startup from environment variables.
// Supports any number of keys:  YOUTUBE_API_KEY_1, YOUTUBE_API_KEY_2 …
// Falls back to a single YOUTUBE_API_KEY if the numbered ones are absent.
// -------------------------------------------------------------------
function loadApiKeys() {
  const keys = [];
  let i = 1;
  while (process.env[`YOUTUBE_API_KEY_${i}`]) {
    keys.push(process.env[`YOUTUBE_API_KEY_${i}`]);
    i++;
  }
  if (keys.length === 0 && process.env.YOUTUBE_API_KEY) {
    keys.push(process.env.YOUTUBE_API_KEY);
  }
  if (keys.length === 0) {
    console.warn('[YTCrawl] WARNING: No YouTube API keys found in environment variables.');
  }
  return keys;
}

const API_KEYS = loadApiKeys();

// Per-key state tracked in memory (resets when the container restarts,
// which is fine – Cloud Run containers are ephemeral per day anyway).
const keyState = API_KEYS.map((key) => ({
  key,
  quotaExhausted: false,
  requestCount: 0,
  exhaustedAt: null,
}));

// Rotate to the next non-exhausted key; throws when all are exhausted.
function getActiveKey() {
  const available = keyState.filter((k) => !k.quotaExhausted);
  if (available.length === 0) {
    throw new Error('All YouTube API keys have exhausted their daily quota. Try again tomorrow.');
  }
  // Round-robin across available keys
  available[0].requestCount += 1;
  return available[0];
}

function markKeyExhausted(keyEntry) {
  keyEntry.quotaExhausted = true;
  keyEntry.exhaustedAt = new Date().toISOString();
  console.warn(`[YTCrawl] API key ending in …${keyEntry.key.slice(-6)} exhausted – switching to next key.`);
}

// -------------------------------------------------------------------
// Email extraction
// -------------------------------------------------------------------
function extractEmails(text) {
  if (!text) return [];
  const emailRegex = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const matches = text.match(emailRegex) || [];
  const filtered = [...new Set(matches)].filter(
    (e) => !e.includes('example.com') && !e.includes('yourdomain')
  );
  return filtered;
}

function extractTwitter(text) {
  if (!text) return null;
  const match = text.match(
    /(?:https?:\/\/)?(?:www\.)?(?:twitter\.com|x\.com)\/([a-zA-Z0-9_]{1,50})(?:[\/\s?#]|$)/i
  );
  if (!match) return null;
  const username = match[1];
  if (['intent', 'share', 'home', 'search', 'hashtag', 'i'].includes(username.toLowerCase())) return null;
  return `https://x.com/${username}`;
}

function extractLinkedIn(text) {
  if (!text) return null;
  const match = text.match(
    /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/(in|company|pub)\/([a-zA-Z0-9_\-\.%]+)/i
  );
  if (!match) return null;
  return `https://www.linkedin.com/${match[1]}/${match[2]}`;
}

// -------------------------------------------------------------------
// Category mapping  (YouTube video category IDs → human-readable names)
// Used to filter channels by their most-used video category.
// -------------------------------------------------------------------
const CATEGORY_MAP = {
  '1': 'Film & Animation',
  '2': 'Autos & Vehicles',
  '10': 'Music',
  '15': 'Pets & Animals',
  '17': 'Sports',
  '19': 'Travel & Events',
  '20': 'Gaming',
  '22': 'People & Blogs',
  '23': 'Comedy',
  '24': 'Entertainment',
  '25': 'News & Politics',
  '26': 'Howto & Style',
  '27': 'Education',
  '28': 'Science & Technology',
  '29': 'Nonprofits & Activism',
};

// -------------------------------------------------------------------
// Core search function
// Searches videos by keyword, extracts unique channels from results.
// This gives 10-20x more results than channel search since YouTube's
// video index is much deeper than its channel index.
// -------------------------------------------------------------------
async function searchChannels(params) {
  const {
    query,
    minSubscribers = 0,
    maxSubscribers = Infinity,
    country = '',
    language = '',
    categoryId = '',
    minVideoCount = 0,
    pageToken = '',
    seenChannelIds = [],
  } = params;

  // Step 1 – Search videos by keyword (video search is far deeper than channel search)
  const searchParams = {
    part: 'snippet',
    type: 'video',
    q: query,
    maxResults: 50,
    ...(pageToken && { pageToken }),
    ...(language && { relevanceLanguage: language }),
    ...(country && { regionCode: country }),
    ...(categoryId && { videoCategoryId: categoryId }),
  };

  let keyEntry;
  let searchData;

  for (let attempt = 0; attempt < API_KEYS.length + 1; attempt++) {
    try {
      keyEntry = getActiveKey();
      const searchResp = await axios.get('https://www.googleapis.com/youtube/v3/search', {
        params: { ...searchParams, key: keyEntry.key },
        timeout: 10000,
      });
      searchData = searchResp.data;
      break;
    } catch (err) {
      if (isQuotaError(err)) { markKeyExhausted(keyEntry); continue; }
      throw formatApiError(err);
    }
  }

  if (!searchData) throw new Error('All API keys exhausted during search request.');

  // Extract unique channel IDs from video results, skipping already-seen ones
  const seenSet = new Set(seenChannelIds);
  const channelIds = [...new Set(
    (searchData.items || [])
      .map((item) => item.snippet?.channelId)
      .filter((id) => id && !seenSet.has(id))
  )];

  if (channelIds.length === 0) {
    return { channels: [], nextPageToken: searchData.nextPageToken || null, totalResults: 0 };
  }

  // Step 2 – Fetch full channel details for all unique channel IDs
  let channelsData;
  for (let attempt = 0; attempt < API_KEYS.length + 1; attempt++) {
    try {
      keyEntry = getActiveKey();
      const channelsResp = await axios.get('https://www.googleapis.com/youtube/v3/channels', {
        params: {
          part: 'snippet,statistics,brandingSettings',
          id: channelIds.join(','),
          key: keyEntry.key,
        },
        timeout: 10000,
      });
      channelsData = channelsResp.data;
      break;
    } catch (err) {
      if (isQuotaError(err)) { markKeyExhausted(keyEntry); continue; }
      throw formatApiError(err);
    }
  }

  if (!channelsData) throw new Error('All API keys exhausted during channel details request.');

  // Step 3 – Map, enrich, and filter channels
  const channels = (channelsData.items || [])
    .map((ch) => {
      const stats = ch.statistics || {};
      const snippet = ch.snippet || {};
      const branding = ch.brandingSettings?.channel || {};
      const description = snippet.description || '';

      return {
        id: ch.id,
        name: snippet.title || '',
        description,
        subscriberCount: parseInt(stats.subscriberCount || '0', 10),
        videoCount: parseInt(stats.videoCount || '0', 10),
        country: snippet.country || branding.country || '',
        language: snippet.defaultLanguage || branding.defaultLanguage || '',
        categoryId: categoryId || '',
        categoryName: CATEGORY_MAP[categoryId] || '',
        thumbnailUrl: snippet.thumbnails?.default?.url || '',
        emails: extractEmails(description),
        twitter: extractTwitter(description),
        linkedin: extractLinkedIn(description),
        channelUrl: `https://www.youtube.com/channel/${ch.id}`,
        publishedAt: snippet.publishedAt || '',
      };
    })
    .filter((ch) => {
      if (ch.subscriberCount < minSubscribers) return false;
      if (maxSubscribers !== Infinity && ch.subscriberCount > maxSubscribers) return false;
      if (ch.videoCount < minVideoCount) return false;
      if (country && ch.country && ch.country.toUpperCase() !== country.toUpperCase()) return false;
      return true;
    });

  return {
    channels,
    nextPageToken: searchData.nextPageToken || null,
    totalResults: searchData.pageInfo?.totalResults || 0,
  };
}

function isQuotaError(err) {
  const status = err.response?.status;
  const reason = err.response?.data?.error?.errors?.[0]?.reason;
  return status === 403 && (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded');
}

function formatApiError(err) {
  if (err.response?.data?.error?.message) {
    return new Error(`YouTube API error: ${err.response.data.error.message}`);
  }
  return err;
}

function getKeyStats() {
  return keyState.map((k) => ({
    keySuffix: `…${k.key.slice(-6)}`,
    requestCount: k.requestCount,
    quotaExhausted: k.quotaExhausted,
    exhaustedAt: k.exhaustedAt,
  }));
}

module.exports = { searchChannels, getKeyStats, CATEGORY_MAP };
