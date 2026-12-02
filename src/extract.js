import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';

const run = promisify(execFile);
const reserved = new BlockList();
for (const [address, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],
  ['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],
  ['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
  ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) {
  reserved.addSubnet(address, bits);
}

export function httpUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error('Use a public HTTP or HTTPS URL.');
  }
  return url;
}

async function fetchPage(value, redirects = 0) {
  const url = httpUrl(value);
  const host = url.hostname;
  if (host.includes(':') || redirects > 4) throw new Error('Unsupported address or too many redirects.');
  const { address } = await lookup(host, { family: 4 });
  if (reserved.check(address)) throw new Error('The website must use a public address.');
  const port = url.protocol === 'https:' ? '443' : '80';
  // Pin DNS to the address we checked and validate each redirect independently.
  const { stdout } = await run('curl', ['-q','-sS','--noproxy','*','--max-time','18','--max-filesize','2500000',
    '--resolve', host + ':' + port + ':' + address,'-w','\n%{http_code}\n%{redirect_url}', '--', url.href],
    {maxBuffer: 3000000, timeout: 20000});
  const end = stdout.lastIndexOf('\n');
  const boundary = stdout.lastIndexOf('\n', end - 1);
  const status = Number(stdout.slice(boundary + 1, end));
  if (status >= 300 && status < 400 && stdout.slice(end + 1)) return fetchPage(stdout.slice(end + 1), redirects + 1);
  if (status < 200 || status >= 300) throw new Error('The website returned HTTP ' + status + '.');
  return stdout.slice(0, boundary);
}

function clean(text) {
  const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',rsquo:'’'};
  return text.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, key) => {
    if (!key.startsWith('#')) return entities[key.toLowerCase()] ?? whole;
    const value = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return value <= 0x10ffff ? String.fromCodePoint(value) : whole;
  }).trim();
}

export function videoId(value) {
  const url = httpUrl(value);
  const host = url.hostname.replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/');
  const id = host === 'youtu.be' ? parts[1] : host === 'youtube.com'
    ? url.searchParams.get('v') || (['shorts','live','embed'].includes(parts[1]) ? parts[2] : '') : '';
  if (!/^[\w-]{11}$/.test(id ?? '')) throw new Error('Enter an individual YouTube video URL.');
  return id;
}

export function transcript(text) {
  const result = [];
  let last = '';
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const index = lines.findIndex(line => line.includes('-->'));
    if (index < 0 || /^\s*NOTE(?:\s|$)/.test(block)) continue;
    const time = lines[index].trim().split(/\s+/)[0].replace(',', '.').split(':').map(Number);
    const seconds = time.reduce((sum, part) => sum * 60 + part, 0);
    const cue = clean(lines.slice(index + 1).join(' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ');
    if (!cue || cue === last || !Number.isFinite(seconds)) continue;
    result.push({text: cue, seconds});
    last = cue;
  }
  return result;
}

export async function extract(source) {
  const input = Buffer.from(source.payload ?? '').toString('utf8');
  if (source.kind === 'text') return [{text: input}];
  if (source.kind === 'transcript') {
    const cues = transcript(input);
    if (cues.length) return cues;
    if (/^\uFEFF?WEBVTT|\.srt$|\.vtt$/i.test(input.slice(0, 12)) || /\.(vtt|srt)$/i.test(source.title)) {
      throw new Error('No readable captions were found in the transcript.');
    }
    return [{text: input}];
  }
  if (source.kind === 'website') {
    const document = await fetchPage(source.url);
    const title = clean(document.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '');
    const html = document.replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|nav|header|footer|noscript|svg|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    const content = html.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/i)?.[2]
      ?? html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html;
    const text = clean(content.replace(/<\/?(?:p|li|div|section|h[1-6]|br)\b[^>]*>/gi, '\n')).replace(/\n{3,}/g, '\n\n');
    return [{text: text && title && !text.startsWith(title) ? title + '\n\n' + text : text}];
  }
  const folder = await mkdtemp(join(tmpdir(), 'lumen-'));
  try {
    if (source.kind === 'pdf') {
      const file = join(folder, 'source.pdf');
      await writeFile(file, source.payload);
      const { stdout } = await run('pdftotext', ['-layout', file, '-'], {timeout: 25000, maxBuffer: 3000000});
      return stdout.split('\f').map((text, index) => ({text, page: index + 1}));
    }
    const id = videoId(source.url);
    try {
      await run('yt-dlp', ['--ignore-config','--no-playlist','--skip-download','--write-subs','--write-auto-subs',
        '--sub-langs','en,en-orig,en.*','--sub-format','vtt','-o',join(folder,'captions'),
        'https://www.youtube.com/watch?v=' + id], {timeout: 45000, maxBuffer: 500000});
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Install yt-dlp to import YouTube captions, or upload a transcript.');
      throw new Error('Could not download YouTube captions. Try uploading a VTT transcript.');
    }
    const files = (await readdir(folder)).filter(file => file.endsWith('.vtt'));
    const file = files.find(name => name.endsWith('.en.vtt')) ?? files[0];
    if (!file) throw new Error('No English captions are available. Upload a transcript to use this video.');
    return transcript(await readFile(join(folder, file), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install Poppler to index PDFs.');
    throw error;
  } finally {
    await rm(folder, {recursive:true, force:true});
  }
}

export async function playlist(value) {
  const url = httpUrl(value);
  const host = url.hostname.replace(/^(www\.|m\.)/, '');
  const id = url.searchParams.get('list');
  if (host !== 'youtube.com' || url.pathname !== '/playlist' || !/^[\w-]{10,100}$/.test(id ?? '')) {
    throw new Error('Enter a YouTube playlist URL.');
  }
  try {
    const {stdout} = await run('yt-dlp',['--ignore-config','--flat-playlist','--playlist-end','12',
      '--dump-single-json','https://www.youtube.com/playlist?list=' + id],{timeout:35000,maxBuffer:2000000});
    const entries = JSON.parse(stdout).entries ?? [];
    return entries.filter(entry => /^[\w-]{11}$/.test(entry?.id ?? '')).map(entry => ({
      url:'https://www.youtube.com/watch?v=' + entry.id,title:String(entry.title ?? entry.id).slice(0,180)
    }));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install yt-dlp to import playlists.');
    throw new Error('Could not read this playlist. Check that it is public.');
  }
}
