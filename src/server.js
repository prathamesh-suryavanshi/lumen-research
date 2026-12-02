import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { get, all, run, transaction } from './store.js';
import { extract, httpUrl, videoId, playlist } from './extract.js';
import { chunks, embed, retrieve, answer, mode, vectorSpace } from './rag.js';

const assets = {'/':['index.html','text/html'], '/app.js':['app.js','text/javascript'], '/style.css':['style.css','text/css']};
const sourceList = 'SELECT id,title,kind,url,status,error,created,(SELECT count(*) FROM chunks WHERE source_id=sources.id) AS chunks FROM sources';
const kinds = ['pdf','text','website','youtube','transcript'];
const maxFile = 10 * 1024 * 1024;
const queue = [];
const querying = new Set();
let active = 0;
const fail = (status, message) => Object.assign(new Error(message),{status});
const sample = [
  ['How retrieval works','text', 'Retrieval-augmented generation (RAG) combines information retrieval with language generation. First, a document is split into chunks. Each chunk is embedded as a vector and stored with its source metadata. At query time, the system ranks chunks by similarity to the question and passes the best passages to a language model.'],
  ['Citation guidelines','text','A citation links a claim to the evidence that supports it. Store document identifiers and position information alongside each chunk. PDF citations use a page number, while transcript citations use the timestamp of the first caption in the excerpt. If there is insufficient evidence, the assistant should say so.'],
  ['Research workshop','transcript','WEBVTT\n\n00:00:14.000 --> 00:00:20.000\nCompare retrieval results against questions with known answers.\n\n00:00:20.000 --> 00:00:27.000\nMeasure whether the correct source appears among the top results before changing the generation prompt.']
];

function visitor(req,res) {
  const cookie = /(?:^|;\s*)lumen=([0-9a-f-]{36})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  if (cookie && get('SELECT id FROM visitors WHERE id=?',cookie)) return cookie;
  const id = randomUUID();
  run('INSERT INTO visitors VALUES(?)',id);
  res.setHeader('Set-Cookie','lumen=' + id + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000' + (process.env.SECURE_COOKIE==='1' ? '; Secure' : ''));
  return id;
}

function json(res, data, status = 200) {
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify(data));
}

async function body(req, limit = 16000) {
  const pieces = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    if (size <= limit) pieces.push(piece);
  }
  if (size > limit) throw fail(413,'This upload is too large.');
  try {
    const value = JSON.parse(Buffer.concat(pieces).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw fail(400,'Expected a JSON object.'); }
}

function putSource(notebook, title, kind, url, payload) {
  const id = randomUUID();
  run('INSERT INTO sources VALUES(?,?,?,?,?,?,?,NULL,?)',id,notebook,title,kind,url,payload,'indexing',Date.now());
  queue.push(id);
  setImmediate(drain);
  return id;
}

function drain() {
  while (active < 2 && queue.length) {
    active++;
    index(queue.shift()).finally(() => { active--; drain(); });
  }
}

async function index(id) {
  const source = get('SELECT * FROM sources WHERE id=?',id);
  if (!source) return;
  try {
    const parts = chunks(await extract(source));
    if (!parts.length) throw new Error('No readable text was found. Scanned PDFs need OCR before upload.');
    const vectors = await embed(parts.map(part => part.text));
    if (!get('SELECT id FROM sources WHERE id=?',id)) return;
    transaction(() => {
      run('DELETE FROM chunks WHERE source_id=?',id);
      parts.forEach((part,i) => run('INSERT INTO chunks(source_id,ord,text,page,seconds,offset,vector,space) VALUES(?,?,?,?,?,?,?,?)',
        id,i,part.text,part.page ?? null,part.seconds ?? null,part.offset ?? null,JSON.stringify(vectors[i]),vectorSpace()));
      run("UPDATE sources SET status='ready',error=NULL WHERE id=?",id);
    });
  } catch (error) {
    const message = error.cmd ? 'The source could not be read. Check the link or file and try again.' : error.message;
    run("UPDATE sources SET status='failed',error=? WHERE id=?",message.slice(0,300),id);
  }
}

async function api(req,res,path) {
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') throw fail(403,'Cross-site request rejected.');
  const owner = visitor(req,res);
  const method = req.method;
  if (path === '/api/notebooks' && method === 'GET') return json(res,{mode:mode(),notebooks:all(
    'SELECT id,title,(SELECT count(*) FROM sources WHERE notebook=notebooks.id) AS sources FROM notebooks WHERE owner=? ORDER BY created',owner)});
  if (path === '/api/notebooks' && method === 'POST') {
    const data = await body(req);
    const title = typeof data.title === 'string' && data.title.trim().slice(0,100);
    if (!title) throw fail(400,'Enter a notebook name.');
    if (get('SELECT count(*) AS n FROM notebooks WHERE owner=?',owner).n >= 30) throw fail(409,'Notebook limit reached.');
    const id = randomUUID();
    run('INSERT INTO notebooks VALUES(?,?,?,?)',id,owner,title,Date.now());
    if (data.sample) for (const [name,kind,text] of sample) putSource(id,name,kind,null,Buffer.from(text));
    return json(res,{id,title},201);
  }
  const route = /^\/api\/notebooks\/([a-f0-9-]{36})(?:\/(sources|ask)(?:\/([a-f0-9-]{36})(?:\/(reindex|pdf))?)?)?$/.exec(path);
  if (!route) throw fail(404,'Page not found.');
  const [,notebook,section,id,action] = route;
  if (!get('SELECT id FROM notebooks WHERE id=? AND owner=?',notebook,owner)) throw fail(404,'Notebook not found.');
  if (!section && method === 'PATCH') {
    const data = await body(req);
    if (typeof data.title !== 'string' || !data.title.trim()) throw fail(400,'Enter a notebook name.');
    run('UPDATE notebooks SET title=? WHERE id=?',data.title.trim().slice(0,100),notebook);
    return json(res,{ok:true});
  }
  if (!section && method === 'DELETE') {
    run('DELETE FROM notebooks WHERE id=?',notebook);
    return json(res,{ok:true});
  }
  if (section === 'sources' && !id && method === 'GET') {
    return json(res,all(sourceList + ' WHERE notebook=? ORDER BY created,id',notebook));
  }
  if (section === 'sources' && !id && method === 'POST') {
    const data = await body(req,14 * 1024 * 1024);
    if (!get('SELECT id FROM notebooks WHERE id=?',notebook)) throw fail(404,'Notebook not found.');
    if (get('SELECT count(*) AS n FROM sources WHERE notebook=?',notebook).n >= 30) throw fail(409,'Source limit reached.');
    if (data.kind === 'youtube' && typeof data.url === 'string') {
      const url = URL.parse(data.url);
      if (url?.pathname === '/playlist') {
        let entries;
        try { entries = await playlist(data.url); }
        catch (error) { throw fail(400,error.message); }
        if (!get('SELECT id FROM notebooks WHERE id=?',notebook)) throw fail(404,'Notebook not found.');
        const count = get('SELECT count(*) AS n FROM sources WHERE notebook=?',notebook).n;
        if (!entries.length) throw fail(400,'No videos were found in this playlist.');
        if (entries.length + count > 30) throw fail(409,'This playlist would exceed the notebook limit.');
        const ids = entries.map(entry => putSource(notebook,entry.title,'youtube',entry.url,null));
        return json(res,{ids},202);
      }
    }
    if (!kinds.includes(data.kind)) throw fail(400,'Unsupported source type.');
    let url = null;
    let payload = null;
    if (['website','youtube'].includes(data.kind) || (data.kind === 'transcript' && data.url)) {
      try {
        url = httpUrl(data.url).href;
        if (data.kind !== 'website') url = 'https://www.youtube.com/watch?v=' + videoId(url);
      } catch { throw fail(400,data.kind === 'website' ? 'Enter a valid public website URL.' : 'Enter an individual YouTube video URL.'); }
    }
    if (!['website','youtube'].includes(data.kind)) {
      if (typeof data.content !== 'string') throw fail(400,'Choose a file or paste text.');
      payload = Buffer.from(data.content,data.base64 ? 'base64' : 'utf8');
      if (!payload.length) throw fail(400,'This source has no content.');
      if (payload.length > maxFile) throw fail(413,'The file exceeds 10 MB.');
      if (data.kind === 'pdf' && !payload.subarray(0,1024).includes('%PDF-')) throw fail(400,'Choose a valid PDF file.');
    }
    const title = (typeof data.title === 'string' && data.title.trim().slice(0,180)) || (url && new URL(url).hostname) || 'Untitled source';
    return json(res,{id:putSource(notebook,title,data.kind,url,payload)},202);
  }
  if (section === 'sources' && id) {
    const source = get(sourceList + ' WHERE id=? AND notebook=?',id,notebook);
    if (!source) throw fail(404,'Source not found.');
    if (!action && method === 'GET') return json(res,{...source,passages:all('SELECT id,text,page,seconds,offset FROM chunks WHERE source_id=? ORDER BY ord',id)});
    if (!action && method === 'DELETE') {
      run('DELETE FROM sources WHERE id=?',id);
      return json(res,{ok:true});
    }
    if (action === 'reindex' && method === 'POST') {
      if (source.status === 'indexing') throw fail(409,'This source is already indexing.');
      run("UPDATE sources SET status='indexing',error=NULL WHERE id=?",id);
      queue.push(id);
      setImmediate(drain);
      return json(res,{ok:true},202);
    }
    if (action === 'pdf' && method === 'GET' && source.kind === 'pdf') {
      res.writeHead(200,{'content-type':'application/pdf','content-disposition':'inline; filename="source.pdf"','cache-control':'private, no-store'});
      return res.end(get('SELECT payload FROM sources WHERE id=?',id).payload);
    }
  }
  if (section === 'ask' && !id && method === 'POST') {
    const data = await body(req);
    const question = typeof data.question === 'string' && data.question.trim();
    if (!question || question.length > 1600) throw fail(400,'Write a question between 1 and 1,600 characters.');
    const task = ['roadmap','podcast'].includes(data.task) ? data.task : 'chat';
    if (querying.has(owner)) throw fail(429,'Wait for the current answer to finish.');
    querying.add(owner);
    try {
      const rows = all(`SELECT c.*, s.title, s.kind, s.url FROM chunks c JOIN sources s ON s.id=c.source_id
        WHERE s.notebook=? AND s.status='ready' AND (? <> 'roadmap' OR s.kind='youtube' OR (s.kind='transcript' AND s.url IS NOT NULL))`,notebook,task);
      const evidence = await retrieve(question,rows,task);
      res.writeHead(200,{'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store, no-transform','x-accel-buffering':'no'});
      const send = event => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n'); };
      send({type:'citations',items:evidence.map(({id,source_id,title,kind,page,seconds}) => ({id,source_id,title,kind,page,seconds}))});
      try {
        await answer(question,evidence,task,text => send({type:'text',text}));
        send({type:'done'});
      } catch (error) { send({type:'error',message:error.message}); }
      return res.end();
    } finally { querying.delete(owner); }
  }
  throw fail(404,'Action not found.');
}

const server = createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-src 'self'; base-uri 'none'; form-action 'self'");
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    if (path.startsWith('/api/')) return await api(req,res,path);
    const asset = assets[path];
    if (!asset || req.method !== 'GET') throw fail(404,'Page not found.');
    res.writeHead(200,{'content-type':asset[1] + '; charset=utf-8'});
    res.end(await readFile(new URL('../public/' + asset[0],import.meta.url)));
  } catch (error) {
    if (res.headersSent) return res.end();
    if (!error.status) console.error(error);
    json(res,{error:error.status ? error.message : 'Something went wrong. Check the server logs and try again.'},error.status ?? 500);
  }
});

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
server.listen(port,host,() => console.log('Lumen running at http://' + host + ':' + server.address().port));
