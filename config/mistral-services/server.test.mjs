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
/** Set by a test: the mock reports usage as Mistral does (see usageOf). */
let reportUsage = false;

/** What Mistral reports with an answer of the endpoint: tokens, searches of its web search, pages. */
function usageOf(path) {
  if (!reportUsage) return {};
  if (path === '/v1/ocr') return {usage_info: {pages_processed: 3, doc_size_bytes: 4}};
  if (path === '/v1/conversations') {
    return {usage: {prompt_tokens: 20, completion_tokens: 30, total_tokens: 50, connector_tokens: 5, connectors: {web_search: 2}}};
  }
  return {usage: {prompt_tokens: 11, completion_tokens: 7, total_tokens: 18}};
}

const mistral = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  const body = raw ? JSON.parse(raw) : undefined;
  received.push({method: req.method, path: req.url, authorization: req.headers.authorization, body});
  // The Files API and the addresses of images (see imageScript).
  if (req.method !== 'POST') return filesAndImages(req, res);
  if (body.tools?.[0]?.type === 'image_generation') return imageScript(body, res);
  // An error of Mistral, by the status the first message of the user names.
  const status = /^status:(\d+)$/.exec(body.messages?.find((message) => message.role === 'user')?.content)?.[1];
  if (status) return failure(Number(status), res);
  // A model that asks for tools, by the script the first message of the user names.
  const script = /^tools:(\w+)$/.exec(body.messages?.find((message) => message.role === 'user')?.content)?.[1];
  if (script) return toolScript(script, body, res);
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
    // The usage comes with the last event, cut in two pieces.
    if (reportUsage) {
      const last = `data: ${JSON.stringify({choices: [], ...usageOf(req.url)})}\n\n`;
      res.write(last.slice(0, 30));
      await new Promise((resolve) => setTimeout(resolve, 20));
      res.write(last.slice(30));
    }
    res.end('data: [DONE]\n\n');
    return;
  }
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({id: 'mock', path: req.url, ...usageOf(req.url)}));
});

/** Mistral's errors as it sends them: a validation error (422), its own shape, and the text of a proxy on the way. */
function failure(status, res) {
  if (status === 422) {
    res.writeHead(422, {'Content-Type': 'application/json'});
    const detail = [{type: 'missing', loc: ['body', 'messages'], msg: 'Field required'}, {type: 'x', loc: ['body'], msg: 'Input should be valid'}];
    res.end(JSON.stringify({object: 'error', message: {detail}, type: 'invalid_request_message_error', param: null, code: '3051'}));
  } else if (status === 400) {
    res.writeHead(400, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({object: 'error', message: 'x'.repeat(800), type: 'invalid_request_error', param: null, code: null}));
  } else if (status === 503) {
    res.writeHead(503, {'Content-Type': 'text/plain'});
    res.end('upstream connect error');
  } else {
    res.writeHead(status, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({object: 'error', message: 'Service unavailable, please retry', type: 'internal_server_error', param: null, code: '1000'}));
  }
}

// An image as Mistral's tool delivers it: a PNG (its first bytes are enough for the check).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('mock image')]);
/** Set by a test: the status the mock answers the deletion of a file with. */
let deleteStatus = 200;

/** GET and DELETE: the files of Mistral (/v1/files/<id>/content, /v1/files/<id>) and an image at an address. */
function filesAndImages(req, res) {
  if (req.method === 'GET' && /^\/(v1\/files\/file-\w+\/content|images\/generated\.png)$/.test(req.url)) {
    res.writeHead(200, {'Content-Type': 'application/octet-stream'});
    return res.end(req.url.includes('file-text') ? Buffer.from('no image') : PNG);
  }
  if (req.method === 'GET' && req.url === '/images/moved') {
    res.writeHead(302, {Location: 'https://example.org/image.png'});
    return res.end();
  }
  if (req.method === 'DELETE' && /^\/v1\/files\/file-\w+$/.test(req.url)) {
    res.writeHead(deleteStatus, {'Content-Type': 'application/json'});
    return res.end(JSON.stringify({id: req.url.split('/').at(-1), object: 'file', deleted: deleteStatus === 200}));
  }
  res.writeHead(404, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({object: 'error', message: 'not found'}));
}

/**
 * The answer of the conversations API with the tool image_generation, by the
 * script the description names ("image:<script>"): the image as a file (as
 * documented), as an address in info.result (Mistral Large 4), at a foreign
 * address, no image, or an error.
 */
function imageScript(body, res) {
  const script = /image:(\w+)/.exec(body.inputs)?.[1];
  if (script === 'invalid') return failure(422, res);
  if (script === 'hang') {
    res.on('close', () => mistralGivenUp++);
    return;
  }
  const own = `http://127.0.0.1:${mistral.address().port}`;
  const execution = (info) => ({object: 'entry', type: 'tool.execution', name: 'image_generation', arguments: '{}', info});
  const message = (content) => ({object: 'entry', type: 'message.output', role: 'assistant', model: body.model, content});
  const file = (id) => ({type: 'tool_file', tool: 'image_generation', file_id: id, file_name: 'image_generated_0', file_type: 'png'});
  const outputs = {
    file: [execution({}), message([{type: 'text', text: 'Here is the image.'}, file('file-one')])],
    files: [execution({}), message([file('file-one'), file('file-two')])],
    text: [execution({}), message([file('file-text')])],
    url: [execution({result: JSON.stringify({url: `${own}/images/generated.png`})}), message('Done.')],
    foreign: [execution({result: JSON.stringify({url: 'https://example.org/image.png'})}), message('Done.')],
    moved: [execution({result: JSON.stringify({url: `${own}/images/moved`})}), message('Done.')],
    none: [message([{type: 'text', text: 'I cannot draw this, sorry.'}])],
  }[script] ?? [];
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({object: 'conversation.response', conversation_id: 'conv-1', outputs, usage: {prompt_tokens: 9, completion_tokens: 3, total_tokens: 12, connectors: {image_generation: 1}}}));
}

/** The requests of the tool scripts Mistral never answered and the caller gave up. */
let mistralGivenUp = 0;

const SEARCH_CALL = {name: 'web_search', args: {query: 'typst'}};
const MACRO_CALL = {name: 'writeMacro', args: {code: 'x'}};
const SKILL_CALL = {name: 'load_skill', args: {name: 'arbeitsanweisung'}};

/**
 * The answers of a model that uses tools, by the rounds already in the
 * messages: {content, calls: [{name, args}], pieces} (pieces: the calls of a
 * stream come in parts, name first and the arguments in two halves, as other
 * providers send them; Mistral sends whole calls).
 */
const TOOL_SCRIPTS = {
  once: (round) => (round ? {content: 'Done, see [Title 1](https://example.org/1).'} : {content: 'Let me look. ', calls: [SEARCH_CALL]}),
  twice: (round) => (round < 2 ? {content: `Round ${round}. `, calls: [SEARCH_CALL], pieces: round === 1} : {content: 'Done.'}),
  always: (round, body) => (body.tool_choice === 'none' ? {content: 'What I have.'} : {calls: [SEARCH_CALL, {name: 'web_search', args: {query: 'more'}}]}),
  mixed: (round) => (round ? {content: 'Now the macro.', calls: [MACRO_CALL]} : {content: 'Both. ', calls: [MACRO_CALL, SEARCH_CALL]}),
  broken: (round) => (round ? {content: 'Without the search.'} : {calls: [{name: 'web_search', args: {query: 'broken'}}, {name: 'web_search', args: {}}]}),
  slow: () => ({calls: [{name: 'web_search', args: {query: 'slow'}}]}),
  hang: (round) => (round ? undefined : {content: 'Wait. ', calls: [SEARCH_CALL]}),
  fails: (round) => (round ? {status: 500} : {content: 'Wait. ', calls: [SEARCH_CALL]}),
  skill: (round) => (round ? {content: 'Written as the skill says.'} : {content: 'One moment. ', calls: [SKILL_CALL]}),
  // Unknown, not for Euro Office, no name; the fourth call is over the limit.
  noskill: (round) =>
    round
      ? {content: 'Without a skill.'}
      : {calls: [{name: 'load_skill', args: {name: 'gibt-es-nicht'}}, {name: 'load_skill', args: {name: 'praesentation'}}, {name: 'load_skill', args: {}}, SKILL_CALL]},
  both: (round) => (round ? {content: 'Done with both.'} : {content: 'Skill and search. ', calls: [SKILL_CALL, SEARCH_CALL]}),
};

function toolScript(script, body, res) {
  const round = body.messages.filter((message) => message.role === 'assistant' && message.tool_calls?.length).length;
  const answer = TOOL_SCRIPTS[script](round, body);
  if (!answer) {
    res.on('close', () => mistralGivenUp++);
    return;
  }
  if (answer.status) {
    res.writeHead(answer.status, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({object: 'error', message: 'mock failure'}));
    return;
  }
  const calls = (answer.calls ?? []).map(({name, args}, index) => ({id: `call${round}${index}`, function: {name, arguments: JSON.stringify(args)}, index}));
  const finish = calls.length ? 'tool_calls' : 'stop';
  const usage = {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2};
  if (!body.stream) {
    const message = {role: 'assistant', content: answer.content ?? '', ...(calls.length ? {tool_calls: calls} : {})};
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({id: `round${round}`, choices: [{index: 0, message, finish_reason: finish}], usage}));
    return;
  }
  // The usage stands next to the choices, as Mistral sends it.
  const event = (delta, {usage, ...more} = {}) => `data: ${JSON.stringify({id: `round${round}`, choices: [{index: 0, delta, ...more}], ...(usage ? {usage} : {})})}\n\n`;
  res.writeHead(200, {'Content-Type': 'text/event-stream'});
  res.write(event({role: 'assistant', content: ''}));
  if (answer.content) res.write(event({content: answer.content}));
  if (answer.pieces) {
    for (const {id, index, function: fn} of calls) {
      const half = Math.ceil(fn.arguments.length / 2);
      res.write(event({tool_calls: [{index, id, type: 'function', function: {name: fn.name, arguments: ''}}]}));
      res.write(event({tool_calls: [{index, function: {arguments: fn.arguments.slice(0, half)}}]}));
      res.write(event({tool_calls: [{index, function: {arguments: fn.arguments.slice(half)}}]}));
    }
    res.write(event({}, {finish_reason: finish}));
  } else {
    res.write(event({content: '', ...(calls.length ? {tool_calls: calls} : {})}, {finish_reason: finish, usage}));
  }
  res.end('data: [DONE]\n\n');
}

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
  assert.deepEqual((await services.json()).services, ['chat', 'ocr', 'images']);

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
  assert.match(
    empty.out,
    /offering chat, ocr, web_search, web_images, images with mistral-large-latest, research with mistral-large-latest, images with mistral-large-latest, open to typst-editor, listening on \d+\n/,
  );
});

test('search: needs the key of the editor; it is not open to Euro Office', async () => {
  const before = searches.length;
  for (const key of [undefined, 'wrong']) {
    assert.equal((await call(searching, '/v1/search', {key, body: {query: 'typst'}})).status, 401);
  }
  const office = await call(searching, '/v1/search', {key: OFFICE_KEY, body: {query: 'typst'}});
  assert.equal(office.status, 403);
  assert.equal((await office.json()).message, 'search is not open to euro-office');
  assert.deepEqual((await (await call(searching, '/v1/services', {key: OFFICE_KEY, method: 'GET'})).json()).services, ['chat', 'ocr', 'images']);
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

// --- Tools of the server: the web search for Euro Office --------------------------

const WEB_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Searches the web and returns a few hits, each with title, address (url) and a short excerpt. ' +
      'Use it for current facts and for what you do not know for sure. ' +
      'In your answer, name the sources you used with title and address.',
    parameters: {
      type: 'object',
      properties: {query: {type: 'string', description: 'The search terms, a few words as for a search engine.'}},
      required: ['query'],
    },
  },
};
const MACRO_TOOL = {type: 'function', function: {name: 'writeMacro', parameters: {}}};
const HITS = {
  results: [
    {title: 'Title 1', url: 'https://example.org/1', snippet: 'Excerpt 1'},
    {title: 'Title 2', url: 'https://example.org/2', snippet: 'Excerpt 2'},
  ],
};

const toolChat = (script, more = {}) => ({messages: [{role: 'user', content: `tools:${script}`}], ...more});

/** The events of a stream as the caller got it: the parsed ones, their text, and whether it ended with [DONE]. */
function streamed(text) {
  const data = text.split('\n\n').filter(Boolean).map((event) => event.replace(/^data: /, ''));
  const events = data.filter((entry) => entry !== '[DONE]').map((entry) => JSON.parse(entry));
  return {
    events,
    done: data.at(-1) === '[DONE]' && data.indexOf('[DONE]') === data.length - 1,
    content: events.map((event) => event.choices?.[0]?.delta?.content ?? '').join(''),
    calls: events.flatMap((event) => event.choices?.[0]?.delta?.tool_calls ?? []),
    finish: events.map((event) => event.choices?.[0]?.finish_reason).filter(Boolean),
  };
}

/** The rounds of the last request: the bodies Mistral got since `from`. */
const rounds = (from) => received.slice(from).map((entry) => entry.body);

test('tools: euro-office gets web_search next to its own tools; an answer without a call passes as it is', async () => {
  assert.match(searching.out, /mistral-services: tools for euro-office: web_search \(at most 5 a request\), at most 5 rounds\n/);
  const asked = searches.length;
  const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {id: 'mock', path: '/v1/chat/completions'});
  assert.deepEqual(received.at(-1).body, {model: 'mistral-large-latest', messages: CHAT.messages, stream: false, tools: [WEB_SEARCH_TOOL]});

  // A tool of the caller with the same name: the server's wins. The others stay, in front.
  const mine = {type: 'function', function: {name: 'web_search', description: 'of the caller', parameters: {}}};
  await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: {...CHAT, tools: [mine, MACRO_TOOL], tool_choice: 'auto'}});
  assert.deepEqual(received.at(-1).body.tools, [MACRO_TOOL, WEB_SEARCH_TOOL]);
  assert.equal(received.at(-1).body.tool_choice, 'auto');

  // A stream: every event as Mistral sent it, with [DONE] once at the end.
  streamGate = undefined;
  const stream = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: {...CHAT, stream: true}});
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(await stream.text(), 'data: {"choices":[{"delta":{"content":"one"}}]}\n\ndata: {"choices":[{"delta":{"content":"two"}}]}\n\ndata: [DONE]\n\n');
  assert.equal(searches.length, asked);
});

test('tools: one search round, without streaming: the server searches and asks again, the caller gets the answer only', async () => {
  const [from, asked] = [received.length, searches.length];
  const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('once')});
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.equal(answer.id, 'round1');
  assert.deepEqual(answer.choices, [{index: 0, message: {role: 'assistant', content: 'Done, see [Title 1](https://example.org/1).'}, finish_reason: 'stop'}]);

  assert.equal(searches.length, asked + 1);
  assert.equal(searches.at(-1).form.q, 'typst');
  const [first, second] = rounds(from);
  assert.equal(rounds(from).length, 2);
  assert.deepEqual(first.messages, toolChat('once').messages);
  // The second request: the first with the call of the model and its result behind it.
  assert.deepEqual(second, {
    ...first,
    messages: [
      ...first.messages,
      {role: 'assistant', content: 'Let me look. ', tool_calls: [{id: 'call00', function: {name: 'web_search', arguments: '{"query":"typst"}'}, index: 0}]},
      {role: 'tool', tool_call_id: 'call00', name: 'web_search', content: JSON.stringify(HITS)},
    ],
  });
});

test('tools: one search round as a stream: one continuous stream without the call', async () => {
  const [from, asked] = [received.length, searches.length];
  const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('once', {stream: true})});
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const stream = streamed(await res.text());
  assert.ok(stream.done);
  assert.equal(stream.content, 'Let me look. Done, see [Title 1](https://example.org/1).');
  assert.deepEqual(stream.calls, []);
  assert.deepEqual(stream.finish, ['stop']);
  assert.equal(searches.length, asked + 1);
  const [first, second] = rounds(from);
  assert.equal(second.stream, true);
  assert.deepEqual(second.messages.slice(first.messages.length), [
    {role: 'assistant', content: 'Let me look. ', tool_calls: [{id: 'call00', type: 'function', function: {name: 'web_search', arguments: '{"query":"typst"}'}}]},
    {role: 'tool', tool_call_id: 'call00', name: 'web_search', content: JSON.stringify(HITS)},
  ]);
});

test('tools: several search rounds, with and without streaming; calls that arrive in pieces are put together', async () => {
  for (const stream of [false, true]) {
    const [from, asked] = [received.length, searches.length];
    const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('twice', {stream})});
    assert.equal(res.status, 200);
    if (stream) {
      const got = streamed(await res.text());
      assert.ok(got.done);
      assert.equal(got.content, 'Round 0. Round 1. Done.');
      assert.deepEqual(got.calls, []);
      assert.deepEqual(got.finish, ['stop']);
    } else {
      assert.equal((await res.json()).choices[0].message.content, 'Done.');
    }
    assert.equal(searches.length, asked + 2);
    const third = rounds(from)[2];
    assert.equal(rounds(from).length, 3);
    assert.deepEqual(third.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant', 'tool']);
    assert.equal(third.messages[3].tool_calls[0].function.arguments, '{"query":"typst"}');
    assert.equal(third.messages[3].tool_calls[0].function.name, 'web_search');
    assert.deepEqual(third.messages[4], {role: 'tool', tool_call_id: 'call10', name: 'web_search', content: JSON.stringify(HITS)});
  }
});

test('tools: the rounds and the searches of a request are limited', async () => {
  const service = await start({SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`, EURO_OFFICE_KEY: OFFICE_KEY, TOOL_ROUNDS: '2', TOOL_SEARCHES: '3'});
  assert.match(service.out, /tools for euro-office: web_search \(at most 3 a request\), at most 2 rounds\n/);
  for (const stream of [false, true]) {
    const [from, asked] = [received.length, searches.length];
    const res = await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('always', {stream, tool_choice: 'any'})});
    assert.equal(res.status, 200);
    if (stream) {
      const got = streamed(await res.text());
      assert.ok(got.done);
      assert.equal(got.content, 'What I have.');
      assert.deepEqual(got.calls, []);
    } else {
      assert.equal((await res.json()).choices[0].message.content, 'What I have.');
    }
    // Two rounds with two calls each: three searches, the fourth call gets the limit as its result.
    assert.equal(searches.length, asked + 3);
    const bodies = rounds(from);
    assert.equal(bodies.length, 3);
    // What the caller forces holds for the first round; the last one may not ask for tools.
    assert.deepEqual(bodies.map((body) => body.tool_choice), ['any', 'auto', 'none']);
    assert.deepEqual(bodies[2].tools, [WEB_SEARCH_TOOL]);
    const results = bodies[2].messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));
    assert.equal(results.length, 4);
    assert.deepEqual(results.slice(0, 3).map((result) => Object.keys(result)), [['results'], ['results'], ['results']]);
    assert.match(results[3].error, /^the limit of 3 calls of web_search for one request is reached/);
  }
});

test('tools: calls of the server and of the caller in one round: the search runs, the call of the caller goes back in a round of its own', async () => {
  for (const stream of [false, true]) {
    const [from, asked] = [received.length, searches.length];
    const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('mixed', {stream, tools: [MACRO_TOOL]})});
    assert.equal(res.status, 200);
    // What the caller gets: only its own call, as the model sent it in the second round.
    const macro = {id: 'call10', function: {name: 'writeMacro', arguments: '{"code":"x"}'}, index: 0};
    if (stream) {
      const got = streamed(await res.text());
      assert.ok(got.done);
      assert.equal(got.content, 'Both. Now the macro.');
      assert.deepEqual(got.calls, [macro]);
      assert.deepEqual(got.finish, ['tool_calls']);
    } else {
      const answer = await res.json();
      assert.deepEqual(answer.choices, [{index: 0, message: {role: 'assistant', content: 'Now the macro.', tool_calls: [macro]}, finish_reason: 'tool_calls'}]);
    }
    assert.equal(searches.length, asked + 1);
    const bodies = rounds(from);
    assert.equal(bodies.length, 2);
    // The second request: every call of the first round has a result, the caller's one that says it did not run.
    const added = bodies[1].messages.slice(bodies[0].messages.length);
    assert.deepEqual(added.map((message) => [message.role, message.name ?? message.tool_calls.map((entry) => entry.function.name)]), [
      ['assistant', ['writeMacro', 'web_search']],
      ['tool', 'writeMacro'],
      ['tool', 'web_search'],
    ]);
    assert.deepEqual(added.slice(1).map((message) => message.tool_call_id), ['call00', 'call01']);
    assert.equal(JSON.parse(added[1].content).status, 'not run yet');
    assert.deepEqual(JSON.parse(added[2].content), HITS);
  }
});

test('tools: a search that fails and a call without terms are results for the model, the answer goes on', async () => {
  const from = received.length;
  const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('broken')});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).choices[0].message.content, 'Without the search.');
  const results = rounds(from)[1].messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));
  assert.deepEqual(results, [{error: 'the search answers with status 500'}, {error: 'query must be a text'}]);
});

test('tools: an error of Mistral in a later round: its status without streaming, an error event in a stream', async () => {
  // Without streaming: Mistral's error with its status, for Euro Office with the field the plugin shows.
  const whole = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('fails')});
  assert.equal(whole.status, 500);
  assert.deepEqual(await whole.json(), {object: 'error', message: 'mock failure', error: {message: 'Mistral meldet einen Fehler (Status 500): mock failure', code: 500}});

  // In a running stream: an error event the plugin shows, whether it is the first object of a read (`error`)
  // or not (then the message comes as the last piece of the text).
  const res = await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('fails', {stream: true})});
  assert.equal(res.status, 200);
  const got = streamed(await res.text());
  assert.ok(!got.done);
  const shown = 'Mistral meldet einen Fehler (Status 500): mock failure';
  assert.equal(got.content, `Wait. \n\n${shown}`);
  assert.deepEqual(got.events.at(-1), {
    object: 'error',
    message: 'Mistral answers with status 500',
    type: 'mistral_services_error',
    code: 502,
    error: {message: shown, code: 502},
    choices: [{index: 0, delta: {content: `\n\n${shown}`}, finish_reason: 'stop'}],
  });
});

test('tools: a caller that gives up stops the running search and the running request at Mistral', async () => {
  const waitFor = async (changed) => {
    for (let tries = 0; tries < 100 && !changed(); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(changed());
  };
  for (const stream of [false, true]) {
    // During a search (SearXNG never answers "slow").
    const [searched, searchGivenUp] = [searches.length, searchesGivenUp];
    let abort = new AbortController();
    const post = (script) =>
      fetch(`${searching.base}/v1/chat/completions`, {
        method: 'POST',
        headers: {Authorization: `Bearer ${OFFICE_KEY}`, 'Content-Type': 'application/json'},
        body: JSON.stringify(toolChat(script, {stream})),
        signal: abort.signal,
      }).then((res) => res.text());
    let pending = post('slow');
    await waitFor(() => searches.length > searched);
    abort.abort();
    await assert.rejects(pending, {name: 'AbortError'});
    await waitFor(() => searchesGivenUp > searchGivenUp);

    // During the second request to Mistral, which never answers.
    const [from, hanging] = [received.length, mistralGivenUp];
    abort = new AbortController();
    pending = post('hang');
    await waitFor(() => received.length >= from + 2);
    abort.abort();
    await assert.rejects(pending, {name: 'AbortError'});
    await waitFor(() => mistralGivenUp > hanging);
  }
  // Nothing went on after the caller left, and the service still answers.
  const from = received.length;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(received.length, from);
  assert.equal((await call(searching, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('once')})).status, 200);
});

test('tools: without the search or with the switch off, the requests of Euro Office pass as before', async () => {
  const off = await start({SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`, EURO_OFFICE_KEY: OFFICE_KEY, EURO_OFFICE_WEB_SEARCH: 'false'});
  // `both` has no SEARCH_URL (no ai/websearch.yml).
  for (const service of [both, off]) {
    assert.doesNotMatch(service.out, /tools for/);
    const asked = searches.length;
    for (const stream of [false, true]) {
      const from = received.length;
      const res = await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('once', {stream, tools: [MACRO_TOOL]})});
      assert.equal(res.status, 200);
      const text = await res.text();
      // One request; the call of the model goes to the caller, whose tool it would be.
      assert.equal(rounds(from).length, 1);
      assert.deepEqual(rounds(from)[0].tools, [MACRO_TOOL]);
      const calls = stream ? streamed(text).calls : JSON.parse(text).choices[0].message.tool_calls;
      assert.deepEqual(calls.map((entry) => entry.function.name), ['web_search']);
    }
    assert.equal(searches.length, asked);
  }
  // The search itself stays closed to Euro Office with the switch off as with it on.
  assert.equal((await call(off, '/v1/search', {key: OFFICE_KEY, body: {query: 'typst'}})).status, 403);
});

test('tools: the requests of the typst-editor stay as they are, with the search switched on', async () => {
  assert.doesNotMatch(searching.out, /tools for typst-editor/);
  const asked = searches.length;
  // Without tools nothing is added.
  await call(searching, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT});
  assert.deepEqual(received.at(-1).body, {model: 'mistral-large-latest', messages: CHAT.messages, stream: false});
  // A tool of the editor named web_search stays its own: the call goes back to it, byte for byte.
  const mine = {type: 'function', function: {name: 'web_search', description: 'of the editor', parameters: {}}};
  for (const stream of [false, true]) {
    const from = received.length;
    const res = await call(searching, '/v1/chat/completions', {key: EDITOR_KEY, body: toolChat('once', {stream, tools: [mine]})});
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.equal(rounds(from).length, 1);
    assert.deepEqual(rounds(from)[0], {model: 'mistral-large-latest', ...toolChat('once'), stream, tools: [mine]});
    const call00 = {id: 'call00', function: {name: 'web_search', arguments: '{"query":"typst"}'}, index: 0};
    if (stream) {
      assert.equal(
        text,
        `data: ${JSON.stringify({id: 'round0', choices: [{index: 0, delta: {role: 'assistant', content: ''}}]})}\n\n` +
          `data: ${JSON.stringify({id: 'round0', choices: [{index: 0, delta: {content: 'Let me look. '}}]})}\n\n` +
          `data: ${JSON.stringify({id: 'round0', choices: [{index: 0, delta: {content: '', tool_calls: [call00]}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1, total_tokens: 2}})}\n\n` +
          'data: [DONE]\n\n',
      );
    } else {
      assert.deepEqual(JSON.parse(text).choices[0].message.tool_calls, [call00]);
    }
  }
  assert.equal(searches.length, asked);
});

test('tools: the log names the tool and the application, not the terms or the hits', async () => {
  await logged(searching, 'tool web_search ok');
  assert.match(searching.out, /tool web_search ok \d+ms euro-office\n/);
  assert.match(searching.out, /tool web_search failed \(the search answers with status 500\) \d+ms euro-office\n/);
  assert.doesNotMatch(searching.out + searching.err, /typst"|"query"|Title 1|example\.org|Excerpt|tools:/);
});

// --- Tools of the server: the skills for Euro Office ------------------------------

const LOAD_SKILL_TOOL = {
  type: 'function',
  function: {
    name: 'load_skill',
    description:
      'Returns the text of a skill: the instructions for a recurring task. ' +
      'The system message lists the skills with their names. Load a skill that fits the task before you start, and follow its text.',
    parameters: {
      type: 'object',
      properties: {name: {type: 'string', description: 'The name of the skill, as the list of the skills gives it.'}},
      required: ['name'],
    },
  },
};
// The skills of config/skills released for Euro Office; the others are for the typst-editor only.
const OFFICE_SKILLS = ['arbeitsanweisung', 'bedienungsanleitung', 'elektronik-dokumentation', 'montageanleitung', 'pruefanweisung'];
const UNKNOWN_SKILL = {error: 'unknown skill; the system message lists the skills that can be loaded'};

/** The skills of the repository, Euro Office switched on, no search. */
let skilled;

before(async () => {
  skilled = await start({SKILLS_DIR: SKILLS, EURO_OFFICE_KEY: OFFICE_KEY});
});

/** The lines of the catalog in a system message: [name, description] each. */
const catalog = (content) => [...content.matchAll(/^- ([a-z0-9-]+): (.*)$/gm)].map((line) => [line[1], line[2]]);

test('skills for euro-office: the catalog goes along in the system message, with the tool load_skill', async () => {
  assert.match(skilled.out, new RegExp(`mistral-services: skills for euro-office: ${OFFICE_SKILLS.join(', ')}\n`));
  assert.match(skilled.out, /tools for euro-office: load_skill \(at most 3 a request\), at most 5 rounds\n/);
  const {skills} = await (await call(skilled, '/v1/skills', {key: EDITOR_KEY, method: 'GET'})).json();

  // Without a system message the catalog becomes it.
  await call(skilled, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT});
  let body = received.at(-1).body;
  assert.deepEqual(body.tools, [LOAD_SKILL_TOOL]);
  assert.deepEqual(body.messages.slice(1), CHAT.messages);
  const [system] = body.messages;
  assert.equal(system.role, 'system');
  assert.match(system.content, /^Skills: .* call the tool load_skill with its name before you start .*\n- /);
  // Names and descriptions of the skills for Euro Office, none of those for the typst-editor only, no text of a skill.
  assert.deepEqual(catalog(system.content), OFFICE_SKILLS.map((name) => [name, skills.find((skill) => skill.name === name).description]));
  assert.doesNotMatch(system.content, /praesentation|dateien-|Das Dokument ist/);

  // A system message of the caller keeps its text, the catalog follows; with tools of the caller the note of the agent stands between.
  const messages = [{role: 'system', content: 'You are an assistant.'}, ...CHAT.messages];
  await call(skilled, '/v1/chat/completions', {key: OFFICE_KEY, body: {messages}});
  body = received.at(-1).body;
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].content, `You are an assistant.\n\n${system.content}`);
  await call(skilled, '/v1/chat/completions', {key: OFFICE_KEY, body: {messages, tools: [MACRO_TOOL]}});
  body = received.at(-1).body;
  assert.deepEqual(body.tools, [MACRO_TOOL, LOAD_SKILL_TOOL]);
  assert.match(body.messages[0].content, /^You are an assistant\.\n\nImages, charts and drawings /);
  assert.ok(body.messages[0].content.endsWith(`\n\n${system.content}`));
});

test('skills for euro-office: the model loads a skill with load_skill, the caller gets the answer only', async () => {
  const {text} = await (await call(skilled, '/v1/skills/arbeitsanweisung', {key: EDITOR_KEY, method: 'GET'})).json();
  for (const stream of [false, true]) {
    const from = received.length;
    const res = await call(skilled, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('skill', {stream})});
    assert.equal(res.status, 200);
    if (stream) {
      const got = streamed(await res.text());
      assert.ok(got.done);
      assert.equal(got.content, 'One moment. Written as the skill says.');
      assert.deepEqual(got.calls, []);
      assert.deepEqual(got.finish, ['stop']);
    } else {
      assert.deepEqual((await res.json()).choices, [{index: 0, message: {role: 'assistant', content: 'Written as the skill says.'}, finish_reason: 'stop'}]);
    }
    const [first, second] = rounds(from);
    assert.equal(rounds(from).length, 2);
    // The second request: the first with the call of the model and the text of the skill behind it.
    const added = second.messages.slice(first.messages.length);
    assert.deepEqual(added.map((message) => message.role), ['assistant', 'tool']);
    assert.equal(added[0].tool_calls[0].function.name, 'load_skill');
    assert.deepEqual(added[1], {role: 'tool', tool_call_id: 'call00', name: 'load_skill', content: JSON.stringify({name: 'arbeitsanweisung', text})});
    assert.match(text, /^Das Dokument ist eine Arbeitsanweisung/);
  }
  // The log names the tool and the application, not the skill's text.
  await logged(skilled, 'tool load_skill ok');
  assert.match(skilled.out, /tool load_skill ok \d+ms euro-office\n/);
  assert.doesNotMatch(skilled.out + skilled.err, /Das Dokument ist|tools:/);
});

test('skills for euro-office: an unknown skill, one that is not for Euro Office and a call without a name are errors for the model; the loads of a request are limited', async () => {
  const from = received.length;
  const res = await call(skilled, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('noskill')});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).choices[0].message.content, 'Without a skill.');
  const results = rounds(from)[1].messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));
  assert.deepEqual(results.slice(0, 3), [UNKNOWN_SKILL, UNKNOWN_SKILL, UNKNOWN_SKILL]);
  assert.match(results[3].error, /^the limit of 3 calls of load_skill for one request is reached/);
  // The editor reads the skill that is not for Euro Office as before.
  assert.equal((await call(skilled, '/v1/skills/praesentation', {key: EDITOR_KEY, method: 'GET'})).status, 200);
  // The name the model asked for is not logged.
  await logged(skilled, 'tool load_skill failed (unknown skill;');
  assert.doesNotMatch(skilled.out + skilled.err, /gibt-es-nicht/);
});

test('skills for euro-office: with the switch off or without a skill for Euro Office nothing is added', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(join(dir, 'nur-typst'));
  writeFileSync(join(dir, 'nur-typst', 'SKILL.md'), '---\nname: nur-typst\ndescription: Nur für den Editor.\nmetadata:\n  applications: typst-editor\n---\nText.\n');
  const services = await Promise.all([
    start({SKILLS_DIR: SKILLS, EURO_OFFICE_KEY: OFFICE_KEY, EURO_OFFICE_SKILLS: 'false'}),
    start({SKILLS_DIR: dir, EURO_OFFICE_KEY: OFFICE_KEY}),
  ]);
  // `both` has no skills at all.
  for (const service of [...services, both]) {
    assert.doesNotMatch(service.out, /skills for|tools for/);
    await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT});
    assert.deepEqual(received.at(-1).body.messages, CHAT.messages);
    assert.equal(received.at(-1).body.tools, undefined);
    // A call of load_skill goes to the caller, whose tool it would be.
    for (const stream of [false, true]) {
      const from = received.length;
      const res = await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('skill', {stream})});
      const text = await res.text();
      assert.equal(rounds(from).length, 1);
      assert.deepEqual(rounds(from)[0].messages, toolChat('skill').messages);
      const calls = stream ? streamed(text).calls : JSON.parse(text).choices[0].message.tool_calls;
      assert.deepEqual(calls.map((entry) => entry.function.name), ['load_skill']);
    }
  }
  // The endpoints of the skills do not depend on the switch.
  assert.equal((await call(services[0], '/v1/skills', {key: OFFICE_KEY, method: 'GET'})).status, 200);
});

test('skills for euro-office: the requests of the typst-editor stay as they are', async () => {
  assert.doesNotMatch(skilled.out, /for typst-editor/);
  await call(skilled, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT});
  assert.deepEqual(received.at(-1).body, {model: 'mistral-large-latest', messages: CHAT.messages, stream: false});
  // A tool of the editor named load_skill stays its own: one request, the call goes back to it.
  const mine = {type: 'function', function: {name: 'load_skill', description: 'of the editor', parameters: {}}};
  const messages = [{role: 'system', content: 'Of the editor.'}, ...toolChat('skill').messages];
  for (const stream of [false, true]) {
    const from = received.length;
    const res = await call(skilled, '/v1/chat/completions', {key: EDITOR_KEY, body: {messages, stream, tools: [mine]}});
    const text = await res.text();
    assert.equal(rounds(from).length, 1);
    assert.deepEqual(rounds(from)[0], {model: 'mistral-large-latest', messages, stream, tools: [mine]});
    const calls = stream ? streamed(text).calls : JSON.parse(text).choices[0].message.tool_calls;
    assert.deepEqual(calls, [{id: 'call00', function: {name: 'load_skill', arguments: '{"name":"arbeitsanweisung"}'}, index: 0}]);
  }
});

test('skills for euro-office: together with web_search in one request', async () => {
  const service = await start({SKILLS_DIR: SKILLS, SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`, EURO_OFFICE_KEY: OFFICE_KEY});
  assert.match(service.out, /tools for euro-office: web_search \(at most 5 a request\), load_skill \(at most 3 a request\), at most 5 rounds\n/);
  for (const stream of [false, true]) {
    const [from, asked] = [received.length, searches.length];
    const res = await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('both', {stream, tools: [MACRO_TOOL]})});
    assert.equal(res.status, 200);
    if (stream) {
      const got = streamed(await res.text());
      assert.ok(got.done);
      assert.equal(got.content, 'Skill and search. Done with both.');
      assert.deepEqual(got.calls, []);
    } else {
      assert.equal((await res.json()).choices[0].message.content, 'Done with both.');
    }
    assert.equal(searches.length, asked + 1);
    const [first, second] = rounds(from);
    assert.equal(rounds(from).length, 2);
    assert.deepEqual(first.tools, [MACRO_TOOL, WEB_SEARCH_TOOL, LOAD_SKILL_TOOL]);
    assert.equal(catalog(first.messages[0].content).length, OFFICE_SKILLS.length);
    // Both calls of the round ran here: the skill and the hits go to the model together.
    const results = second.messages.slice(first.messages.length + 1);
    assert.deepEqual(results.map((message) => [message.role, message.name]), [['tool', 'load_skill'], ['tool', 'web_search']]);
    assert.equal(JSON.parse(results[0].content).name, 'arbeitsanweisung');
    assert.deepEqual(JSON.parse(results[1].content), HITS);
  }
});

test('skills for euro-office: the head names the applications; the catalog is limited in number and length', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'));
  after(() => rmSync(dir, {recursive: true, force: true}));
  const skill = (name, head, description = `Skill ${name}.`) => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${head}---\nText of ${name}.\n`);
  };
  // 22 skills without the field are for every application; the description of the first is too long for the catalog.
  for (let n = 1; n <= 22; n++) skill(`a${String(n).padStart(2, '0')}`, '', n === 1 ? `Lang  ${'x'.repeat(400)}` : undefined);
  skill('beide', 'metadata:\n  author: someone\n  applications: "euro-office, typst-editor"\nlicense: MIT\n');
  skill('nur-typst', 'metadata:\n  applications: typst-editor\n');
  // Not below metadata: no entry of ours.
  skill('woanders', 'other:\n  applications: nobody\n');
  skill('unbekannt', 'metadata:\n  applications: euro-ofice\n');
  skill('leer', 'metadata:\n  applications:\n');

  const service = await start({SKILLS_DIR: dir, EURO_OFFICE_KEY: OFFICE_KEY});
  assert.match(service.err, /skill "unbekannt" skipped: unknown application "euro-ofice" in metadata; known are typst-editor, euro-office\n/);
  assert.match(service.err, /skill "leer" skipped: applications in metadata names no application\n/);
  assert.doesNotMatch(service.err, /"(a\d\d|beide|nur-typst|woanders)" skipped/);
  assert.match(service.out, /skills for euro-office: a01, .*a22, beide, woanders \(only the first 20 are in the catalog\)\n/);
  // The endpoints hand out every skill, with the fields as before.
  const {skills} = await (await call(service, '/v1/skills', {key: OFFICE_KEY, method: 'GET'})).json();
  assert.equal(skills.length, 25);
  assert.deepEqual(await (await call(service, '/v1/skills/nur-typst', {key: EDITOR_KEY, method: 'GET'})).json(), {name: 'nur-typst', description: 'Skill nur-typst.', text: 'Text of nur-typst.'});

  await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT});
  const lines = catalog(received.at(-1).body.messages[0].content);
  assert.deepEqual(lines.map(([name]) => name), Array.from({length: 20}, (_, n) => `a${String(n + 1).padStart(2, '0')}`));
  assert.equal(lines[0][1], `Lang ${'x'.repeat(294)}…`);
  assert.equal(lines[0][1].length, 300);
  assert.equal(lines[1][1], 'Skill a02.');
  assert.ok(received.at(-1).body.messages[0].content.length < 1200);
});

// --- Limit and counters -----------------------------------------------------------

/** GET /metrics at the root of the service, as the monitoring fetches it; `value` reads one counter (0 when it is not there). */
async function metricsOf(service) {
  const res = await fetch(new URL('/metrics', service.base));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/plain; version=0\.0\.4/);
  const text = await res.text();
  const value = (counter, labels = {}) => {
    const line = `mistral_services_${counter}{${Object.entries(labels).map(([label, entry]) => `${label}="${entry}"`).join(',')}} `;
    const found = text.split('\n').find((entry) => entry.startsWith(line));
    return found ? Number(found.slice(line.length)) : 0;
  };
  return {text, value};
}

test('metrics: requests, tokens, pages and searches are counted, with and without streaming; the stream stays as it is', async () => {
  const service = await start({SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`, EURO_OFFICE_KEY: OFFICE_KEY, MISTRAL_OCR_MODEL: 'ocr-model', MISTRAL_SEARCH_MODEL: 'search-model'});
  const plain = await start({EURO_OFFICE_KEY: OFFICE_KEY, EURO_OFFICE_MODEL: 'office-model:'});
  reportUsage = true;
  after(() => (reportUsage = false));
  streamGate = undefined;
  const editor = {application: 'typst-editor', service: 'chat', model: 'mistral-large-latest'};
  const secret = {messages: [{role: 'user', content: 'ganz-geheim'}]};

  // Without streaming.
  assert.deepEqual(await (await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: secret})).json(), {id: 'mock', path: '/v1/chat/completions', usage: {prompt_tokens: 11, completion_tokens: 7, total_tokens: 18}});
  await logged(service, 'POST /llm/mistral/v1/chat/completions 200');
  let {value} = await metricsOf(service);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'chat', status: 200}), 1);
  assert.equal(value('tokens_total', {...editor, direction: 'input'}), 11);
  assert.equal(value('tokens_total', {...editor, direction: 'output'}), 7);

  // As a stream: the usage is read from the last event, the caller gets the stream unchanged.
  const stream = await (await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: {...secret, stream: true}})).text();
  assert.equal(
    stream,
    'data: {"choices":[{"delta":{"content":"one"}}]}\n\ndata: {"choices":[{"delta":{"content":"two"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18}}\n\ndata: [DONE]\n\n',
  );
  // The document service: pages. Mistral's web search as a stream: tokens and the searches it reports.
  assert.equal((await call(service, '/v1/ocr', {key: EDITOR_KEY, body: OCR})).status, 200);
  await (await call(service, '/v1/conversations', {key: EDITOR_KEY, body: {inputs: 'streng-vertraulich', stream: true}})).text();
  // The search of this server: once by the editor, once by the model for Euro Office (two rounds at Mistral, one request).
  assert.equal((await call(service, '/v1/search', {key: EDITOR_KEY, body: {query: 'streng-vertraulich'}})).status, 200);
  for (const more of [{}, {stream: true}]) {
    assert.equal((await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('once', more)})).status, 200);
  }
  // Not counted as a service: no key, a wrong path. Counted with its status: a refusal.
  assert.equal((await call(service, '/v1/chat/completions', {body: CHAT})).status, 401);
  assert.equal((await call(service, '/v1/models', {key: EDITOR_KEY, method: 'GET'})).status, 404);
  assert.equal((await call(service, '/v1/search', {key: OFFICE_KEY, body: {query: 'x'}})).status, 403);
  assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: {}})).status, 400);
  await logged(service, 'POST /llm/mistral/v1/chat/completions 400');

  const metrics = await metricsOf(service);
  ({value} = metrics);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'chat', status: 200}), 2);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'chat', status: 400}), 1);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'ocr', status: 200}), 1);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'web_search', status: 200}), 1);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'search', status: 200}), 1);
  assert.equal(value('requests_total', {application: 'euro-office', service: 'search', status: 403}), 1);
  // The rounds in between are no requests of the caller; their tokens count.
  assert.equal(value('requests_total', {application: 'euro-office', service: 'chat', status: 200}), 2);
  const office = {application: 'euro-office', service: 'chat', model: 'mistral-large-latest'};
  assert.equal(value('tokens_total', {...office, direction: 'input'}), 4);
  assert.equal(value('tokens_total', {...office, direction: 'output'}), 4);
  assert.equal(value('tokens_total', {...editor, direction: 'input'}), 22);
  assert.equal(value('tokens_total', {...editor, direction: 'output'}), 14);
  const research = {application: 'typst-editor', service: 'web_search', model: 'search-model'};
  assert.equal(value('tokens_total', {...research, direction: 'input'}), 20);
  assert.equal(value('tokens_total', {...research, direction: 'output'}), 30);
  assert.equal(value('ocr_pages_total', {application: 'typst-editor', model: 'ocr-model'}), 3);
  assert.equal(value('searches_total', {application: 'typst-editor', service: 'web_search'}), 2);
  assert.equal(value('searches_total', {application: 'typst-editor', service: 'search'}), 1);
  assert.equal(value('searches_total', {application: 'euro-office', service: 'chat'}), 2);
  // A chat answer reports no searches: none are counted for it.
  assert.equal(value('searches_total', {application: 'typst-editor', service: 'chat'}), 0);
  assert.ok(value('request_duration_seconds_total', {application: 'typst-editor', service: 'chat', status: 200}) > 0);
  assert.equal(value('rejected_total', {application: 'typst-editor', service: 'chat'}), 0);
  // Prometheus text format, and nothing of the requests in it: no contents, no terms, no keys.
  for (const line of metrics.text.trimEnd().split('\n')) {
    assert.match(line, /^(# (HELP|TYPE) mistral_services_\w+ .+|mistral_services_\w+\{(\w+="[\w.-]+",?)+\} [\d.e+-]+)$/);
  }
  assert.doesNotMatch(metrics.text + service.out + service.err, /geheim|vertraulich|tools:|Title 1|example\.org|test-key/);
  assert.doesNotMatch(service.out, /\/metrics/);

  // Euro Office without tools of the server: plain text, as a stream and whole.
  for (const more of [{}, {stream: true}]) {
    const res = await call(plain, '/v1/chat/completions', {key: OFFICE_KEY, body: {...CHAT, ...more}});
    assert.match(await res.text(), /"usage":\{"prompt_tokens":11/);
  }
  const model = {application: 'euro-office', service: 'chat', model: 'office-model'};
  assert.equal((await metricsOf(plain)).value('tokens_total', {...model, direction: 'input'}), 22);
  assert.equal((await metricsOf(plain)).value('tokens_total', {...model, direction: 'output'}), 14);
});

test('metrics: not reachable below the prefix, where the OpenCloud proxy hands requests on', async () => {
  assert.equal((await call(both, '/metrics', {method: 'GET'})).status, 401);
  for (const key of [EDITOR_KEY, OFFICE_KEY]) assert.equal((await call(both, '/metrics', {key, method: 'GET'})).status, 404);
  assert.equal((await fetch(new URL('/metrics', both.base), {method: 'POST'})).status, 404);
  // At the root, in the Docker network: without a key, as the monitoring fetches it.
  assert.match((await metricsOf(both)).text, /^# HELP mistral_services_requests_total /);
});

test('limit: the requests of a minute are limited for each application; 429 with Retry-After, then it recovers', async () => {
  const WINDOW = 1500;
  const service = await start({MISTRAL_RPM: '2', RATE_WINDOW_MS: String(WINDOW), EURO_OFFICE_KEY: OFFICE_KEY, SEARCH_URL: `http://127.0.0.1:${searxng.address().port}`});
  assert.match(service.out, /at most 2 requests a minute for each application\n/);
  const began = Date.now();
  for (let n = 0; n < 2; n++) assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 200);
  const asked = received.length;
  // Over the limit, whatever the service: refused in the shape of Mistral's errors, nothing reaches Mistral.
  for (const [path, body] of [['/v1/chat/completions', CHAT], ['/v1/ocr', OCR]]) {
    const res = await call(service, path, {key: EDITOR_KEY, body});
    assert.equal(res.status, 429);
    const wait = Number(res.headers.get('retry-after'));
    assert.ok(Number.isInteger(wait) && wait >= 1 && wait <= 2, `Retry-After ${res.headers.get('retry-after')}`);
    const error = await res.json();
    assert.deepEqual({...error, message: ''}, {object: 'error', message: '', type: 'mistral_services_error', code: 429});
    assert.match(error.message, /^the limit of 2 requests a minute for typst-editor is reached; try again in \d s$/);
  }
  assert.equal(received.length, asked);
  // What does not go to Mistral or the search is not limited.
  assert.equal((await call(service, '/v1/services', {key: EDITOR_KEY, method: 'GET'})).status, 200);
  // The other application has its own count. The rounds of the tool loop are one request.
  assert.equal((await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: toolChat('twice')})).status, 200);
  assert.equal(received.length, asked + 3);
  assert.equal((await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT})).status, 200);
  if (Date.now() - began < WINDOW) assert.equal((await call(service, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT})).status, 429);

  await logged(service, 'POST /llm/mistral/v1/ocr 429');
  const {value} = await metricsOf(service);
  assert.equal(value('rejected_total', {application: 'typst-editor', service: 'chat'}), 1);
  assert.equal(value('rejected_total', {application: 'typst-editor', service: 'ocr'}), 1);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'chat', status: 429}), 1);
  assert.equal(value('requests_total', {application: 'typst-editor', service: 'chat', status: 200}), 2);

  // After the window the editor may ask again.
  await new Promise((resolve) => setTimeout(resolve, WINDOW + 100 - (Date.now() - began)));
  assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 200);
});

test('limit: without LLM_MISTRAL_RPM, or with a value that is no number, there is none', async () => {
  const service = await start({MISTRAL_RPM: 'viele'});
  assert.doesNotMatch(service.out, /requests a minute/);
  for (let n = 0; n < 5; n++) assert.equal((await call(service, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 200);
});

// --- Images for Euro Office ---------------------------------------------------------

/** The request of the AI plugin of Euro Office for an image (provider.js, getImageGeneration: the height is its width). */
const imageAsk = (prompt, more = {}) => ({model: 'mistral-images', width: 1024, height: 1024, n: 1, response_format: 'b64_json', prompt, ...more});
/** The requests Mistral got since `from`, as "METHOD path". */
const paths = (from) => received.slice(from).map(({method, path}) => `${method} ${path}`);

let imaging;

test('images: the request of the plugin becomes a conversation with the tool image_generation; the file is downloaded and deleted', async () => {
  imaging = await start({EURO_OFFICE_KEY: OFFICE_KEY, MISTRAL_IMAGE_MODEL: 'image-model'});
  assert.match(imaging.out, /offering chat, ocr, web_search, web_images, images with mistral-large-latest, research with mistral-large-latest, images with image-model, open to/);
  assert.deepEqual((await (await call(imaging, '/v1/services', {key: OFFICE_KEY, method: 'GET'})).json()).services, ['chat', 'ocr', 'images']);

  const from = received.length;
  const began = Math.floor(Date.now() / 1000);
  // What the request names besides prompt, width and height is ignored: one image, the model of the server, no stored conversation.
  const extra = {model: 'other-model', n: 4, quality: 'high', tools: [{type: 'web_search'}], store: true, stream: true};
  const res = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Ein Leuchtturm im Sturm image:file', extra)});
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.deepEqual(answer, {created: answer.created, data: [{b64_json: PNG.toString('base64')}]});
  assert.ok(answer.created >= began && answer.created <= Math.ceil(Date.now() / 1000));
  // The raw Base64 of a PNG, which the plugin recognises by its start.
  assert.ok(answer.data[0].b64_json.startsWith('iVBOR'));

  assert.deepEqual(paths(from), ['POST /v1/conversations', 'GET /v1/files/file-one/content', 'DELETE /v1/files/file-one']);
  assert.ok(received.slice(from).every((entry) => entry.authorization === `Bearer ${PROVIDER_KEY}`));
  const {inputs, ...rest} = received[from].body;
  assert.deepEqual(rest, {model: 'image-model', tools: [{type: 'image_generation'}], store: false, stream: false});
  assert.match(inputs, /^Erzeuge mit dem Werkzeug zur Bilderzeugung genau ein Bild nach der Beschreibung unten, quadratisch, etwa 1024 × 1024 Pixel\. /);
  assert.match(inputs, /Eine Antwort in Textform ist nicht nötig/);
  assert.match(inputs, /\n\nBeschreibung:\nEin Leuchtturm im Sturm image:file$/);

  // Width and height are only a hint for the format; what is no number gives none.
  await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: {prompt: 'Breit image:file', width: 1600, height: 900}});
  assert.match(received.findLast((entry) => entry.path === '/v1/conversations').body.inputs, /unten, im Querformat, etwa 1600 × 900 Pixel\./);
  await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: {prompt: 'Hoch image:file', width: 600, height: 1000}});
  assert.match(received.findLast((entry) => entry.path === '/v1/conversations').body.inputs, /im Hochformat, etwa 600 × 1000 Pixel/);
  await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: {prompt: 'Ohne image:file', width: 'groß', height: 1e9}});
  assert.match(received.findLast((entry) => entry.path === '/v1/conversations').body.inputs, /Beschreibung unten\. Erzeuge nur/);

  // Several files: the first is the image, every one is deleted.
  const several = received.length;
  assert.equal((await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Zwei image:files')})).status, 200);
  assert.deepEqual(paths(several), ['POST /v1/conversations', 'GET /v1/files/file-one/content', 'DELETE /v1/files/file-one', 'DELETE /v1/files/file-two']);

  // Counted: the requests, the images and the tokens of the conversations. Nothing of the description is logged.
  await logged(imaging, 'POST /llm/mistral/v1/images/generations 200');
  const {value, text} = await metricsOf(imaging);
  assert.equal(value('requests_total', {application: 'euro-office', service: 'images', status: 200}), 5);
  assert.equal(value('images_total', {application: 'euro-office', model: 'image-model'}), 5);
  assert.equal(value('tokens_total', {application: 'euro-office', service: 'images', model: 'image-model', direction: 'input'}), 45);
  assert.doesNotMatch(text + imaging.out + imaging.err, /Leuchtturm|Sturm/);
});

test('images: an address in info.result is fetched from Mistral only; a foreign host is refused, also after a redirect', async () => {
  // The address of Mistral's API stands in here for its hosts (https on mistral.ai and its subdomains).
  let from = received.length;
  const res = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Adresse image:url')});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data[0].b64_json, PNG.toString('base64'));
  assert.deepEqual(paths(from), ['POST /v1/conversations', 'GET /images/generated.png']);

  for (const [script, host] of [['foreign', 'example.org'], ['moved', 'example.org']]) {
    from = received.length;
    const refused = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk(`Fremd image:${script}`)});
    assert.equal(refused.status, 502, script);
    const error = await refused.json();
    assert.equal(error.message, `Mistral named an address of the image outside mistral.ai (${host}); it is not fetched`);
    assert.deepEqual(error.error, {message: 'Mistral hat das Bild an einer fremden Adresse abgelegt; es wird nicht geladen.', code: 502});
    // Nothing is fetched from the foreign host; the redirect to it is not followed.
    assert.deepEqual(paths(from), script === 'moved' ? ['POST /v1/conversations', 'GET /images/moved'] : ['POST /v1/conversations']);
  }
});

test('images: no image, a file that is no image and an error of Mistral end in a message the plugin shows', async () => {
  const none = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Nichts image:none')});
  assert.equal(none.status, 502);
  assert.deepEqual(await none.json(), {
    object: 'error',
    message: 'Mistral returned no image; the model answered: I cannot draw this, sorry.',
    type: 'mistral_services_error',
    code: 502,
    error: {message: 'Mistral hat kein Bild erzeugt. Antwort des Modells: I cannot draw this, sorry.', code: 502},
  });

  // A file that is no image: refused, and still deleted at Mistral.
  const from = received.length;
  const text = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Text image:text')});
  assert.equal(text.status, 502);
  assert.match((await text.json()).error.message, /delivered no PNG, JPEG or WebP image/);
  assert.deepEqual(paths(from), ['POST /v1/conversations', 'GET /v1/files/file-text/content', 'DELETE /v1/files/file-text']);

  // An error of Mistral: its status and fields, with the message for the plugin.
  const invalid = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Fehler image:invalid')});
  assert.equal(invalid.status, 422);
  const error = await invalid.json();
  assert.equal(error.type, 'invalid_request_message_error');
  assert.deepEqual(error.error, {message: 'Mistral meldet einen Fehler (Status 422): Field required; Input should be valid', code: 422});
});

test('images: a file Mistral does not delete is a line in the log; the image is handed out', async () => {
  deleteStatus = 500;
  after(() => (deleteStatus = 200));
  const res = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Bleibt image:file')});
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data[0].b64_json, PNG.toString('base64'));
  assert.match(imaging.err, /mistral-services: image file file-one not deleted at Mistral \(status 500\); Mistral deletes it after 30 days\n/);
  assert.doesNotMatch(imaging.err, /Bleibt/);
});

test('images: a caller that gives up stops the request at Mistral', async () => {
  const [from, hanging] = [received.length, mistralGivenUp];
  const abort = new AbortController();
  const pending = fetch(`${imaging.base}/v1/images/generations`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${OFFICE_KEY}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(imageAsk('Warten image:hang')),
    signal: abort.signal,
  });
  for (let tries = 0; tries < 100 && received.length === from; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  abort.abort();
  await assert.rejects(pending, {name: 'AbortError'});
  for (let tries = 0; tries < 100 && mistralGivenUp === hanging; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(mistralGivenUp, hanging + 1);
  assert.equal((await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Danach image:file')})).status, 200);
});

test('images: the description is required, at most 4000 characters; nothing reaches Mistral otherwise', async () => {
  const from = received.length;
  for (const body of [{}, {prompt: 42}, {prompt: '   '}, imageAsk(undefined)]) {
    const res = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body});
    assert.equal(res.status, 400, JSON.stringify(body));
    const error = await res.json();
    assert.equal(error.message, 'prompt must be a text');
    assert.deepEqual(error.error, {message: 'Für das Bild fehlt die Beschreibung. Markieren Sie den Text, der das Bild beschreibt.', code: 400});
  }
  const long = await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('x'.repeat(4001))});
  assert.equal(long.status, 400);
  assert.deepEqual((await long.json()).error, {message: 'Die Beschreibung für das Bild ist zu lang: höchstens 4000 Zeichen.', code: 400});
  assert.equal(received.length, from);
  // 4000 characters pass.
  assert.equal((await call(imaging, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk(`image:file ${'x'.repeat(3989)}`)})).status, 200);
});

test('images: switched off or without a key of Mistral 404; the key of the typst-editor is refused as before', async () => {
  for (const settings of [{EURO_OFFICE_IMAGES: 'false'}, {MISTRAL_API_KEY: ''}]) {
    const service = await start({EURO_OFFICE_KEY: OFFICE_KEY, ...settings});
    assert.doesNotMatch(service.out, /, images with/);
    assert.ok(!(await (await call(service, '/v1/services', {key: OFFICE_KEY, method: 'GET'})).json()).services.includes('images'));
    const res = await call(service, '/v1/images/generations', {key: OFFICE_KEY, body: imageAsk('Aus image:file')});
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), {
      object: 'error',
      message: 'images is not offered',
      type: 'mistral_services_error',
      code: 404,
      error: {message: 'Die Bilderzeugung ist auf diesem Server ausgeschaltet.', code: 404},
    });
  }
  const from = received.length;
  const editor = await call(imaging, '/v1/images/generations', {key: EDITOR_KEY, body: imageAsk('Editor image:file')});
  assert.equal(editor.status, 403);
  // The error of the editor keeps its shape.
  assert.deepEqual(await editor.json(), {object: 'error', message: 'images is not open to typst-editor', type: 'mistral_services_error', code: 403});
  assert.equal(received.length, from);
});

// --- Errors for Euro Office -----------------------------------------------------------

test('errors: the refusals of the service carry error.message for Euro Office, in German; the editor gets them as before', async () => {
  const office = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {}});
  assert.equal(office.status, 400);
  assert.deepEqual(await office.json(), {
    object: 'error',
    message: 'messages must be a list',
    type: 'mistral_services_error',
    code: 400,
    error: {message: 'Die Anfrage an den KI-Dienst ist ungültig (messages must be a list).', code: 400},
  });
  const editor = await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body: {}});
  assert.deepEqual(await editor.json(), {object: 'error', message: 'messages must be a list', type: 'mistral_services_error', code: 400});

  // A service switched off, the limit of a minute.
  const off = await start({EURO_OFFICE_KEY: OFFICE_KEY, MISTRAL_OCR_MODEL: '', MISTRAL_RPM: '1'});
  const ocr = await call(off, '/v1/ocr', {key: OFFICE_KEY, body: OCR});
  assert.equal(ocr.status, 404);
  assert.deepEqual((await ocr.json()).error, {message: 'Die Texterkennung (OCR) ist auf diesem Server ausgeschaltet.', code: 404});
  assert.equal((await call(off, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT})).status, 200);
  const limited = await call(off, '/v1/chat/completions', {key: OFFICE_KEY, body: CHAT});
  assert.equal(limited.status, 429);
  const error = await limited.json();
  assert.match(error.message, /^the limit of 1 requests a minute for euro-office is reached; try again in \d+ s$/);
  assert.match(error.error.message, /^Zu viele KI-Anfragen: Die Grenze von 1 Anfragen in der Minute ist erreicht\. Bitte in \d+ Sekunden noch einmal versuchen\.$/);

  // A caller without a valid key may be Euro Office: it gets the field as well.
  const unknown = await call(both, '/v1/chat/completions', {key: 'wrong', body: CHAT});
  assert.equal(unknown.status, 401);
  const refused = await unknown.json();
  assert.equal(refused.message, 'unauthorized');
  assert.equal(refused.error.code, 401);
  assert.match(refused.error.message, /LLM_EURO_OFFICE_KEY/);
});

test('errors: an error of Mistral is handed on with its status; for Euro Office with error.message, for the editor unchanged', async () => {
  const shown = {
    422: 'Mistral meldet einen Fehler (Status 422): Field required; Input should be valid',
    500: 'Mistral meldet einen Fehler (Status 500): Service unavailable, please retry',
    503: 'Mistral meldet einen Fehler (Status 503): upstream connect error',
  };
  for (const stream of [false, true]) {
    for (const status of [422, 500, 503]) {
      const body = {messages: [{role: 'user', content: `status:${status}`}], stream};
      const office = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body});
      assert.equal(office.status, status);
      assert.match(office.headers.get('content-type'), /^application\/json/);
      const error = await office.json();
      assert.deepEqual(error.error, {message: shown[status], code: status}, `${status}, stream ${stream}`);
      // Mistral's own fields stay; a text becomes an error in Mistral's shape.
      if (status === 422) assert.deepEqual(error.message.detail[0].msg, 'Field required');
      if (status === 503) assert.deepEqual({...error, error: undefined}, {object: 'error', message: 'upstream connect error', type: 'mistral_error', code: 503, error: undefined});

      const editor = await call(both, '/v1/chat/completions', {key: EDITOR_KEY, body});
      assert.equal(editor.status, status);
      const text = await editor.text();
      if (status === 503) assert.equal(text, 'upstream connect error');
      else assert.ok(!('error' in JSON.parse(text)));
    }
  }
  // The message is cut at 500 characters.
  const long = await call(both, '/v1/chat/completions', {key: OFFICE_KEY, body: {messages: [{role: 'user', content: 'status:400'}]}});
  assert.equal(long.status, 400);
  const {error} = await long.json();
  assert.equal(error.message, `Mistral meldet einen Fehler (Status 400): ${'x'.repeat(499)}…`);
});

test('a reasoning effort Mistral Large does not accept is named in the log at start; the service starts', async () => {
  const wrong = await start({
    MISTRAL_MODELS: 'mistral-large-latest:max,model-b:max,mistral-large-4:high',
    EURO_OFFICE_KEY: OFFICE_KEY,
    EURO_OFFICE_MODEL: 'mistral-large-4:xhigh',
  });
  for (let tries = 0; tries < 50 && !wrong.err.includes('reasoning efforts'); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(
    wrong.err,
    /^mistral-services: Mistral Large accepts only the reasoning efforts low, medium, high; Mistral will refuse mistral-large-latest:max, mistral-large-4:xhigh \(LLM_MISTRAL_MODELS, LLM_MISTRAL_EFFORT, LLM_EURO_OFFICE_MODEL\)\.$/m,
  );
  assert.equal(wrong.err.match(/reasoning efforts/g).length, 1);
  assert.equal((await call(wrong, '/v1/chat/completions', {key: EDITOR_KEY, body: CHAT})).status, 200);

  const right = await start({MISTRAL_MODELS: 'mistral-large-latest:high,model-b:max', MISTRAL_EFFORT: 'max', EURO_OFFICE_KEY: OFFICE_KEY, EURO_OFFICE_MODEL: 'mistral-large-4:'});
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.doesNotMatch(right.err, /reasoning efforts/);
});
