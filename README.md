# YTCrawl – YouTube Channel Search Tool

A self-hosted YouTube channel discovery tool that runs on Google Cloud Run.

## Features

- Keyword search across YouTube channels
- Filters: subscriber count, video count, country, language, category
- Automatic API key rotation when quota is exhausted
- Email extraction from channel descriptions
- CSV export
- Pagination
- Dark UI

---

## Project Structure

```
YTCrawl/
├── src/
│   ├── server.js          # Express server + API routes
│   ├── youtubeService.js  # YouTube API calls, key rotation, email parsing
│   └── public/
│       └── index.html     # Single-page frontend
├── Dockerfile
├── .dockerignore
├── .gitignore
├── package.json
└── README.md
```

---

## Environment Variables

| Variable | Description |
|---|---|
| `YOUTUBE_API_KEY_1` | First YouTube Data API v3 key |
| `YOUTUBE_API_KEY_2` | Second key (optional) |
| `YOUTUBE_API_KEY_N` | Nth key (optional) |
| `PORT` | Port to listen on (Cloud Run sets this automatically) |

You can add as many numbered keys as you like. When key N exhausts its daily quota the service transparently switches to key N+1.

> **Never hardcode API keys.** Always pass them as environment variables.

---

## Local Development

```bash
# Install dependencies
npm install

# Set your API key(s) in a local .env file (never commit this file)
echo "YOUTUBE_API_KEY_1=YOUR_KEY_HERE" > .env

# Run with Node (you will need to source the .env yourself or use dotenv)
YOUTUBE_API_KEY_1=YOUR_KEY node src/server.js

# Or install nodemon for auto-reload
npm run dev
```

Then open [http://localhost:8080](http://localhost:8080).

---

## Deployment on Google Cloud Run

### 1. Prerequisites

- A Google Cloud project with billing enabled
- [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) installed
- Docker installed locally (or use Cloud Build – see step 4b)
- YouTube Data API v3 enabled in your project:
  `https://console.developers.google.com/apis/api/youtube.googleapis.com`

### 2. Authenticate

```bash
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
```

### 3. Enable required APIs

```bash
gcloud services enable run.googleapis.com containerregistry.googleapis.com
```

### 4a. Build and push with Docker (local)

```bash
# Set your project ID
export PROJECT_ID=$(gcloud config get-value project)

# Build the image
docker build -t gcr.io/$PROJECT_ID/ytcrawl:latest .

# Authenticate Docker to Google Container Registry
gcloud auth configure-docker

# Push the image
docker push gcr.io/$PROJECT_ID/ytcrawl:latest
```

### 4b. Build with Cloud Build (no local Docker required)

```bash
export PROJECT_ID=$(gcloud config get-value project)
gcloud builds submit --tag gcr.io/$PROJECT_ID/ytcrawl:latest .
```

### 5. Deploy to Cloud Run

Replace the placeholder values with your real API keys:

```bash
gcloud run deploy ytcrawl \
  --image gcr.io/$PROJECT_ID/ytcrawl:latest \
  --platform managed \
  --region us-central1 \
  --allow-unauthenticated \
  --port 8080 \
  --memory 256Mi \
  --cpu 1 \
  --min-instances 0 \
  --max-instances 5 \
  --set-env-vars "YOUTUBE_API_KEY_1=YOUR_KEY_1,YOUTUBE_API_KEY_2=YOUR_KEY_2"
```

> Use `--set-env-vars` to pass API keys. Do **not** bake them into the image.

Cloud Run will print the service URL when the deployment is complete, e.g.:
```
Service URL: https://ytcrawl-xxxxxxxx-uc.a.run.app
```

### 6. Verify the deployment

```bash
# Check the service status
gcloud run services describe ytcrawl --region us-central1

# Stream logs
gcloud run services logs read ytcrawl --region us-central1 --tail 50
```

---

## Updating the deployment

Rebuild and push a new image, then redeploy:

```bash
export PROJECT_ID=$(gcloud config get-value project)
gcloud builds submit --tag gcr.io/$PROJECT_ID/ytcrawl:latest .
gcloud run deploy ytcrawl \
  --image gcr.io/$PROJECT_ID/ytcrawl:latest \
  --region us-central1
```

---

## API Endpoint Reference

### `POST /api/search`

Search for YouTube channels.

**Request body (JSON):**

```json
{
  "query": "tech reviews",
  "minSubscribers": 1000,
  "maxSubscribers": 500000,
  "minVideoCount": 10,
  "country": "US",
  "language": "en",
  "categoryId": "28",
  "maxResults": 20,
  "pageToken": ""
}
```

All fields except `query` are optional.

**Response:**

```json
{
  "channels": [
    {
      "id": "UC...",
      "name": "Channel Name",
      "subscriberCount": 125000,
      "videoCount": 340,
      "country": "US",
      "language": "en",
      "categoryId": "28",
      "categoryName": "Science & Technology",
      "thumbnailUrl": "https://...",
      "emails": ["contact@example.com"],
      "channelUrl": "https://www.youtube.com/channel/UC...",
      "publishedAt": "2015-04-12T00:00:00Z"
    }
  ],
  "nextPageToken": "CAUQAA",
  "totalResults": 1000000
}
```

### `GET /api/keys`

Returns quota status for each API key (last 6 characters only – no full key exposed).

```json
{
  "keys": [
    { "keySuffix": "…xyzabc", "requestCount": 12, "quotaExhausted": false, "exhaustedAt": null },
    { "keySuffix": "…def456", "requestCount": 0,  "quotaExhausted": true,  "exhaustedAt": "2024-01-15T14:32:10.000Z" }
  ]
}
```

---

## YouTube API Quota Notes

The YouTube Data API v3 has a default quota of **10,000 units per day per API key** (free tier). Each search costs ~101 units (100 for `search.list` + 1 for `channels.list`), so you get roughly 99 searches per key per day.

To increase limits:
1. Apply for a quota increase in [Google Cloud Console](https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas)
2. Or add more API keys (`YOUTUBE_API_KEY_2`, `YOUTUBE_API_KEY_3`, …) for automatic rotation

---

## License

MIT
