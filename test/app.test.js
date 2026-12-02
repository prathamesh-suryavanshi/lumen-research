import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcript, videoId, httpUrl } from '../src/extract.js';
import { chunks } from '../src/rag.js';

test('chunks preserve PDF page numbers and transcript timestamps', () => {
  const long = 'The source describes retrieval. '.repeat(120);
  const parts = chunks([{text:long,page:7}]);
  assert.ok(parts.length > 2);
  assert.ok(parts.every(part => part.page === 7 && part.text.length <= 1050));
  assert.ok(parts[1].offset < parts[0].text.length);
  const cues = transcript('WEBVTT\n\n00:01:30.500 --> 00:01:33.000\n<i>One cue</i>\n\n00:01:33.000 --> 00:01:35.000\nNext cue');
  assert.deepEqual(chunks(cues),[{text:'One cue Next cue',seconds:90.5}]);
  assert.equal(videoId('https://youtu.be/jNQXAC9IVRw'),'jNQXAC9IVRw');
  assert.throws(() => videoId('https://not-youtube.com/watch?v=jNQXAC9IVRw'));
  assert.throws(() => httpUrl('file:///tmp/example'));
});

test('isolated notebooks, streamed citations, and source lifecycle', {timeout:15000}, async t => {
  const folder = await mkdtemp(join(tmpdir(),'lumen-test-'));
  const runner = spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',HOST:'127.0.0.1',DATA_DIR:folder,OPENAI_API_KEY:'',SECURE_COOKIE:'0'}});
  t.after(async () => {
    if (runner.exitCode === null) {
      runner.kill();
      await new Promise(resolve => runner.once('exit',resolve));
    }
    await rm(folder,{recursive:true,force:true});
  });
  const port = await new Promise((resolve,reject) => {
    let stderr = '';
    runner.stderr.on('data',data => {stderr += data;});
    runner.once('exit',() => reject(new Error(stderr)));
    runner.stdout.once('data',data => resolve(String(data).match(/:(\d+)/)[1]));
  });
  const origin = 'http://127.0.0.1:' + port;
  const invite = await fetch(origin+'/api/notebooks');
  const cookie = invite.headers.get('set-cookie').split(';')[0];
  const api = (path, method='GET', body, session=cookie) => fetch(origin+'/api/notebooks'+path,{
    method,headers:{cookie:session,'content-type':'application/json'},body:body && JSON.stringify(body)
  });
  const create = async title => (await (await api('','POST',{title})).json()).id;
  const a = '/'+await create('Evidence');
  const b = '/'+await create('Private');
  const upload = await api(a+'/sources','POST',{kind:'transcript',title:'Science.vtt',
    content:'WEBVTT\n\n00:00:23.000 --> 00:00:26.000\nPhotosynthesis turns light energy into chemical energy.'});
  assert.equal(upload.status,202);
  const id = (await upload.json()).id;
  const path = a+'/sources/'+id;
  const ready = async () => {
    for (let attempt=0; attempt<25; attempt++) {
      const source = await (await api(path)).json();
      if (source.status === 'ready') return source;
      assert.notEqual(source.status,'failed',source.error);
      await new Promise(resolve => setTimeout(resolve,40));
    }
    assert.fail('Source never became ready');
  };
  const old = await ready();
  const stream = async (notebook,question) => (await (await api(notebook+'/ask','POST',{question})).text())
    .trim().split('\n').map(line => JSON.parse(line));
  const events = await stream(a,'What is photosynthesis?');
  assert.equal(events[0].items[0].seconds,23);
  assert.match(events[1].text,/chemical energy.*\[1\]/);
  assert.equal(events.at(-1).type,'done');
  assert.deepEqual((await stream(b,'What is photosynthesis?'))[0].items,[]);
  assert.deepEqual((await stream(a,'Who patented the telephone?'))[0].items,[]);
  assert.equal((await api(path,'GET',null,'')).status,404);
  assert.equal((await api(a,'PATCH',{title:'Renamed'})).status,200);
  assert.equal((await api(path+'/reindex','POST')).status,202);
  assert.notEqual((await ready()).passages[0].id,old.passages[0].id);
  assert.equal((await api(path,'DELETE')).status,200);
  assert.deepEqual((await stream(a,'What is photosynthesis?'))[0].items,[]);
  assert.equal((await api(a,'DELETE')).status,200);
  assert.equal((await api(a+'/sources')).status,404);
});
