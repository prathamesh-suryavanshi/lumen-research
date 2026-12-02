const $ = id => document.getElementById(id);
const state = {notebooks:[], active:null, sources:[], histories:new Map(), uploading:false, pending:new Set()};
const labels = {pdf:'PDF',text:'Text',website:'Website',youtube:'YouTube',transcript:'Transcript'};
const icons = {pdf:'▤',text:'≡',website:'◎',youtube:'▷',transcript:'≋'};
const base = id => '/api/notebooks/' + id;
const sourcePath = (notebook,id) => base(notebook) + '/sources' + (id ? '/' + id : '');

function element(tag,text,className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label,callback,className) {
  const node = element('button',label,className);
  node.type = 'button';
  node.onclick = callback;
  return node;
}
async function request(path,method='GET',data) {
  const response = await fetch(path,{method,headers:data ? {'content-type':'application/json'} : {},body:data ? JSON.stringify(data) : undefined});
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error ?? 'Request failed. Try again.');
  }
  return response;
}
const json = async (...args) => (await request(...args)).json();
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {$('toast').hidden = true;},4200);
}

async function load() {
  const data = await json('/api/notebooks');
  state.notebooks = data.notebooks;
  $('mode').textContent = data.mode === 'ai' ? 'AI connected' : 'Extractive mode';
  const cards = data.notebooks.map(notebook => {
    const card = button('',() => openNotebook(notebook.id).catch(error => toast(error.message)),'notebook-card');
    card.append(element('span','▤','studio-icon'),element('strong',notebook.title),
      element('span',notebook.sources + (notebook.sources===1 ? ' source' : ' sources')));
    return card;
  });
  $('notebooks').replaceChildren(...cards);
}
function library() {
  state.active = null;
  history.replaceState(null,'',location.pathname);
  $('workspace').hidden = true;
  $('library').hidden = false;
  load().catch(error => toast(error.message));
}
async function openNotebook(id) {
  const notebook = state.notebooks.find(item => item.id === id);
  if (!notebook) return library();
  state.active = id;
  state.sources = [];
  history.replaceState(null,'','?notebook=' + id);
  $('title').textContent = notebook.title;
  $('library').hidden = true;
  $('workspace').hidden = false;
  $('question').value = '';
  renderSources();
  renderHistory();
  await refreshSources();
}
async function refreshSources() {
  const id = state.active;
  if (!id) return;
  const data = await json(sourcePath(id));
  if (id !== state.active) return;
  state.sources = data;
  renderSources();
}
function renderSources() {
  const docs = state.sources;
  const ready = docs.filter(item => item.status === 'ready').length;
  $('source-count').textContent = ready + ' ready · ' + docs.length + ' total';
  $('composer-note').textContent = ready ? 'Answers use ready sources in this notebook.' : 'Add a source and wait for it to finish indexing.';
  $('send').disabled = !ready || state.pending.size > 0;
  $('roadmap').disabled = !docs.some(item => item.status === 'ready' && (item.kind === 'youtube' || item.kind === 'transcript' && item.url));
  $('podcast').disabled = !ready;
  const id = state.active;
  const items = docs.map(source => {
    const card = element('article',null,'source');
    const main = button('',() => view(id,source.id),'source-main');
    const detail = element('span');
    detail.append(element('strong',source.title),element('small',labels[source.kind] + ' · ' +
      ({ready:'Ready',indexing:'Indexing…',failed:'Failed'}[source.status]),'status-' + source.status));
    main.append(element('span',icons[source.kind],'type'),detail);
    const actions = element('div',null,'source-actions');
    const retry = button('Re-index',async () => {
      try { await json(sourcePath(id,source.id)+'/reindex','POST'); await refreshSources(); }
      catch (error) { toast(error.message); }
    });
    retry.disabled = source.status === 'indexing';
    actions.append(retry,button('Remove',() => confirmAction('Remove source?',source.title,'Remove',async () => {
      await json(sourcePath(id,source.id),'DELETE');
      await refreshSources();
    }),'danger'));
    card.append(main,actions);
    if (source.error) card.append(element('p',source.error,'source-error'));
    return card;
  });
  if (state.uploading) items.unshift(element('p','Uploading source…','empty-sources'));
  if (!items.length) items.push(element('p','No sources yet. Add a file, paste text, or import a link.','empty-sources'));
  $('source-list').replaceChildren(...items);
}

function field(label,tag,attributes={}) {
  const wrapper = element('label',label);
  const input = element(tag);
  Object.entries(attributes).forEach(([key,value]) => {input[key] = value;});
  wrapper.append(input);
  return [wrapper,input];
}
function dialog(title,fields,action,handler) {
  $('modal-title').textContent = title;
  $('fields').replaceChildren(...fields);
  $('form-error').textContent = '';
  $('modal-ok').textContent = action;
  $('modal-ok').disabled = false;
  $('modal-form').onsubmit = async event => {
    event.preventDefault();
    $('modal-ok').disabled = true;
    $('form-error').textContent = '';
    try {
      await handler();
      $('modal').close();
    } catch (error) { $('form-error').textContent = error.message; }
    finally { $('modal-ok').disabled = false; }
  };
  $('modal').showModal();
}
function confirmAction(title,detail,action,callback) {
  dialog(title,[element('p',detail)],action,callback);
}
function notebookForm(sample=false,rename=false) {
  const id = state.active;
  const [label,input] = field('Notebook name','input',{required:true,maxLength:100,value:rename ? $('title').textContent : sample ? 'RAG research lab' : ''});
  dialog(rename ? 'Rename notebook' : 'New notebook',[label],rename ? 'Save' : 'Create',async () => {
    const item = await json(rename ? base(id) : '/api/notebooks',rename ? 'PATCH' : 'POST',{title:input.value,sample});
    await load();
    await openNotebook(rename ? id : item.id);
  });
}
function uploadDialog() {
  const notebook = state.active;
  const [titleLabel,title] = field('Title (optional)','input',{maxLength:180});
  const [kindLabel,kind] = field('Source type','select');
  for (const [value,label] of Object.entries(labels)) kind.add(new Option(label,value));
  kind.value = 'text';
  const [linkLabel,link] = field('URL','input',{type:'url',placeholder:'https://…'});
  const [fileLabel,file] = field('Choose file','input',{type:'file',multiple:true});
  const [textLabel,paste] = field('Or paste text','textarea',{rows:6});
  function update() {
    const urlOnly = ['website','youtube'].includes(kind.value);
    linkLabel.hidden = !urlOnly && kind.value !== 'transcript';
    linkLabel.firstChild.textContent = kind.value === 'transcript' ? 'YouTube link for timestamps (optional)' : kind.value === 'youtube' ? 'Video or playlist URL' : 'URL';
    link.required = urlOnly;
    fileLabel.hidden = urlOnly;
    file.required = kind.value === 'pdf';
    file.accept = ({pdf:'.pdf',text:'.txt,.md',transcript:'.vtt,.srt,.txt'})[kind.value] ?? '';
    paste.disabled = urlOnly || kind.value === 'pdf';
    textLabel.hidden = paste.disabled;
  }
  kind.onchange = () => {file.value=''; update();};
  update();
  dialog('Add sources',[kindLabel,titleLabel,linkLabel,fileLabel,textLabel],'Add and index',async () => {
    state.uploading = true;
    renderSources();
    try {
      const useFile = !fileLabel.hidden && file.files.length;
      const files = useFile ? [...file.files] : [null];
      if (files.some(item => item?.size > 10*1024*1024)) throw new Error('Each file must be 10 MB or less.');
      for (const item of files) {
        const values = {kind:kind.value,title:files.length===1 && title.value.trim() ? title.value : item?.name,
          url:linkLabel.hidden ? undefined : link.value,content:paste.disabled ? undefined : paste.value};
        if (item) {
          values.content = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('Could not read ' + item.name));
            reader.readAsDataURL(item);
          });
          values.base64 = true;
        }
        await json(sourcePath(notebook),'POST',values);
      }
      toast('Sources added');
    } finally {
      state.uploading = false;
      await refreshSources();
    }
  });
}
const timestamp = seconds => {
  const total = Math.floor(seconds);
  const parts = [Math.floor(total / 60) % 60,total % 60].map(value => String(value).padStart(2,'0'));
  if (total >= 3600) parts.unshift(String(Math.floor(total / 3600)));
  return parts.join(':');
};
const locationLabel = citation => citation.page != null ? 'Page '+citation.page :
  citation.seconds != null ? timestamp(citation.seconds) : 'Passage';

let viewSequence = 0;
async function view(notebook,id,citation) {
  const sequence = ++viewSequence;
  $('viewer-title').textContent = citation?.title ?? 'Loading source';
  $('viewer-body').textContent = 'Loading…';
  if (!$('viewer').open) $('viewer').showModal();
  try {
    const path = sourcePath(notebook,id);
    const source = await json(path);
    if (sequence !== viewSequence) return;
    $('viewer-title').textContent = source.title;
    $('viewer-body').replaceChildren();
    if (source.url || source.kind === 'pdf') {
      const link = element('a',source.kind === 'pdf' ? 'Open original PDF' : source.kind === 'website' ? 'Open original website' : 'Open original video');
      link.target = '_blank';
      link.rel = 'noreferrer';
      const url = source.url ? new URL(source.url) : new URL(path+'/pdf',location.origin);
      if (citation?.page) url.hash = 'page=' + citation.page;
      if (citation?.seconds != null && source.kind !== 'website' && source.url) url.searchParams.set('t',Math.floor(citation.seconds)+'s');
      link.href = url.href;
      $('viewer-body').append(link);
      if (source.kind === 'pdf') {
        const frame = element('iframe');
        frame.title = 'Original PDF';
        frame.src = url.href;
        $('viewer-body').append(frame);
      }
    }
    const passages = source.passages;
    const index = passages.findIndex(part => part.id === citation?.id);
    const visible = index < 0 ? passages.slice(0,12) : passages.slice(Math.max(0,index-1),index+2);
    if (!visible.length) $('viewer-body').append(element('p',source.error ?? 'No indexed passages yet.'));
    if (citation && index < 0) $('viewer-body').append(element('p','This citation was created before the source was re-indexed.'));
    for (const part of visible) {
      const selected = part.id === citation?.id;
      const block = element('div',null,selected ? 'passage selected' : 'passage');
      block.append(element('small',locationLabel(part)),element(selected ? 'mark' : 'span',part.text));
      $('viewer-body').append(block);
    }
  } catch (error) { if (sequence === viewSequence) $('viewer-body').textContent = error.message; }
}

function renderHistory() {
  const history = state.histories.get(state.active) ?? [];
  $('welcome').hidden = history.length > 0;
  const rendered = history.flatMap(message => {
    const sent = element('div',message.question,'question');
    const reply = element('article',null,'reply');
    reply.append(element('div',message.label,'label'));
    const content = element('div');
    const segments = (message.text || (message.pending ? 'Finding relevant passages…' : '')).split(/\[(\d+)\]/g);
    segments.forEach((segment,i) => {
      if (!(i%2)) return content.append(document.createTextNode(segment));
      const citation = message.citations[Number(segment)-1];
      if (!citation) return content.append(document.createTextNode('['+segment+']'));
      const pill = button(segment,() => view(message.notebook,citation.source_id,citation),'citation');
      pill.title = citation.title + ' · ' + locationLabel(citation);
      pill.setAttribute('aria-label','Citation ' + segment + ': ' + pill.title);
      content.append(pill);
    });
    reply.append(content);
    if (message.error) reply.append(element('p',message.error,'source-error'));
    if (message.task === 'podcast' && !message.pending && /\[\d+\]/.test(message.text)) {
      reply.append(button('Play audio',() => play(message.text)));
    }
    return [sent,reply];
  });
  $('messages').replaceChildren(...rendered);
  $('chat-scroll').scrollTop = $('chat-scroll').scrollHeight;
}
async function ask(question,task='chat') {
  const notebook = state.active;
  const ready = state.sources.some(source => source.status === 'ready');
  question = question.trim();
  if (!question || !ready || state.pending.size) return;
  if (!state.histories.has(notebook)) state.histories.set(notebook,[]);
  const message = {notebook,question,task,label:task==='chat' ? 'Lumen' : task==='roadmap' ? 'Learning roadmap' : 'Audio overview',
    text:'',citations:[],pending:true};
  state.histories.get(notebook).push(message);
  state.pending.add(notebook);
  $('question').value = '';
  renderHistory();
  renderSources();
  try {
    const result = await request(base(notebook)+'/ask','POST',{question,task});
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const part of result.body) {
      buffer += decoder.decode(part,{stream:true});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const item = JSON.parse(line);
        if (item.type === 'citations') message.citations = item.items;
        if (item.type === 'text') message.text += item.text;
        if (item.type === 'error') throw new Error(item.message);
      }
      if (notebook === state.active) renderHistory();
    }
    if (!message.text) throw new Error('The response stream ended before an answer arrived.');
  } catch (error) {
    message.error = error.message;
  } finally {
    state.pending.delete(notebook);
    message.pending = false;
    if (notebook === state.active) renderHistory();
    renderSources();
  }
}

function stopAudio() {
  window.speechSynthesis?.cancel();
  $('stop').hidden = true;
}
function play(text) {
  if (!window.speechSynthesis) return toast('Speech playback is unavailable in this browser.');
  stopAudio();
  const voices = window.speechSynthesis.getVoices().filter(voice => /^en/i.test(voice.lang));
  const alex = voices.find(voice => /alex|daniel|guy|male/i.test(voice.name) && !/female/i.test(voice.name)) ?? voices[0];
  const maya = voices.find(voice => /samantha|karen|jenny|female/i.test(voice.name) && voice !== alex)
    ?? voices.find(voice => voice !== alex);
  const parts = text.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const spoken = parts.map((line,index) => {
    const utterance = new SpeechSynthesisUtterance(line.replace(/^(Alex|Maya):\s*/i,'').replace(/\[\d+\]/g,''));
    const first = /^Alex:/i.test(line) || (!/^Maya:/i.test(line) && index%2===0);
    const voice = first ? alex : maya;
    if (voice) utterance.voice = voice;
    utterance.pitch = first ? .9 : 1.13;
    utterance.rate = .94;
    return utterance;
  });
  if (!spoken.length) return;
  $('stop').hidden = false;
  spoken.at(-1).onend = () => {$('stop').hidden = true;};
  spoken.forEach(utterance => {utterance.onerror = () => {$('stop').hidden=true;}; window.speechSynthesis.speak(utterance);});
}

$('home').onclick = $('notebook-menu').onclick = library;
$('new').onclick = () => notebookForm();
$('sample').onclick = () => notebookForm(true);
$('rename').onclick = () => notebookForm(false,true);
$('delete').onclick = () => {
  const id = state.active;
  confirmAction('Delete notebook?', 'This removes “' + $('title').textContent + '” and all its sources.','Delete',async () => {
    await json(base(id),'DELETE');
    state.histories.delete(id);
    library();
  });
};
$('add').onclick = uploadDialog;
$('ask').onsubmit = event => {event.preventDefault(); ask($('question').value);};
$('question').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('ask').requestSubmit();
  }
};
document.querySelectorAll('[data-question]').forEach(node => {node.onclick = () => {
  $('question').value = node.dataset.question;
  $('question').focus();
};});
$('roadmap').onclick = () => {
  const [topicLabel,topic] = field('What do you want to learn?','input',{required:true,maxLength:180});
  const [prefLabel,pref] = field('Experience, time or preferences','textarea',{maxLength:400,rows:3,placeholder:'Example: beginner, 20 minutes a day'});
  dialog('Learning roadmap',[topicLabel,prefLabel],'Build roadmap',() => {
    void ask('Build a roadmap for ' + topic.value + (pref.value ? '. Preferences: ' + pref.value : ''),'roadmap');
  });
};
$('podcast').onclick = () => ask('Create an audio overview of all sources.','podcast');
$('stop').onclick = stopAudio;
document.querySelectorAll('dialog .close').forEach(node => {node.onclick = () => node.closest('dialog').close();});
setInterval(() => {
  if (state.sources.some(source => source.status==='indexing')) refreshSources().catch(() => {});
},900);
load().then(() => {
  const id = new URLSearchParams(location.search).get('notebook');
  if (id) return openNotebook(id);
  $('library').hidden = false;
}).catch(error => { $('library').hidden = false; toast(error.message); });
