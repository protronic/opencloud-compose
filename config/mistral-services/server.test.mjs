// Tests for server.mjs: the service runs as a child process, with
// MISTRAL_API_BASE pointing to a mock of Mistral and SEARCH_URL to a mock of
// SearXNG (local HTTP servers here).
// No dependencies. Run with: node --test config/mistral-services/
// (package.json names this file as "main": Node 22 and later take no folder
// for --test otherwise. The container mounts only server.mjs and the skills.)
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, request} from 'node:http';
import {after, before, test} from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));
// The skills of the repository, as the container mounts them.
const SKILLS = fileURLToPath(new URL('../skills', import.meta.url));
// Made up for the tests; no real keys.
const EDITOR_KEY = 'test-key-of-the-editor';
const OFFICE_KEY = 'test-key-of-euro-office';
const PROVIDER_KEY = 'test-key-of-the-provider';

/** What the mock of Mistral received, and what it answers to a stream. */
const received = [];
let streamGate;

const mistral = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  received.push({method: req.method, path: req.url, authorization: req.headers.authorization, body});
  // A model that reasons: thoughts and text as chunks, an event cut in the middle of a character.
  if (body.messages?.[0]?.content === 'reason') {
    const thought = {type: 'thinking', thinking: [{type: 'text', text: 'hm'}]};
    if (!body.stream) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({choices: [{message: {role: 'assistant', content: [thought, {type: 'text', text: 'Grüße'}]}}]}));
      return;
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    const events = Buffer.from(
      `data: ${JSON.stringify({choices: [{delta: {content: [thought]}}]})}\n\n` +
        `data: ${JSON.stringify({choices: [{delta: {content: [{type: 'text', text: 'Grü'}]}}]})}\n\n` +
        `data: ${JSON.stringify({choices: [{delta: {content: 'ße'}}]})}\n\ndata: [DONE]\n\n`,
    );
    const cut = events.indexOf('ü') + 1;
    res.write(events.subarray(0, cut));
    await new Promise((resolve) => setTimeout(resolve, 50));
    res.end(events.subarray(cut));
    return;
  }
  if (body.stream) {
    res.writeHead(200, {'Content-Type': 'text/event-stream'});
    res.write('data: {"choices":[{"delta":{"content":"one"}}]}\n\n');
    // The second event only leaves once the test has read the first.
    await streamGate?.promise;
    res.write('data: {"choices":[{"delta":{"content":"two"}}]}\n\n');
    res.end('data: [DONE]\n\n');
    return;
  }
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({id: 'mock', path: req.url}));
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

/** A port that is free right now. */
async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  await once(probe, 'close');
  return port;
}

const children = [];

/** Starts the service with the given environment; resolves once it listens. */
async function start(settings) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      MISTRAL_API_BASE: `http://127.0.0.1:${mistral.address().port}`,
      MISTRAL_API_KEY: PROVIDER_KEY,
      GATEWAY_KEY: EDITOR_KEY,
      ...settings,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  const service = {child, out: '', err: '', base: `http://127.0.0.1:${port}/llm/mistral`};
  child.stderr.on('data', (chunk) => (service.err += chunk));
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      service.out += chunk;
      if (service.out.includes('listening on')) resolve();
    });
    child.on('exit', (code) => reject(new Error(`server.mjs ended with ${code}: ${service.err}`)));
  });
  return service;
}

function call(service, path, {key, body, method = 'POST'} = {}) {
  return fetch(`${service.base}${path}`, {
    method,
    headers: {...(key === undefined ? {} : {Authorization: `Bearer ${key}`}), 'Content-Type': 'application/json'},
    ...(method === 'POST' ? {body: JSON.stringify(body ?? {})} : {}),
  });
}

/** Waits until the log of the service holds the line; the line is written when the connection closes. */
async function logged(service, line) {
  for (let tries = 0; tries < 100 && !service.out.includes(line); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(service.out.includes(line), `log line "${line}" not found in:\n${service.out}`);
}

const CHAT = {messages: [{role: 'user', content: 'Hello'}]};
const OCR = {document: {type: 'document_url', document_url: 'data:application/pdf;base64,AAAA'}};

/** Both applications, the editor with a list of models. */
let both;
/** Euro Office switched off: no EURO_OFFICE_KEY. */
let editorOnly;

before(async () => {
  await listen(mistral);
  [both, editorOnly] = await Promise.all([
    start({EURO_OFFICE_KEY: OFFICE_KEY, MISTRAL_MODELS: 'model-a:high,model-b:', MISTRAL_SEARCH_MODEL: 'search-model', MISTRAL_OCR_MODEL: 'ocr-model'}),
    start({}),
  ]);
});

after(() => {
  for (const child of children) child.kill();
  mistral.close();
  mistral.closeAllConnections();
});

test('without a key or with a wrong one: 401, nothing reaches Mistral', async () => {
  const before = received.length;
  for (const key of [undefined, '', 'wrong', `${EDITOR_KEY}x`, PROVIDER_KEY]) {
    const res = await call(both, '/v1/chat/completions', {key, body: CHAT});
    assert.equal(res.status, 401, `key ${JSON.stringify(key)}`);
    assert.equal((await res.json()).type, 'mistral_services_error');
  }
  // The key alone, without "Bearer", is no key.
  const bare = await fetch(`${both.base}/v1/services`, {headers: {Authorization: EDITOR_KEY}});
  assert.equal(bare.status, 401);
  assert.equal(received.length, before);
  await logged(both, 'POST /llm/mistral/v1/chat/completions 401');
  assert.match(both.out, /POST \/llm\/mistral\/v1\/chat\/completions 401 \d+ms -\n/);
});

test('typst-editor: the gateway key opens every service, as before', async () => {
  const services = await call(both, '/v1/services', {key: EDITOR_KEY, method: 'GET'});
  assert.equal(services.status, 200);
  assert.deepEqual(await services.json(), {
    services: ['chat', 'ocr', 'web_search', 'web_images'],
    model: 'model-a',
    models: [{id: 'model-a', effort: 'high'}, {id: 'model-b', effort: ''}],
    search_model: 'search-model',
  });

  for (const [path, body] of [['/v1/chat/completions', CHAT], ['/v1/ocr', OCR], ['/v1/conversations', {inputs: 'search this'}]]) {
    const res = await call(both, path, {key: EDITOR_KEY, body});
    assert.equal(res.status, 200, path);
    assert.deepEqual(await res.json(), {id: 'mock', path});
    assert.equal(received.at(-1).path, path);
  }
  // Open to the editor: the refusal comes from the check of the address, not from the key.
  const image = await call(both, '/v1/web_image', {key: EDITOR_KEY, body: {url: 'http://127.0.0.1/image.png'}});
  assert.equal(image.status, 403);
  assert.match((await image.json()).message, /not a public address/);

  await logged(both, 'POST /llm/mistral/v1/conversations 200');
  assert.match(both.out, /POST \/llm\/mistral\/v1\/chat\/completions 200 \d+ms typst-editor\n/);
  assert.match(both.out, /POST \/llm\/mistral\/v1\/conversations 200 \d+ms typst-editor\n/);
});

test('euro-office: its key opens chat and ocr, not the web search and its images', async () => {
  const services = await call(both, '/v1/services', {key: OFFICE_KEY, method: 'GET'});
  assert.equal(services.status, 200);
  assert.deepEqual((await services.json()).services, ['chat', 'ocr']);

  for (const [path, body] of [['/v1/chat/completions', CHAT], ['/v1/ocr', OCR]]) {
    const res = await call(both, path, {key: OFFICE_KEY, body});
    assert.equal(res.status, 200, path);
    assert.equal(received.at(-1).path, path);
  }
  const before = received.length;
  for (const [path, body, service] of [
    ['/v1/conversations', {inputs: 'search this'}, 'web_search'],
    ['/v1/web_image', {url: 'https://example.org/image.png'}, 'web_images'],
  ]) {
    const res = await call(both, path, {key: OFFICE_KEY, body});
    assert.equal(res.status, 403, path);
    assert.equal((await res.json()).message, `${service} is not open to euro-office`);
  }
  assert.equal(received.length, before);

  await logged(both, 'POST /llm/mistral/v1/web_image 403');
  assert.match(both.out, /POST \/llm\/mistral\/v1\/chat\/completions 200 \d+ms euro-office\n/);
  assert.match(both.out, /POST \/llm\/mistral\/v1\/conversations 403 \d+ms euro-office\n/);
});

test('euro-office: the requests of its AI plugin pass, the model is set here', async () => {
  // As the plugin builds them (provider "Mistral"); "mistral-services" is the label of the model in ai/euro-office.yml.
  const image = 'data:image/png;base64,AAAA';
  const vision = [{role: 'user', content: [{type: 'text', text: 'What is on it?'}, {type: 'image_url', image_url: {url: image}}]}];
  const chat = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {model: 'mistral-services', messages: vision, stream: true}});
  assert.equal(chat.status, 200);
  await chat.text();
  assert.deepEqual(received.at(-1).body, {model: 'model-a', messages: vision, stream: true, reasoning_effort: 'high'});

  const document = {type: 'image_url', image_url: image};
  const ocr = await call(both, '/v1/ocr', {key: OFFICE_KEY, body: {model: 'mistral-services', document, include_image_base64: true}});
  assert.equal(ocr.status, 200);
  assert.deepEqual(received.at(-1).body, {model: 'ocr-model', document, include_image_base64: true});

  // The list of models is asked for only by the settings dialog, which is gone with settings from the server.
  assert.equal((await call(both, '/v1/models', {key: OFFICE_KEY, method: 'GET'})).status, 404);
});

test('euro-office: its own model and effort, whatever the request names', async () => {
  const service = await start({EURO_OFFICE_KEY: OFFICE_KEY, EURO_OFFICE_MODEL: 'office-model:max', MISTRAL_MODELS: 'model-a:high,model-b:'});
  assert.match(service.out, /open to typst-editor, euro-office \(office-model, max\), listening/);
  await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: {...CHAT, model: 'model-b'}});
  assert.deepEqual(received.at(-1).body, {model: 'office-model', messages: CHAT.messages, stream: false, reasoning_effort: 'max'});
  // The editor keeps its list.
  await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: {...CHAT, model: 'office-model'}});
  assert.equal(received.at(-1).body.model, 'model-a');
});

test('euro-office: the chat with tools is told that it cannot read images; other requests stay as they are', async () => {
  const tools = [{type: 'function', function: {name: 'writeMacro', parameters: {}}}];
  const system = {role: 'system', content: 'You are the assistant of the editor.'};
  await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {messages: [system, ...CHAT.messages], tools}});
  const [first, ...rest] = received.at(-1).body.messages;
  assert.equal(first.role, 'system');
  assert.match(first.content, /^You are the assistant of the editor\.\n\nImages, charts and drawings .* cannot be read in this chat/);
  assert.deepEqual(rest, CHAT.messages);
  // Without a system message the note becomes it.
  await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {...CHAT, tools}});
  assert.match(received.at(-1).body.messages[0].content, /^Images, charts and drawings/);
  assert.deepEqual(received.at(-1).body.messages.slice(1), CHAT.messages);
  // Without tools (context menu, "Image to Text") and for the editor nothing is added.
  await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {messages: [system, ...CHAT.messages]}});
  assert.deepEqual(received.at(-1).body.messages, [system, ...CHAT.messages]);
  await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body: {...CHAT, tools}});
  assert.deepEqual(received.at(-1).body.messages, CHAT.messages);
});

test('Euro Office switched off: its key, an empty and an unknown one get 401; the editor is not affected', async () => {
  assert.match(editorOnly.out, /open to typst-editor, listening/);
  for (const key of [OFFICE_KEY, '', undefined, 'unknown']) {
    const res = await call(editorOnly, '/v1/chat/completions', {key, body: CHAT});
    assert.equal(res.status, 401, `key ${JSON.stringify(key)}`);
  }
  // "Bearer " with nothing behind it must not match the empty key of the application switched off.
  const empty = await fetch(`${editorOnly.base}/v1/services`, {headers: {Authorization: 'Bearer '}});
  assert.equal(empty.status, 401);

  const res = await call(editorOnly, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT});
  assert.equal(res.status, 200);
  // Without a list of models: the default model and effort.
  assert.equal(received.at(-1).body.model, 'mistral-large-latest');
});

test('without the gateway key the editor is refused, Euro Office works', async () => {
  const service = await start({GATEWAY_KEY: '', EURO_OFFICE_KEY: OFFICE_KEY});
  assert.match(service.err, /LLM_GATEWAY_KEY is not set/);
  assert.equal((await call(service, '/v1/chat/completions', {key: '', body: CHAT})).status, 401);
  assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 401);
  assert.equal((await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT})).status, 200);
});

test('model, reasoning effort and tools are set by the server', async () => {
  const asked = {
    ...CHAT,
    model: 'some-other-model',
    reasoning_effort: 'none',
    temperature: 0.2,
    safe_prompt: true,
    tools: [{type: 'web_search'}, {type: 'function', function: {name: 'lookup', parameters: {}}}],
    tool_choice: 'auto',
  };
  for (const key of [EDITOR_KEY, OFFICE_KEY]) {
    await call(both, '/v1/chat/completions', {key, body: asked});
    // Euro Office gets its note for requests with tools in front (tested with its plugin above).
    assert.deepEqual({...received.at(-1).body, messages: received.at(-1).body.messages.slice(key === OFFICE_KEY ? 1 : 0)}, {
      model: 'model-a',
      messages: CHAT.messages,
      stream: false,
      temperature: 0.2,
      tools: [{type: 'function', function: {name: 'lookup', parameters: {}}}],
      tool_choice: 'auto',
      reasoning_effort: 'high',
    });
  }
  // A model of the list is taken, with its own effort (none for model-b).
  await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body: {...CHAT, model: 'model-b', reasoning_effort: 'max'}});
  assert.deepEqual(received.at(-1).body, {model: 'model-b', messages: CHAT.messages, stream: false});

  await call(both, '/v1/ocr', {key: OFFICE_KEY, body: {...OCR, model: 'some-other-model', pages: [0]}});
  assert.deepEqual(received.at(-1).body, {model: 'ocr-model', document: OCR.document, pages: [0]});

  await call(both, '/v1/conversations', {
    key: EDITOR_KEY,
    body: {inputs: 'search this', model: 'some-other-model', store: true, tools: [{type: 'code_interpreter'}], completion_args: {reasoning_effort: 'max'}},
  });
  assert.deepEqual(received.at(-1).body, {
    model: 'search-model',
    inputs: 'search this',
    stream: false,
    store: false,
    tools: [{type: 'web_search'}],
    completion_args: {},
  });
});

test('the key of the provider is put in, the key of the caller stays here', async () => {
  for (const key of [EDITOR_KEY, OFFICE_KEY]) {
    await call(both, '/v1/chat/completions', {key, body: CHAT});
    assert.equal(received.at(-1).authorization, `Bearer ${PROVIDER_KEY}`);
    assert.ok(!JSON.stringify(received.at(-1)).includes(key));
  }
});

test('a stream is handed on as it arrives', async () => {
  for (const key of [EDITOR_KEY, OFFICE_KEY]) {
    streamGate = Promise.withResolvers();
    const res = await call(both, '/v1/chat/completions', {key, body: {...CHAT, stream: true}});
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(received.at(-1).body.stream, true);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    // The first event is here while Mistral still holds the second back.
    const first = decoder.decode((await reader.read()).value);
    assert.equal(first, 'data: {"choices":[{"delta":{"content":"one"}}]}\n\n');
    streamGate.resolve();
    let rest = '';
    for (let part = await reader.read(); !part.done; part = await reader.read()) rest += decoder.decode(part.value);
    assert.equal(rest, 'data: {"choices":[{"delta":{"content":"two"}}]}\n\ndata: [DONE]\n\n');
  }
});

test('euro-office gets the content as plain text, without the thoughts; the editor gets it as Mistral sends it', async () => {
  const body = {messages: [{role: 'user', content: 'reason'}]};
  const contents = (text) =>
    text
      .split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)).choices[0].delta.content);

  const office = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {...body, stream: true}});
  const text = await office.text();
  assert.deepEqual(contents(text), ['', 'Grü', 'ße']);
  assert.ok(text.endsWith('data: [DONE]\n\n'));
  const whole = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body});
  assert.equal((await whole.json()).choices[0].message.content, 'Grüße');

  const editor = await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body: {...body, stream: true}});
  assert.equal(contents(await editor.text())[0][0].type, 'thinking');
  const editorWhole = await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body});
  assert.equal((await editorWhole.json()).choices[0].message.content[0].type, 'thinking');
});

test('other endpoints stay closed', async () => {
  for (const key of [EDITOR_KEY, OFFICE_KEY]) {
    assert.equal((await call(both, '/v1/files', {key, body: {}})).status, 404);
    assert.equal((await call(both, '/v1/chat/completions', {key, method: 'GET'})).status, 404);
  }
});

// --- Skills ---------------------------------------------------------------------

/** A GET with the path as written: fetch would resolve ".." before sending. */
function rawGet(service, path, key = EDITOR_KEY) {
  const url = new URL(service.base);
  return new Promise((resolve, reject) => {
    const req = request({host: url.hostname, port: url.port, path: `${url.pathname}${path}`, headers: {Authorization: `Bearer ${key}`}}, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

test('skills: the folder of the repository is loaded; list, text and the entry in /v1/services', async () => {
  const service = await start({SKILLS_DIR: SKILLS, EURO_OFFICE_KEY: OFFICE_KEY});
  // Every skill of config/skills is fine: none is skipped.
  assert.doesNotMatch(service.err, /skipped/);
  const fromEditor = [
    'arbeitsanweisung',
    'bedienungsanleitung',
    'dateien-formatierung-erhalten',
    'dateien-nur-text',
    'dateien-verbessern',
    'elektronik-dokumentation',
    'montageanleitung',
    'praesentation',
    'pruefanweisung',
  ];
  for (const key of [EDITOR_KEY, OFFICE_KEY]) {
    const services = await (await call(service, '/v1/services', {key, method: 'GET'})).json();
    assert.equal(services.services.at(-1), 'skills');

    const list = await call(service, '/v1/skills', {key, method: 'GET'});
    assert.equal(list.status, 200);
    const {skills} = await list.json();
    const names = skills.map((skill) => skill.name);
    assert.deepEqual(names, [...names].sort());
    for (const name of fromEditor) assert.ok(names.includes(name), name);
    for (const skill of skills) {
      assert.deepEqual(Object.keys(skill), ['name', 'description']);
      assert.match(skill.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(skill.description.length > 20 && skill.description.length <= 1024, skill.name);
    }

    const one = await call(service, '/v1/skills/arbeitsanweisung', {key, method: 'GET'});
    assert.equal(one.status, 200);
    const skill = await one.json();
    assert.deepEqual(Object.keys(skill), ['name', 'description', 'text']);
    assert.equal(skill.name, 'arbeitsanweisung');
    assert.equal(skill.description, skills.find((entry) => entry.name === 'arbeitsanweisung').description);
    // The text without the head.
    assert.match(skill.text, /^Das Dokument ist eine Arbeitsanweisung für die Fertigung\./);
    assert.doesNotMatch(skill.text, /^---|description:/m);
  }
  await logged(service, 'GET /llm/mistral/v1/skills/arbeitsanweisung 200');
});

test('skills: unknown names and names that leave the folder give 404; without a key 401', async () => {
  const service = await start({SKILLS_DIR: SKILLS});
  for (const path of [
    '/v1/skills/gibt-es-nicht',
    '/v1/skills/',
    '/v1/skills/..',
    '/v1/skills/../skills/arbeitsanweisung',
    '/v1/skills/../../mistral-services/server.mjs',
    '/v1/skills/arbeitsanweisung/SKILL.md',
    '/v1/skills/arbeitsanweisung/',
    '/v1/skills/%2e%2e%2farbeitsanweisung',
    '/v1/skills/..%2f..%2fREADME.md',
    '/v1/skills/README.md',
    '/v1/skills/Arbeitsanweisung',
    '/v1/skills/arbeitsanweisung%00',
  ]) {
    assert.equal(await rawGet(service, path), 404, path);
  }
  assert.equal(await rawGet(service, '/v1/skills/arbeitsanweisung'), 200);
  for (const path of ['/v1/skills', '/v1/skills/arbeitsanweisung']) {
    assert.equal(await rawGet(service, path, 'wrong'), 401, path);
    assert.equal((await call(service, path, {method: 'GET'})).status, 401, path);
    // Reading only.
    assert.equal((await call(service, path, {key: EDITOR_KEY, body: {}})).status, 404, path);
  }
});

test('skills: a faulty skill is skipped with a line in the log, the service starts with the others', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  after(() => rmSync(dir, {recursive: true, force: true}));
  const skill = (folder, content) => {
    mkdirSync(join(dir, folder));
    if (content !== undefined) writeFileSync(join(dir, folder, 'SKILL.md'), content);
  };
  skill('gut', '---\r\nname: gut\r\ndescription: "Passt: immer."\r\nlicense: MIT\r\n---\r\n\r\nErste Zeile.\r\n---\r\nZweite Zeile.\r\n');
  skill('ohne-kopf', 'Nur Text.\n');
  skill('kopf-offen', '---\nname: kopf-offen\ndescription: Der Kopf endet nicht.\n\nText.\n');
  skill('anderer-name', '---\nname: gut\ndescription: Der Name passt nicht zum Ordner.\n---\nText.\n');
  skill('ohne-beschreibung', '---\nname: ohne-beschreibung\n---\nText.\n');
  skill('ohne-text', '---\nname: ohne-text\ndescription: Darunter steht nichts.\n---\n\n');
  skill('ohne-datei');
  skill('Gross', '---\nname: Gross\ndescription: Großbuchstaben im Namen.\n---\nText.\n');
  // A file next to the folders (README.md) is no skill and no fault.
  writeFileSync(join(dir, 'README.md'), '# Skills\n');

  const service = await start({SKILLS_DIR: dir});
  for (const name of ['ohne-kopf', 'kopf-offen', 'anderer-name', 'ohne-beschreibung', 'ohne-text', 'ohne-datei', 'Gross']) {
    assert.match(service.err, new RegExp(`mistral-services: skill "${name}" skipped: .+\n`), name);
    assert.equal(await rawGet(service, `/v1/skills/${name}`), 404, name);
  }
  assert.doesNotMatch(service.err, /"gut" skipped|README/);
  assert.match(service.out, /mistral-services: skills gut\n/);

  const list = await call(service, '/v1/skills', {key: EDITOR_KEY, method: 'GET'});
  assert.deepEqual(await list.json(), {skills: [{name: 'gut', description: 'Passt: immer.'}]});
  const one = await call(service, '/v1/skills/gut', {key: EDITOR_KEY, method: 'GET'});
  assert.deepEqual(await one.json(), {name: 'gut', description: 'Passt: immer.', text: 'Erste Zeile.\n---\nZweite Zeile.'});
});

test('skills: without a loaded skill /v1/services does not name them and the endpoints give 404', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'skills-'));
  after(() => rmSync(empty, {recursive: true, force: true}));
  // No folder at all (as in the other tests), and a folder without skills.
  for (const service of [editorOnly, await start({SKILLS_DIR: empty})]) {
    const services = await (await call(service, '/v1/services', {key: EDITOR_KEY, method: 'GET'})).json();
    assert.ok(!services.services.includes('skills'));
    const list = await call(service, '/v1/skills', {key: EDITOR_KEY, method: 'GET'});
    assert.equal(list.status, 404);
    assert.equal((await list.json()).message, 'skills is not offered');
    assert.equal(await rawGet(service, '/v1/skills/arbeitsanweisung'), 404);
    assert.doesNotMatch(service.err, /skill/);
  }
});

// --- The search of this server ----------------------------------------------------

/** What the mock of SearXNG received, and the requests whose caller gave up. */
const searches = [];
let searchesGivenUp = 0;

const hit = (n, more = {}) => ({title: `Title ${n}`, url: `https://example.org/${n}`, content: `Excerpt ${n}`, engine: 'mock', score: 1 / n, ...more});

const searxng = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const q = form.get('q');
  searches.push({method: req.method, url: req.url, type: req.headers['content-type'], authorization: req.headers.authorization, form: Object.fromEntries(form)});
  // Never answers; notes when the caller closes the connection.
  if (q === 'slow') {
    res.on('close', () => searchesGivenUp++);
    return;
  }
  if (q === 'broken') {
    res.writeHead(500, {'Content-Type': 'text/html'});
    res.end('<h1>Internal Server Error</h1>');
    return;
  }
  const results =
    q === 'nothing'
      ? []
      : q === 'many'
        ? [
            // No sources: no address, no address on the web.
            {title: 'No address', content: 'x'},
            hit(0, {url: 'javascript:alert(1)'}),
            hit(1, {title: `  A\n\ttitle ${'t'.repeat(400)}`, content: `An  excerpt\nover lines ${'c'.repeat(2000)}`}),
            hit(2, {title: '', content: undefined}),
            ...Array.from({length: 30}, (_, i) => hit(i + 3)),
          ]
        : [hit(1), hit(2)];
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({query: q, number_of_results: 0, results, answers: [], suggestions: ['more'], unresponsive_engines: []}));
});

/** The search switched on, both applications; and one that gives up after 300 ms. */
let searching;
let impatient;

before(async () => {
  const SEARCH_URL = `http://127.0.0.1:${await listen(searxng)}/`;
  [searching, impatient] = await Promise.all([start({SEARCH_URL, EURO_OFFICE_KEY: OFFICE_KEY}), start({SEARCH_URL, SEARCH_TIMEOUT_MS: '300'})]);
});

after(() => {
  searxng.close();
  searxng.closeAllConnections();
});

test('search: hits come as a short list of title, address and excerpt; the terms go to SearXNG in the body', async () => {
  const services = await (await call(searching, '/v1/services', {key: EDITOR_KEY, method: 'GET'})).json();
  assert.deepEqual(services.services, ['chat', 'ocr', 'web_search', 'web_images', 'search']);

  const before = received.length;
  const res = await call(searching, '/v1/search', {key: EDITOR_KEY, body: {query: '  typst\n tabelle  ', format: 'html', engines: 'x'}});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    results: [
      {title: 'Title 1', url: 'https://example.org/1', snippet: 'Excerpt 1'},
      {title: 'Title 2', url: 'https://example.org/2', snippet: 'Excerpt 2'},
    ],
  });
  // Only the terms are the caller's; the rest is set here. No key travels along.
  assert.deepEqual(searches.at(-1), {
    method: 'POST',
    url: '/search',
    type: 'application/x-www-form-urlencoded',
    authorization: undefined,
    form: {q: 'typst tabelle', format: 'json', categories: 'general', pageno: '1'},
  });
  // Nothing of it goes to Mistral.
  assert.equal(received.length, before);
});

test('search: no hits give an empty list', async () => {
  const res = await call(searching, '/v1/search', {key: EDITOR_KEY, body: {query: 'nothing'}});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {results: []});
});

test('search: the number of hits and their length are limited; what is no address on the web is left out', async () => {
  const res = await call(searching, '/v1/search', {key: EDITOR_KEY, body: {query: 'many'}});
  assert.equal(res.status, 200);
  const {results} = await res.json();
  assert.equal(results.length, 5);
  assert.deepEqual(results.map((result) => result.url), [1, 2, 3, 4, 5].map((n) => `https://example.org/${n}`));
  for (const result of results) assert.deepEqual(Object.keys(result), ['title', 'url', 'snippet']);
  // Cut, on one line, marked with "…".
  assert.equal(results[0].title.length, 200);
  assert.match(results[0].title, /^A title t+…$/);
  assert.equal(results[0].snippet.length, 500);
  assert.match(results[0].snippet, /^An excerpt over lines c+…$/);
  // Without a title the address stands for it; without an excerpt it is empty.
  assert.deepEqual(results[1], {title: 'https://example.org/2', url: 'https://example.org/2', snippet: ''});
});

test('search: a query that is no text, empty or too long is refused, nothing reaches SearXNG', async () => {
  const before = searches.length;
  for (const query of [undefined, '', '   ', 5, ['a'], 'x'.repeat(401)]) {
    const res = await call(searching, '/v1/search', {key: EDITOR_KEY, body: {query}});
    assert.equal(res.status, 400, JSON.stringify(query)?.slice(0, 20));
    assert.equal((await res.json()).type, 'mistral_services_error');
  }
  assert.equal((await call(searching, '/v1/search', {key: EDITOR_KEY, method: 'GET'})).status, 404);
  assert.equal(searches.length, before);
});

test('search: a search that takes too long ends with 504 and is given up at SearXNG', async () => {
  const givenUp = searchesGivenUp;
  const res = await call(impatient, '/v1/search', {key: EDITOR_KEY, body: {query: 'slow'}});
  assert.equal(res.status, 504);
  assert.equal((await res.json()).message, 'the search took too long');
  for (let tries = 0; tries < 100 && searchesGivenUp === givenUp; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(searchesGivenUp, givenUp + 1);
  // The service goes on.
  assert.equal((await call(impatient, '/v1/search', {key: EDITOR_KEY, body: {query: 'typst'}})).status, 200);
});

test('search: a caller that gives up stops the search at SearXNG', async () => {
  const givenUp = searchesGivenUp;
  const asked = searches.length;
  const abort = new AbortController();
  const pending = fetch(`${searching.base}/v1/search`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${EDITOR_KEY}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({query: 'slow'}),
    signal: abort.signal,
  });
  for (let tries = 0; tries < 100 && searches.length === asked; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(searches.length, asked + 1);
  abort.abort();
  await assert.rejects(pending, {name: 'AbortError'});
  // Long before the time limit of 10 s.
  for (let tries = 0; tries < 100 && searchesGivenUp === givenUp; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(searchesGivenUp, givenUp + 1);
});

test('search: an error of SearXNG and a search that is not reachable give 502', async () => {
  const broken = await call(searching, '/v1/search', {key: EDITOR_KEY, body: {query: 'broken'}});
  assert.equal(broken.status, 502);
  assert.equal((await broken.json()).message, 'the search answers with status 500');

  const nowhere = await start({SEARCH_URL: `http://127.0.0.1:${await freePort()}`});
  const res = await call(nowhere, '/v1/search', {key: EDITOR_KEY, body: {query: 'typst'}});
  assert.equal(res.status, 502);
  assert.match((await res.json()).message, /^the search is not reachable: /);
});

test('search switched off (no SEARCH_URL): 404, /v1/services does not name it, the rest as before', async () => {
  for (const service of [both, editorOnly]) {
    const services = await (await call(service, '/v1/services', {key: EDITOR_KEY, method: 'GET'})).json();
    assert.ok(!services.services.includes('search'));
    const res = await call(service, '/v1/search', {key: EDITOR_KEY, body: {query: 'typst'}});
    assert.equal(res.status, 404);
    assert.equal((await res.json()).message, 'search is not offered');
  }
  // An empty address, as compose sets nothing without ai/websearch.yml.
  const empty = await start({SEARCH_URL: ''});
  assert.equal((await call(empty, '/v1/search', {key: EDITOR_KEY, body: {query: 'typst'}})).status, 404);
  assert.match(empty.out, /offering chat, ocr, web_search, web_images with mistral-large-latest, research with mistral-large-latest, open to typst-editor, listening on \d+\n/);
});

test('search: needs the key of the editor; it is not open to Euro Office', async () => {
  const before = searches.length;
  for (const key of [undefined, 'wrong']) {
    assert.equal((await call(searching, '/v1/search', {key, body: {query: 'typst'}})).status, 401);
  }
  const office = await call(searching, '/v1/search', {key: OFFICE_KEY, body: {query: 'typst'}});
  assert.equal(office.status, 403);
  assert.equal((await office.json()).message, 'search is not open to euro-office');
  assert.deepEqual((await (await call(searching, '/v1/services', {key: OFFICE_KEY, method: 'GET'})).json()).services, ['chat', 'ocr']);
  assert.equal(searches.length, before);
});

test('search: works without a key of Mistral, as the only service', async () => {
  const service = await start({SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`, MISTRAL_API_KEY: ''});
  assert.match(service.out, /offering search \(LLM_MISTRAL_API_KEY is not set\), open to typst-editor/);
  assert.deepEqual((await (await call(service, '/v1/services', {key: EDITOR_KEY, method: 'GET'})).json()).services, ['search']);
  assert.equal((await call(service, '/v1/search', {key: EDITOR_KEY, body: {query: 'typst'}})).status, 200);
  assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 404);
});

test('search: the terms are not logged', async () => {
  const res = await call(searching, '/v1/search?q=ganz-geheim', {key: EDITOR_KEY, body: {query: 'ganz-geheim'}});
  assert.equal(res.status, 200);
  await logged(searching, 'POST /llm/mistral/v1/search 200');
  assert.match(searching.out, /POST \/llm\/mistral\/v1\/search 200 \d+ms typst-editor\n/);
  await call(impatient, '/v1/search', {key: EDITOR_KEY, body: {query: 'slow'}});
  await logged(impatient, 'POST /llm/mistral/v1/search 504');
  for (const service of [searching, impatient]) {
    assert.doesNotMatch(service.out + service.err, /ganz-geheim|slow|tabelle|many|nothing/);
  }
});
