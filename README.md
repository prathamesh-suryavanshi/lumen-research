# Lumen Research

Lumen is a JavaScript research notebook that turns PDFs, plain text, websites, YouTube captions, and transcript files into searchable evidence. Ask a question and click its numbered citations to inspect the passages behind the answer.

## Quick start

Install Node.js 24+, Poppler, curl, and yt-dlp. Node ships with the SQLite driver used by Lumen. macOS users with Homebrew can run `brew install node poppler yt-dlp`. Then:

```sh
cp .env.example .env
npm start
```

Open [Lumen on localhost](http://127.0.0.1:3000). Choose **Try a sample notebook**, wait for three ready sources, and ask “How does retrieval work?” The sample runs without an API key. Add an OpenAI API key to `.env` and restart for model-generated answers and semantic embeddings. Re-index earlier sources to add embeddings from the configured model.

| Variable | Default | Purpose |
| --- | --- | --- |
| PORT | 3000 | HTTP port |
| HOST | 127.0.0.1 | Bind address |
| DATA_DIR | data | Persistent SQLite directory |
| SECURE_COOKIE | 0 | Set to 1 behind HTTPS |
| OPENAI_API_KEY | unset | Enables model-generated answers and semantic embeddings |
| OPENAI_CHAT_MODEL | gpt-4.1-mini | Generation model |
| OPENAI_EMBEDDING_MODEL | text-embedding-3-small | Semantic embedding model |

## What to try

- Create, rename, and delete notebooks. Select **＋** to upload up to 10 MB per file, paste text, or import a public link.
- Upload a text-layer PDF to get page links. Upload VTT/SRT for timestamped passages, optionally paired with a YouTube URL.
- Import a public YouTube video or playlist. Playlist import takes the first 12 accessible entries. Caption retrieval depends on English captions and YouTube availability. Use a VTT upload if caption download fails.
- Build a learning roadmap from ready video sources using a topic and preferences. Generate an audio overview and use **Play audio** to hear it. The two voices depend on installed browser voices.
- Re-index a source after updating a website or changing embedding configuration, or remove it to exclude it from retrieval.

## Architecture and retrieval

```mermaid
flowchart LR
  UI[JavaScript browser UI] --> API[Node HTTP API]
  API --> Q[Indexing queue]
  Q --> E[Source extraction]
  E --> C[Chunks with page, offset or timestamp]
  C --> V[Embeddings]
  V --> DB[(SQLite vector store)]
  API --> R[Notebook-filtered retrieval]
  DB --> R
  R --> A[Cited paragraphs or excerpts]
  A --> UI
```

The indexing queue handles two jobs at a time. PDF chunks stay on their original page. Transcript chunks group adjacent caption cues under the first timestamp. Long prose is cut near sentence or word boundaries with overlap. Re-indexing replaces chunks transactionally. A source switches to Ready only when the new vectors have been committed. Interrupted jobs can be restarted with Re-index.

SQLite stores originals, source metadata and vectors. Retrieval first filters by notebook and ready status, then scores eligible chunks by semantic cosine similarity when available, local vector similarity, and keyword overlap. Top chunks are capped per source. The backend sends the numbered source map before streaming answer paragraphs over NDJSON. It checks that each published model paragraph ends with valid citation IDs. These checks validate attribution format. The viewer exposes the actual evidence so readers can check whether it supports the claim.

Without a key, the app uses feature-hashed lexical vectors and returns matching excerpts. This mode does not synthesize an answer, a personalized roadmap, or a podcast dialogue. Chats are kept in the current browser tab. Notebook ownership uses a browser cookie and persists across the same browser's sessions. Deleting the cookie loses access. The public deployment is appropriate for a demo. An organizational rollout would require authentication, usage controls, storage quotas and a durable indexing worker.

Website extraction reads public server-rendered HTML with size limits and redirect validation. Script-rendered pages, paywalls, private pages, and scanned PDFs require a readable export or OCR. If a model key is configured, source chunks and questions are sent to OpenAI.

## Validation and deployment

Run `npm test` to check source coordinates, notebook isolation, citation streaming, abstention, re-indexing, and deletion.

```sh
docker build -t lumen-research .
docker run --rm -p 3000:3000 -v lumen-data:/app/data --env-file .env -e HOST=0.0.0.0 -e DATA_DIR=/app/data lumen-research
```

For Docker, keep `HOST=0.0.0.0` and `DATA_DIR=/app/data` in the container. On Render, create a Blueprint from this repository and set `OPENAI_API_KEY` as a secret. The included `render.yaml` requests a paid service plan with a persistent disk. You can also deploy the Docker image on a Node-capable host with a writable volume at `/app/data`.

See [demo walkthrough](DEMO.md) for the example query and a short architecture walkthrough.

Watch the [captioned demo video](demo.webm) or open the [workspace mockup](mockup.png).
