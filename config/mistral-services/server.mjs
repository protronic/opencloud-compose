// Mistral services (ai/mistral-services.yml): the door to Mistral's own API for the
// applications of this server: the assistant of the typst-editor and Euro Office.
// The services, those of Mistral in Mistral's format:
//   chat        a request to the model            POST {prefix}/v1/chat/completions
//   ocr         text, tables and images of a PDF  POST {prefix}/v1/ocr
//               or scan (document service)
//   web_search  research on the web               POST {prefix}/v1/conversations
//               (conversations API), always with the search model: the
//               editor takes the result as context for the picked model
//   web_images  an image the research names       POST {prefix}/v1/web_image
//               ({"url": "https://…"}), fetched here because the browser may
//               not read other sites; on with web_search. Only public
//               addresses on ports 80/443, only PNG, JPEG, GIF or WebP, at
//               most MAX_IMAGE bytes. A page instead of an image gives its
//               preview image (og:image).
//   skills      instructions for recurring tasks  GET {prefix}/v1/skills
//               (config/skills/<name>/SKILL.md,   GET {prefix}/v1/skills/<name>
//               read once at start): the list with name and description, and
//               the text of one skill. Nothing of it goes to Mistral here;
//               the application puts the text into its request (for Euro
//               Office this service does, see load_skill below)
//   search      hits of the search of this server POST {prefix}/v1/search
//               (SearXNG, ai/websearch.yml; on with SEARCH_URL, also without
//               a key of Mistral): {"query": "…"} gives {"results": [{title,
//               url, snippet}]}, few and short. Nothing of it goes to Mistral
// GET {prefix}/v1/services tells a client which of them are offered.
//
// Limit (MISTRAL_RPM): the requests an application may send in a minute, over
// all its users; what goes beyond gets 429 with Retry-After (see admit).
// Counters (GET /metrics, Prometheus text format, outside {prefix}, so the
// OpenCloud proxy does not hand them out; reachable in the Docker network
// only): requests, their duration and the refused ones by application, service
// and status, and from Mistral's answers the tokens by model, the pages of the
// document service and the searches (see METRICS). No contents, no users and
// no search terms are in them.
//
// Tools of the server (SERVER_TOOLS): with a chat request of an application
// they are open to, the model also gets tools this service runs itself, first
// web_search (the search of this server) for Euro Office, whose plugin does not
// speak the conversations API. The service runs the calls, hands the results
// to the model and asks again, until an answer without such calls comes; the
// caller sees one answer (see chatWithTools). The second is load_skill: the
// requests of Euro Office carry the catalog of the skills released for it
// (names and descriptions) in the system message, and the model loads the text
// of a skill that fits the task, so the skills work without the plugin knowing
// them. The requests of the typst-editor stay as they are: there the user picks.
//
// The browser talks to it with Mistral's SDK; this service decides what passes:
//   - only the endpoints listed in ROUTES, everything else is 404
//   - the built-in tools and the reasoning effort come from the server's
//     configuration, never from the request; the request may pick a model
//     only from the server's list (MISTRAL_MODELS), anything else gets the
//     first model of that list
//   - nothing is stored at Mistral (conversations: store false)
//   - the provider key is added here; the caller has to present the key of
//     its application (APPLICATIONS): the typst-editor the gateway key, which
//     the OpenCloud proxy fills in for logged-in users, Euro Office its own.
//     The key decides which services a caller may use
// The answer is handed back as it arrives (server-sent events included), and a
// request the browser gives up is given up at Mistral as well.
//
// No dependencies: Node's own http server and fetch. Bodies are never logged,
// search terms neither.
// Tests (server.test.mjs, against mocks of Mistral and SearXNG): node --test config/mistral-services/
import {createHash, timingSafeEqual} from 'node:crypto';
import {lookup} from 'node:dns';
import {readdirSync, readFileSync} from 'node:fs';
import {createServer, request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {BlockList, isIP} from 'node:net';

const env = process.env;
const PORT = Number(env.PORT || 8080);
// The OpenCloud proxy forwards the path unchanged.
const PREFIX = (env.SERVICE_ROOT_PATH ?? '/llm/mistral').replace(/\/+$/, '');
const UPSTREAM = (env.MISTRAL_API_BASE || 'https://api.mistral.ai').replace(/\/+$/, '');
const GATEWAY_KEY = env.GATEWAY_KEY ?? '';
// Euro Office calls with its own key, directly in the Docker network. Empty: Euro Office is switched off.
const EURO_OFFICE_KEY = env.EURO_OFFICE_KEY ?? '';
const MISTRAL_KEY = env.MISTRAL_API_KEY ?? '';
// Reasoning effort of a model whose entry names none.
const EFFORT = env.MISTRAL_EFFORT ?? '';

/**
 * The chat models a request may pick, each with the reasoning effort set for
 * it: MISTRAL_MODELS, entries separated by commas or blanks, each
 * `id:effort` ("zai-glm-5-4:max"). Without `:effort` an entry gets
 * MISTRAL_EFFORT, with an empty one (`id:`) none. The first entry is the
 * default. Without the list, MISTRAL_MODEL is the only model.
 */
function parseModels(list) {
  const models = [];
  for (const entry of (list ?? '').split(/[\s,]+/).filter(Boolean)) {
    const colon = entry.indexOf(':');
    const id = colon < 0 ? entry : entry.slice(0, colon);
    const effort = colon < 0 ? EFFORT : entry.slice(colon + 1);
    if (id && !models.some((model) => model.id === id)) models.push({id, effort});
  }
  return models;
}

const listed = parseModels(env.MISTRAL_MODELS);
const MODELS = listed.length ? listed : [{id: env.MISTRAL_MODEL || 'mistral-large-latest', effort: EFFORT}];
const DEFAULT_MODEL = MODELS[0];
// The model of Euro Office, whose AI plugin offers no choice: one entry
// `id:effort` like those of MISTRAL_MODELS. Empty: the default model.
const EURO_OFFICE_MODEL = parseModels(env.EURO_OFFICE_MODEL)[0];
// What the chat of Euro Office is told with every request that carries tools
// (its agent). The plugin has no tool that hands over an image of the
// document; without the note the model tries one macro after the other to
// fetch it, until the plugin stops the turn. Requests without tools (the
// context menu, "Image to Text" with the image itself) stay as they are.
const EURO_OFFICE_AGENT_NOTE =
  'Images, charts and drawings in the document cannot be read in this chat: no tool returns their content, ' +
  'and a macro cannot hand over an image, its data or a blob either. Never try to fetch or inspect an image with tools or macros. ' +
  'When the user asks about an image, say so at once and tell them to select the image and use the AI entry of its context menu: ' +
  '"Image to Text" ("Bild zu Text") describes it, "OCR" reads the text on it.';
// The model that researches on the web, whatever a request names. Not every
// model Mistral hosts can (GLM-5.4: "does not support builtin connectors").
const SEARCH_MODEL = env.MISTRAL_SEARCH_MODEL || 'mistral-large-latest';
// Set to empty, the document service is switched off.
const OCR_MODEL = env.MISTRAL_OCR_MODEL ?? 'mistral-ocr-latest';
const WEB_SEARCH = !/^(|false|0|no|off)$/i.test((env.MISTRAL_WEB_SEARCH ?? 'true').trim());
// Limit for the tokens of an answer; 0 or unset: none (the model's own). The
// model's reasoning counts against it, so a low limit cuts answers off.
const MAX_TOKENS = Math.max(0, Math.floor(Number(env.MISTRAL_MAX_TOKENS || 0))) || 0;
// Limit for the bytes of a request (images and PDFs go along as Base64).
const MAX_BODY = Number(env.MAX_BODY_BYTES || 40 * 1024 * 1024);
// Limit for the bytes of an image from the web.
const MAX_IMAGE = Number(env.MAX_IMAGE_BYTES || 15 * 1024 * 1024);
// The search of this server: the address of SearXNG (ai/websearch.yml sets
// http://searxng:8080). Empty: the search is switched off.
const SEARCH_URL = (env.SEARCH_URL ?? '').trim().replace(/\/+$/, '');
// Limits for a search: its time, the characters of the terms, the hits handed
// out, the characters of a title, an address and an excerpt, and the bytes
// read of SearXNG's answer.
const SEARCH_TIMEOUT = Number(env.SEARCH_TIMEOUT_MS || 10_000);
const SEARCH_QUERY = 400;
const SEARCH_RESULTS = 5;
const SEARCH_TITLE = 200;
const SEARCH_ADDRESS = 500;
const SEARCH_SNIPPET = 500;
const SEARCH_ANSWER = 2 * 1024 * 1024;

/** A limit from the environment: a whole number from 1 on, else the default. */
function limitOf(value, standard) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 ? number : standard;
}

// The tools of the server (SERVER_TOOLS below). Euro Office may let the model
// search the web; set to false, its requests pass as without the search.
const EURO_OFFICE_WEB_SEARCH = !/^(false|0|no|off)$/i.test((env.EURO_OFFICE_WEB_SEARCH ?? 'true').trim());
// Euro Office gets the catalog of its skills and the tool load_skill; set to
// false, its requests pass as without skills.
const EURO_OFFICE_SKILLS = !/^(false|0|no|off)$/i.test((env.EURO_OFFICE_SKILLS ?? 'true').trim());
// Limits for one chat request: the rounds in which the server runs tools, and
// the searches and the skills loaded among them.
const TOOL_ROUNDS = limitOf(env.TOOL_ROUNDS, 5);
const TOOL_SEARCHES = limitOf(env.TOOL_SEARCHES, 5);
const TOOL_SKILLS = 3;
// Limit for the requests of one application in a minute (RATE_WINDOW), over
// all its users. Empty or 0: none.
const RPM = limitOf(env.MISTRAL_RPM, 0);
const RATE_WINDOW = Number(env.RATE_WINDOW_MS || 60_000);
// The services the limit counts: those that go to Mistral or to the search.
// A request with tools of the server counts once, whatever rounds it takes.
const LIMITED = ['chat', 'ocr', 'web_search', 'search'];
// Bytes of an answer that is no stream kept to read its usage; a longer one is not counted.
const USAGE_ANSWER = 64 * 1024 * 1024;
// Limits for the catalog of the skills in a request, so that it stays a short
// paragraph: the skills named (the first by name) and the characters of a
// description.
const CATALOG_SKILLS = 20;
const CATALOG_DESCRIPTION = 300;

/**
 * The applications that may call, each with its key and the services open to
 * it (of those offered). A request belongs to the application whose key it
 * presents; without a key an application is switched off.
 */
const APPLICATIONS = [
  {name: 'typst-editor', key: GATEWAY_KEY, services: ['chat', 'ocr', 'web_search', 'web_images', 'skills', 'search']},
  // plainText: the AI plugin of Euro Office appends `content` as a string.
  // The search is not open to it as an endpoint; the model searches for its
  // requests with the tool web_search (SERVER_TOOLS).
  {
    name: 'euro-office',
    key: EURO_OFFICE_KEY,
    services: ['chat', 'ocr', 'skills'],
    plainText: true,
    model: EURO_OFFICE_MODEL,
    agentNote: EURO_OFFICE_AGENT_NOTE,
  },
];

// The folder of the skills (config/skills, mounted read-only).
const SKILLS_DIR = env.SKILLS_DIR || '/etc/mistral-services/skills';
// A name of a skill: lowercase letters, digits and single hyphens, as its folder.
const SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * A SKILL.md (format "Agent Skills"): a head between two lines `---` with
 * `name` and `description`, each on one line, below it the instructions.
 * Optional in the head: `applications` below `metadata:`, the applications
 * the skill is for, separated by blanks or commas; without it the skill is
 * for all of them.
 * Throws with the reason when the file is not a skill of the folder `name`.
 */
function parseSkill(name, source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 0) throw new Error('no head between two lines "---"');
  const head = {};
  const value = (text) => text.replace(/^(["'])(.*)\1$/, '$2');
  let metadata = false;
  for (const line of lines.slice(1, end)) {
    const field = /^(name|description):\s*(.*?)\s*$/.exec(line);
    if (field) head[field[1]] = value(field[2]);
    // The entries of `metadata:` are the indented lines below it.
    const entry = metadata && /^\s+applications:\s*(.*?)\s*$/.exec(line);
    if (entry) head.applications = value(entry[1]).split(/[\s,]+/).filter(Boolean);
    if (/^\S/.test(line)) metadata = /^metadata:\s*$/.test(line);
  }
  if (head.name !== name) throw new Error(`name in the head must be "${name}", the name of the folder`);
  if (!head.description) throw new Error('no description in the head');
  if (head.description.length > 1024) throw new Error('description is longer than 1024 characters');
  const text = lines.slice(end + 1).join('\n').trim();
  if (!text) throw new Error('no instructions below the head');
  const {applications} = head;
  if (applications) {
    if (!applications.length) throw new Error('applications in metadata names no application');
    const unknown = applications.find((entry) => !APPLICATIONS.some((application) => application.name === entry));
    if (unknown) throw new Error(`unknown application "${unknown}" in metadata; known are ${APPLICATIONS.map((application) => application.name).join(', ')}`);
  }
  return {name, description: head.description, text, ...(applications ? {applications} : {})};
}

/** The skills of the folder, by name. A faulty one is skipped with a line in the log; without the folder there are none. */
function loadSkills(dir) {
  const skills = new Map();
  let entries;
  try {
    entries = readdirSync(dir, {withFileTypes: true});
  } catch (err) {
    if (err?.code !== 'ENOENT') console.error(`mistral-services: skills not read from ${dir}: ${err?.code ?? err?.message ?? err}`);
    return skills;
  }
  for (const entry of entries.filter((entry) => entry.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    try {
      if (!SKILL_NAME.test(entry.name)) throw new Error('the name of the folder must be lowercase letters, digits and single hyphens');
      skills.set(entry.name, parseSkill(entry.name, readFileSync(`${dir}/${entry.name}/SKILL.md`, 'utf8')));
    } catch (err) {
      console.error(`mistral-services: skill "${entry.name}" skipped: ${err?.code === 'ENOENT' ? 'no SKILL.md' : (err?.message ?? err)}`);
    }
  }
  return skills;
}

const SKILLS = loadSkills(SKILLS_DIR);

/** The skills for the application: those that name it, and those that name none. */
function skillsOf(application) {
  return [...SKILLS.values()].filter((skill) => !skill.applications || skill.applications.includes(application?.name));
}

/**
 * The paragraph that tells the model of the skills of the application: what
 * to do with them and the catalog, one line each with name and description
 * (at most CATALOG_SKILLS lines, a description cut at CATALOG_DESCRIPTION).
 */
function skillCatalog(application) {
  const lines = skillsOf(application)
    .slice(0, CATALOG_SKILLS)
    .map((skill) => `- ${skill.name}: ${clip(skill.description, CATALOG_DESCRIPTION)}`);
  return (
    'Skills: instructions of this organisation for recurring tasks, each with its name and when it fits. ' +
    'When one fits the task, call the tool load_skill with its name before you start and follow the text it returns. ' +
    `When none fits, load none.\n${lines.join('\n')}`
  );
}

/** What this service offers with the present configuration. */
const services = [
  ...(MISTRAL_KEY ? ['chat', ...(OCR_MODEL ? ['ocr'] : []), ...(WEB_SEARCH ? ['web_search', 'web_images'] : []), ...(SKILLS.size ? ['skills'] : [])] : []),
  // The search of this server needs no key of Mistral.
  ...(SEARCH_URL ? ['search'] : []),
];

class Refusal extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

// --- Limit and counters ---------------------------------------------------------

// The times of the requests let through in the last RATE_WINDOW, by application.
const admitted = new Map();

/** Counts the request against the limit of the application; over it, a refusal with 429 and the seconds to wait. */
function admit(application, service) {
  if (!RPM || !LIMITED.includes(service)) return;
  const now = Date.now();
  const times = (admitted.get(application.name) ?? []).filter((time) => time > now - RATE_WINDOW);
  admitted.set(application.name, times);
  if (times.length >= RPM) {
    count('rejected', {application: application.name, service}, 1);
    const wait = Math.max(1, Math.ceil((times[0] + RATE_WINDOW - now) / 1000));
    throw new Refusal(429, `the limit of ${RPM} requests a minute for ${application.name} is reached; try again in ${wait} s`, {'Retry-After': String(wait)});
  }
  times.push(now);
}

/**
 * The counters of GET /metrics: the name in Prometheus and what it says. The
 * labels are names this service sets itself (application, service, status,
 * model of the configuration), never anything of a request.
 */
const METRICS = {
  requests: ['mistral_services_requests_total', 'Requests by application, service and HTTP status of the answer.'],
  seconds: ['mistral_services_request_duration_seconds_total', 'Seconds the requests took, by application, service and status.'],
  rejected: ['mistral_services_rejected_total', 'Requests refused with 429 because of the limit for a minute (LLM_MISTRAL_RPM).'],
  tokens: ['mistral_services_tokens_total', 'Tokens Mistral reports (usage), by model and direction (input, output).'],
  pages: ['mistral_services_ocr_pages_total', 'Pages the document service of Mistral processed (usage_info.pages_processed).'],
  searches: [
    'mistral_services_searches_total',
    'Searches: service web_search those Mistral reports for its web search (usage.connectors), search and chat those sent to the search of this server.',
  ],
};
// Counter -> labels (as written in the output) -> value.
const counted = new Map(Object.keys(METRICS).map((name) => [name, new Map()]));

/** Adds `value` to a counter; what is no positive number (an answer that does not report it) adds nothing. */
function count(name, labels, value) {
  if (!Number.isFinite(value) || value <= 0) return;
  const key = Object.entries(labels)
    .map(([label, text]) => `${label}="${String(text).replace(/[\\"\n]/g, (sign) => (sign === '\n' ? '\\n' : `\\${sign}`))}"`)
    .join(',');
  const values = counted.get(name);
  values.set(key, (values.get(key) ?? 0) + value);
}

/** The counters in the Prometheus text format. */
function metrics() {
  const lines = [];
  for (const [name, [metric, help]] of Object.entries(METRICS)) {
    lines.push(`# HELP ${metric} ${help}`, `# TYPE ${metric} counter`);
    for (const [labels, value] of counted.get(name)) lines.push(`${metric}{${labels}} ${value}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Counts what an answer of Mistral (or one event of a stream) reports: the
 * tokens (`usage`), the searches of Mistral's web search (`usage.connectors`)
 * and the pages of the document service (`usage_info`). `labels`: application,
 * service and the model this service set for the request.
 */
function countUsage(answer, {application, service, model}) {
  const usage = answer?.usage;
  if (usage && typeof usage === 'object') {
    count('tokens', {application, service, model, direction: 'input'}, usage.prompt_tokens);
    count('tokens', {application, service, model, direction: 'output'}, usage.completion_tokens);
    count('searches', {application, service}, usage.connectors?.web_search);
  }
  count('pages', {application, model}, answer?.usage_info?.pages_processed);
}

/**
 * The chunks of an answer of Mistral, handed on as they arrive, unchanged;
 * along the way its usage is read and counted: in a stream from the events
 * that carry one (the last), else from the whole answer at its end.
 */
async function* metered(upstream, labels) {
  const stream = /^text\/event-stream/i.test(upstream.headers.get('content-type') ?? '');
  const decoder = new TextDecoder();
  let rest = '';
  const read = (text) => {
    if (!text.includes('"usage')) return;
    try {
      countUsage(JSON.parse(text), labels);
    } catch {
      // Not JSON: nothing to count.
    }
  };
  const event = (line) => read(/^data: ?(.*?)\r?$/.exec(line)?.[1] ?? '');
  for await (const chunk of upstream.body ?? []) {
    if (rest !== undefined) {
      rest += decoder.decode(chunk, {stream: true});
      if (stream) {
        const lines = rest.split('\n');
        rest = lines.pop();
        lines.forEach(event);
      } else if (rest.length > USAGE_ANSWER) rest = undefined;
    }
    yield chunk;
  }
  if (rest !== undefined) (stream ? event : read)(rest + decoder.decode());
}

// The rules for the bodies: what the caller may choose is copied field by
// field, the rest is set here or left out.

function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Refusal(400, 'request body must be a JSON object');
  return input;
}

function copy(input, fields) {
  return Object.fromEntries(fields.filter((field) => input[field] !== undefined && input[field] !== null).map((field) => [field, input[field]]));
}

/** The model a request names, when it is on the list; else the default. */
function pickModel(asked) {
  return MODELS.find((model) => model.id === asked) ?? DEFAULT_MODEL;
}

/** The limit for an answer: what the caller asks for, at most the server's; nothing when neither names one. */
function maxTokens(asked) {
  const wanted = Number.isFinite(asked) && asked >= 1 ? Math.floor(asked) : 0;
  const limit = wanted && MAX_TOKENS ? Math.min(wanted, MAX_TOKENS) : wanted || MAX_TOKENS;
  return limit ? {max_tokens: limit} : {};
}

/** The messages with the note at the end of the system message; without one the note becomes it. */
function withNote(messages, note) {
  const [first, ...rest] = messages;
  if (first?.role === 'system' && typeof first.content === 'string') return [{...first, content: `${first.content}\n\n${note}`}, ...rest];
  return [{role: 'system', content: note}, ...messages];
}

/**
 * The tools this service runs itself during a chat request, so that an
 * application gets them without knowing them: the name, description and
 * parameters (JSON schema) the model sees, the applications that get the tool
 * (`offered`: whether the configuration allows it at all), the calls allowed
 * in one request and the function. `run` gets the arguments of the model, the
 * signal of the request and the application, and returns what the model reads
 * as the result; a Refusal it throws becomes the result {"error": …}, so the
 * model can go on without the tool. Optional `note`: what the system message
 * of a request with the tool is told, for the application.
 */
const SERVER_TOOLS = [
  {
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
    applications: EURO_OFFICE_WEB_SEARCH ? ['euro-office'] : [],
    offered: Boolean(SEARCH_URL),
    limit: TOOL_SEARCHES,
    run: async ({query}, signal, application) => {
      const terms = clip(query, SEARCH_QUERY);
      if (!terms) throw new Refusal(400, 'query must be a text');
      count('searches', {application: application.name, service: 'chat'}, 1);
      return {results: await webSearch(terms, signal)};
    },
  },
  {
    name: 'load_skill',
    description:
      'Returns the text of a skill: the instructions for a recurring task. ' +
      'The system message lists the skills with their names. Load a skill that fits the task before you start, and follow its text.',
    parameters: {
      type: 'object',
      properties: {name: {type: 'string', description: 'The name of the skill, as the list of the skills gives it.'}},
      required: ['name'],
    },
    // Only where there is a skill to load: without one nothing is added to a request.
    applications: EURO_OFFICE_SKILLS && skillsOf({name: 'euro-office'}).length ? ['euro-office'] : [],
    offered: SKILLS.size > 0,
    limit: TOOL_SKILLS,
    note: skillCatalog,
    // The name is only looked up among the skills of the application. The
    // refusal does not repeat it: its text goes to the log.
    run: async ({name}, signal, application) => {
      const skill = skillsOf(application).find((entry) => entry.name === name);
      if (!skill) throw new Refusal(404, 'unknown skill; the system message lists the skills that can be loaded');
      return {name: skill.name, text: skill.text};
    },
  },
];

/** The tools of the server the requests of the application get. */
function serverTools(application) {
  return SERVER_TOOLS.filter((tool) => tool.offered && tool.applications.includes(application?.name));
}

/**
 * Mistral's chat completions. Tools are those the caller runs itself, plus
 * those of the server open to the application (a tool of the caller with the
 * name of one of them is left out: the server's wins); Mistral's built-in
 * ones stay closed here.
 */
function chatRequest(input, application) {
  const {messages, stream, max_tokens: limit, tools} = object(input);
  if (!Array.isArray(messages) || !messages.length) throw new Refusal(400, 'messages must be a list');
  const own = serverTools(application);
  const functions = (Array.isArray(tools) ? tools : []).filter(
    (tool) => tool?.type === 'function' && !own.some((mine) => mine.name === tool.function?.name),
  );
  const offered = [...functions, ...own.map(({name, description, parameters}) => ({type: 'function', function: {name, description, parameters}}))];
  // An application with a model of its own gets that one, whatever it names.
  const model = application?.model ?? pickModel(input.model);
  const notes = [...(functions.length && application?.agentNote ? [application.agentNote] : []), ...own.filter((tool) => tool.note).map((tool) => tool.note(application))];
  return {
    model: model.id,
    messages: notes.reduce(withNote, messages),
    stream: stream === true,
    ...copy(input, ['temperature', 'top_p', 'stop', 'random_seed', 'response_format', 'presence_penalty', 'frequency_penalty']),
    ...maxTokens(limit),
    ...(offered.length ? {tools: offered, ...copy(input, ['tool_choice', 'parallel_tool_calls'])} : {}),
    ...(model.effort ? {reasoning_effort: model.effort} : {}),
  };
}

/** Mistral's document service. The document comes along as a URL (data URL of a file or image); stored files stay closed. */
function ocrRequest(input) {
  const {document} = object(input);
  if (!['document_url', 'image_url'].includes(document?.type)) throw new Refusal(400, 'document must be a document_url or an image_url');
  return {
    model: OCR_MODEL,
    document,
    ...copy(input, ['pages', 'include_image_base64', 'image_limit', 'image_min_size', 'table_format', 'extract_header', 'extract_footer']),
  };
}

/** Mistral's conversations API with its web search. */
function conversationRequest(input) {
  const {inputs, instructions, stream, completion_args: args} = object(input);
  if (typeof inputs !== 'string' && !Array.isArray(inputs)) throw new Refusal(400, 'inputs must be a string or a list');
  const given = args && typeof args === 'object' ? args : {};
  const completion = {...maxTokens(given.max_tokens)};
  if (typeof given.temperature === 'number') completion.temperature = given.temperature;
  // The search model gets its effort from the list, or MISTRAL_EFFORT when it is not on it.
  const model = MODELS.find((entry) => entry.id === SEARCH_MODEL) ?? {id: SEARCH_MODEL, effort: EFFORT};
  if (model.effort) completion.reasoning_effort = model.effort;
  return {
    model: model.id,
    inputs,
    ...(typeof instructions === 'string' ? {instructions} : {}),
    stream: stream === true,
    store: false,
    tools: [{type: 'web_search'}],
    completion_args: completion,
  };
}

/** Endpoint (below PREFIX) -> the service it belongs to, the path at Mistral and the rule for the body. */
const ROUTES = {
  'POST /v1/chat/completions': {service: 'chat', path: '/v1/chat/completions', body: chatRequest},
  'POST /v1/ocr': {service: 'ocr', path: '/v1/ocr', body: ocrRequest},
  'POST /v1/conversations': {service: 'web_search', path: '/v1/conversations', body: conversationRequest},
};

function send(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), ...headers});
  res.end(text);
}

/** An error in the shape of Mistral's API, so the SDK in the browser reads it like one of Mistral. */
function refuse(res, status, message, headers) {
  send(res, status, {object: 'error', message, type: 'mistral_services_error', code: status}, headers);
}

/** The application whose key the request presents, or undefined. Every key is compared, each in constant time. */
function authorized(req) {
  const digest = (value) => createHash('sha256').update(value).digest();
  const given = digest(req.headers.authorization ?? '');
  let found;
  for (const application of APPLICATIONS) {
    const match = timingSafeEqual(given, digest(`Bearer ${application.key}`));
    if (match && application.key && !found) found = application;
  }
  return found;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refusal(413, 'request too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Refusal(400, 'request body must be JSON');
  }
}

/**
 * A model that reasons answers with `content` as a list of chunks: its
 * thoughts ({type: 'thinking'}) and the text. For an application that only
 * reads a string (it would show "[object Object]") the text is joined and the
 * thoughts are left out.
 */
function plainContent(message) {
  if (Array.isArray(message?.content)) {
    message.content = message.content.map((chunk) => (chunk?.type === 'text' && typeof chunk.text === 'string' ? chunk.text : '')).join('');
  }
}

/** A chat completion or one event of its stream, as JSON text, with plain content. What is not JSON stays as it is. */
function plainAnswer(text) {
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    return text;
  }
  if (!Array.isArray(answer?.choices)) return text;
  for (const choice of answer.choices) {
    plainContent(choice?.message);
    plainContent(choice?.delta);
  }
  return JSON.stringify(answer);
}

/** Hands a chat completion on with plain content: a stream event by event as it arrives, else the whole answer. `chunks`: its body. */
async function forwardPlain(upstream, res, chunks) {
  const decoder = new TextDecoder();
  if (!/^text\/event-stream/i.test(upstream.headers.get('content-type') ?? '')) {
    let text = '';
    for await (const chunk of chunks) text += decoder.decode(chunk, {stream: true});
    res.write(plainAnswer(text + decoder.decode()));
    return;
  }
  const line = (text) => {
    const data = /^data: ?(.*?)(\r?)$/.exec(text);
    return data && data[1] !== '[DONE]' ? `data: ${plainAnswer(data[1])}${data[2]}` : text;
  };
  let rest = '';
  for await (const chunk of chunks) {
    const lines = (rest + decoder.decode(chunk, {stream: true})).split('\n');
    rest = lines.pop();
    if (lines.length) res.write(lines.map((text) => `${line(text)}\n`).join(''));
  }
  rest += decoder.decode();
  if (rest) res.write(line(rest));
}

/** Sends the body to Mistral. Not reachable: a refusal with 502; given up by `signal`: the error of the abort. */
async function ask(path, body, signal) {
  try {
    return await fetch(`${UPSTREAM}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MISTRAL_KEY}`,
        'Content-Type': 'application/json',
        Accept: body.stream ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Refusal(502, `Mistral is not reachable: ${err?.cause?.code ?? err?.message ?? err}`);
  }
}

/** The head of an answer handed on from Mistral. */
function head(upstream) {
  return {
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    'Cache-Control': 'no-cache',
    // Reverse proxies in front must hand events on as they arrive.
    'X-Accel-Buffering': 'no',
  };
}

async function forward(req, res, route, application) {
  const body = route.body(await readJson(req), application);
  // The browser gave up (closed dialog, "Abbrechen"): stop the request at Mistral too.
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  const tools = route.service === 'chat' ? serverTools(application) : [];
  // For the counters of what Mistral reports.
  const labels = {application: application.name, service: route.service, model: body.model};
  if (tools.length) return chatWithTools(res, body, application, tools, abort.signal, labels);
  let upstream;
  try {
    upstream = await ask(route.path, body, abort.signal);
  } catch (err) {
    if (abort.signal.aborted) return;
    throw err;
  }
  res.writeHead(upstream.status, head(upstream));
  try {
    const chunks = upstream.ok ? metered(upstream, labels) : (upstream.body ?? []);
    if (application.plainText && route.service === 'chat' && upstream.ok) await forwardPlain(upstream, res, chunks);
    else for await (const chunk of chunks) res.write(chunk);
  } catch {
    // Cut by either side; whatever arrived was handed on.
  }
  res.end();
}

// --- Tools of the server --------------------------------------------------------

// What the model reads as the result of a tool of the caller it asked for
// together with tools of the server (see chatWithTools).
const DEFERRED = JSON.stringify({
  status: 'not run yet',
  note: 'The other tools of this turn ran first. Read their results, then call this tool again if it is still needed.',
});

/**
 * Runs one call of a tool of the server and gives the result as the text the
 * model reads. What the tool refuses (wrong arguments, the limit of calls, a
 * search that fails) is a result too: {"error": …}. The log gets one line
 * without arguments and results.
 */
async function runTool(tool, call, runs, application, signal) {
  const started = Date.now();
  let result;
  let outcome = 'ok';
  try {
    const count = (runs.get(tool.name) ?? 0) + 1;
    runs.set(tool.name, count);
    if (count > tool.limit) throw new Refusal(429, `the limit of ${tool.limit} calls of ${tool.name} for one request is reached; answer with what you have`);
    let args = call.function?.arguments;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        args = undefined;
      }
    }
    if (!args || typeof args !== 'object') throw new Refusal(400, 'arguments must be a JSON object');
    result = await tool.run(args, signal, application);
  } catch (err) {
    if (signal.aborted || !(err instanceof Refusal)) throw err;
    outcome = `failed (${err.message})`;
    result = {error: err.message};
  }
  console.log(`tool ${tool.name} ${outcome} ${Date.now() - started}ms ${application.name}`);
  return JSON.stringify(result);
}

/** Adds a tool call of a stream event to those collected: a whole call (Mistral) or a piece of one (name once, arguments in parts). */
function collectCall(calls, part) {
  let call = part?.id ? calls.find((entry) => entry.id === part.id) : (calls.find((entry) => entry.index === part?.index) ?? calls.at(-1));
  if (!call) calls.push((call = {id: part?.id, index: part?.index, type: 'function', function: {name: '', arguments: ''}}));
  const {name, arguments: args} = part?.function ?? {};
  call.function.name += name ?? '';
  call.function.arguments += typeof args === 'string' ? args : args === undefined ? '' : JSON.stringify(args);
}

/** The text of a content: the string, or the text chunks of a list (the thoughts left out). */
function contentText(content) {
  if (Array.isArray(content)) return content.map((chunk) => (chunk?.type === 'text' && typeof chunk.text === 'string' ? chunk.text : '')).join('');
  return typeof content === 'string' ? content : '';
}

/** Takes the tool calls out of a choice. `final`: it ends the answer, so it stops instead of asking for tools. */
function withoutCalls(choice, final) {
  delete (choice.delta ?? choice.message)?.tool_calls;
  if (final && choice.finish_reason === 'tool_calls') choice.finish_reason = 'stop';
  if (!final) delete choice.finish_reason;
}

/**
 * Reads one answer of Mistral that is no stream. Gives the message of the
 * model and `release`, which hands the answer to the caller (`strip`: without
 * its tool calls).
 */
async function wholeTurn(upstream, res, plain, labels) {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of upstream.body ?? []) text += decoder.decode(chunk, {stream: true});
  text += decoder.decode();
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    // Handed on as it is.
  }
  countUsage(answer, labels);
  return {
    message: answer?.choices?.[0]?.message,
    keep() {},
    release(strip) {
      if (strip) {
        for (const choice of answer.choices) withoutCalls(choice, true);
        text = JSON.stringify(answer);
      }
      res.writeHead(upstream.status, head(upstream));
      res.write(plain ? plainAnswer(text) : text);
    },
  };
}

/**
 * Reads one stream of Mistral. Events with text go to the caller as they
 * arrive; from the first event with a tool call or the end of the answer on
 * they are held back, because only the whole round tells whose tools the
 * model asks for. Gives the message of the model and two ways to go on:
 * `keep` hands on the text held back and drops the calls (the round was one
 * of the server), `release` hands on what is held back and ends the stream
 * (`strip`: without the tool calls).
 */
async function streamedTurn(upstream, res, plain, labels) {
  const write = (data) => res.write(`data: ${plain ? plainAnswer(data) : data}\n\n`);
  const message = {role: 'assistant', content: '', tool_calls: []};
  const held = [];
  const decoder = new TextDecoder();
  const event = (line) => {
    const data = /^data: ?(.*?)\r?$/.exec(line)?.[1];
    if (data === undefined || data === '[DONE]') return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    countUsage(parsed, labels);
    const choice = parsed?.choices?.[0];
    message.content += contentText(choice?.delta?.content);
    for (const part of choice?.delta?.tool_calls ?? []) collectCall(message.tool_calls, part);
    if (held.length || !choice || choice.delta?.tool_calls?.length || choice.finish_reason) held.push(parsed);
    else write(data);
  };
  let rest = '';
  for await (const chunk of upstream.body ?? []) {
    const lines = (rest + decoder.decode(chunk, {stream: true})).split('\n');
    rest = lines.pop();
    lines.forEach(event);
  }
  event(rest + decoder.decode());
  message.tool_calls = message.tool_calls.map(({id, type, function: fn}) => ({id, type, function: fn}));
  return {
    message,
    keep() {
      for (const parsed of held) {
        const choice = parsed.choices?.[0];
        if (!choice?.delta?.content?.length) continue;
        withoutCalls(choice, false);
        write(JSON.stringify(parsed));
      }
    },
    release(strip) {
      for (const parsed of held) {
        if (strip) for (const choice of parsed.choices ?? []) withoutCalls(choice, true);
        write(JSON.stringify(parsed));
      }
      res.write('data: [DONE]\n\n');
    },
  };
}

/**
 * A chat request of an application with tools of the server. The model gets
 * them next to the caller's; as long as it asks for tools of the server, they
 * run here, their results are appended as `tool` messages and the model is
 * asked again. The caller gets one answer in Mistral's format, as a stream one
 * continuous stream: the text of every round as it arrives, never a call of a
 * tool of the server. The rounds in between are not in the history the caller
 * keeps, only the answer is.
 *
 * Calls of both kinds in one round: the caller's calls cannot go back together
 * with results of the server, because the caller keeps only what it gets, and
 * this service keeps nothing between requests: the results would be lost, or
 * the history of the caller would name calls without results. So the tools of
 * the server run, and each call of the caller gets the result DEFERRED ("not
 * run yet, call again if still needed") in this round only. The model asks
 * again, knowing the results; a round with only calls of the caller goes back
 * to the caller as it is, and its history stays valid: every call it sees it
 * answers itself.
 *
 * Limits: at most TOOL_ROUNDS rounds run tools here; after them the model is
 * asked once more with tool_choice "none" and has to answer with what it has.
 * A tool is called at most `limit` times in one request (web_search:
 * TOOL_SEARCHES, load_skill: TOOL_SKILLS), further calls get an error as the
 * result.
 * A caller that gives up stops the request at Mistral and the running tools.
 *
 * For the limit and the counter of the requests all rounds are one request of
 * the caller; the tokens of every round are counted (`labels`), as Mistral
 * bills them.
 */
async function chatWithTools(res, body, application, tools, signal, labels) {
  const messages = [...body.messages];
  const runs = new Map();
  // A caller that forces a tool call forces the first one; after a round of the server the model is free to answer.
  const forced = ['any', 'required'].includes(body.tool_choice);
  try {
    for (let round = 0; ; round++) {
      const last = round >= TOOL_ROUNDS;
      const choice = last ? {tool_choice: 'none'} : round && forced ? {tool_choice: 'auto'} : {};
      const upstream = await ask('/v1/chat/completions', {...body, messages, ...choice}, signal);
      if (!upstream.ok) {
        // In a running stream the status is out already: the catch below ends it with an error event.
        if (res.headersSent) throw new Refusal(502, `Mistral answers with status ${upstream.status}`);
        res.writeHead(upstream.status, head(upstream));
        for await (const chunk of upstream.body ?? []) res.write(chunk);
        break;
      }
      if (body.stream && !res.headersSent) res.writeHead(upstream.status, head(upstream));
      const turn = await (body.stream ? streamedTurn : wholeTurn)(upstream, res, application.plainText, labels);
      const calls = Array.isArray(turn.message?.tool_calls) ? turn.message.tool_calls : [];
      const tool = (call) => tools.find((entry) => entry.name === call?.function?.name);
      const own = calls.some(tool);
      if (!own || last) {
        // After the last round the model should not ask for tools; if it does, the calls are left out.
        turn.release(own);
        break;
      }
      turn.keep();
      const results = await Promise.all(calls.map((call) => (tool(call) ? runTool(tool(call), call, runs, application, signal) : DEFERRED)));
      messages.push(turn.message);
      calls.forEach((call, at) => messages.push({role: 'tool', tool_call_id: call.id, name: call.function?.name, content: results[at]}));
    }
  } catch (err) {
    if (signal.aborted) return;
    if (!res.headersSent) throw err;
    // A stream that began cannot change its status: an error event ends it.
    if (!(err instanceof Refusal)) console.error(`error: ${err?.message ?? err}`);
    const message = err instanceof Refusal ? err.message : 'internal error';
    res.write(`data: ${JSON.stringify({object: 'error', message, type: 'mistral_services_error', code: err instanceof Refusal ? err.status : 500})}\n\n`);
  }
  res.end();
}

// --- Images from the web ------------------------------------------------------

// Addresses an image is never fetched from: this host, its networks and
// everything that is not a public unicast address.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  // IPv4-mapped addresses (::ffff:a.b.c.d) BlockList checks against the IPv4 rules above.
  ['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}

function publicAddress(address) {
  const family = isIP(address);
  return family !== 0 && !BLOCKED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Name resolution for the fetch: refuses a name that leads to an address that is not public. */
function publicLookup(hostname, options, callback) {
  lookup(hostname, {...options, all: true}, (err, addresses) => {
    if (err) return callback(err);
    const blocked = addresses.find((entry) => !publicAddress(entry.address));
    if (blocked || !addresses.length) {
      return callback(Object.assign(new Error(`${hostname} is not a public address`), {code: 'ENOTPUBLIC'}));
    }
    if (options?.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** The address as it may be fetched, or a refusal. */
function webAddress(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    throw new Refusal(400, 'url must be an address on the web');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Refusal(400, 'url must be http or https');
  if (url.username || url.password) throw new Refusal(400, 'url must not carry a login');
  if (url.port && !['80', '443'].includes(url.port)) throw new Refusal(400, 'url must use the ports 80 or 443');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !publicAddress(host)) throw new Refusal(403, `${host} is not a public address`);
  if (/^(localhost|.*\.(localhost|local|internal|lan|home\.arpa))$/i.test(host)) throw new Refusal(403, `${host} is not a public address`);
  return url;
}

const IMAGE_TYPES = [
  {type: 'image/png', test: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47},
  {type: 'image/jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff},
  {type: 'image/gif', test: (b) => b.length > 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))},
  {
    type: 'image/webp',
    test: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];

/** One GET without following redirects: status, headers and at most `limit` bytes of the body. */
function getOnce(url, limit, signal) {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'GET',
        lookup: publicLookup,
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; mistral-services image fetch)',
          Accept: 'image/png,image/jpeg,image/gif,image/webp,text/html;q=0.5',
        },
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > limit) {
            response.destroy();
            reject(new Refusal(413, `the image is larger than ${Math.round(MAX_IMAGE / 1024 / 1024)} MB`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve({status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks)}));
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    request.end();
  });
}

/** The preview image a page names (og:image, twitter:image). */
function previewImage(html, base) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attribute = (name) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((v) => v !== undefined);
    const key = (attribute('property') ?? attribute('name') ?? '').toLowerCase();
    const content = attribute('content');
    if (content && ['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image'].includes(key)) {
      try {
        return new URL(content.replace(/&amp;/g, '&').trim(), base);
      } catch {
        // Not an address; look further.
      }
    }
  }
  return undefined;
}

/** Fetches an image from the web: redirects and the preview image of a page followed, every address checked. */
async function fetchImage(start, signal) {
  let url = start;
  let page = false;
  for (let hop = 0; hop < 6; hop++) {
    let answer;
    try {
      answer = await getOnce(url, MAX_IMAGE, signal);
    } catch (err) {
      if (err instanceof Refusal || signal.aborted) throw err;
      if (err?.code === 'ENOTPUBLIC') throw new Refusal(403, err.message);
      throw new Refusal(502, `${url.host} is not reachable: ${err?.code ?? err?.message ?? err}`);
    }
    if (answer.status >= 300 && answer.status < 400 && answer.headers.location) {
      url = webAddress(new URL(answer.headers.location, url).href);
      continue;
    }
    if (answer.status !== 200) throw new Refusal(502, `${url.host} answers with status ${answer.status}`);
    const image = IMAGE_TYPES.find((entry) => entry.test(answer.body));
    if (image) return {type: image.type, body: answer.body, url: url.href};
    const html = /html/i.test(String(answer.headers['content-type'] ?? '')) ? answer.body.toString('utf8') : '';
    const preview = !page && html ? previewImage(html, url) : undefined;
    if (!preview) throw new Refusal(415, 'the address is no PNG, JPEG, GIF or WebP image');
    page = true;
    url = webAddress(preview.href);
  }
  throw new Refusal(502, 'too many redirects');
}

/** POST /v1/web_image {"url": "…"}: the image itself as the answer. */
async function webImage(req, res) {
  const {url} = object(await readJson(req));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30_000);
  res.on('close', () => abort.abort());
  try {
    const image = await fetchImage(webAddress(url), abort.signal);
    res.writeHead(200, {
      'Content-Type': image.type,
      'Content-Length': image.body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Location': image.url,
    });
    res.end(image.body);
  } catch (err) {
    if (abort.signal.aborted && !res.writableEnded && !(err instanceof Refusal)) throw new Refusal(504, 'the image took too long');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// --- The search of this server --------------------------------------------------

/** A text on one line, at most `limit` characters; what is cut ends with "…". */
function clip(value, limit) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/**
 * Asks SearXNG for the terms and gives a short list of hits: title, address
 * and excerpt each, at most SEARCH_RESULTS of them, in SearXNG's order. The
 * terms travel in the body of a POST and are not logged. Gives up after
 * SEARCH_TIMEOUT (a refusal with 504) and when `signal` aborts (the error of
 * the abort, for the caller to tell by its signal).
 */
async function webSearch(query, signal) {
  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT);
  let found;
  try {
    const answer = await fetch(`${SEARCH_URL}/search`, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
      body: new URLSearchParams({q: query, format: 'json', categories: 'general', pageno: '1'}).toString(),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!answer.ok) {
      await answer.body?.cancel();
      throw new Refusal(502, `the search answers with status ${answer.status}`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of answer.body ?? []) {
      size += chunk.length;
      if (size > SEARCH_ANSWER) throw new Refusal(502, 'the answer of the search is too large');
      chunks.push(chunk);
    }
    found = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    if (signal?.aborted || err instanceof Refusal) throw err;
    if (timeout.aborted) throw new Refusal(504, 'the search took too long');
    if (err instanceof SyntaxError) throw new Refusal(502, 'the answer of the search is not JSON');
    throw new Refusal(502, `the search is not reachable: ${err?.cause?.code ?? err?.message ?? err}`);
  }
  const results = [];
  for (const hit of Array.isArray(found?.results) ? found.results : []) {
    // Only addresses on the web; a hit without one is no source.
    if (typeof hit?.url !== 'string' || hit.url.length > SEARCH_ADDRESS || !/^https?:\/\/\S+$/i.test(hit.url)) continue;
    results.push({title: clip(hit.title, SEARCH_TITLE) || hit.url, url: hit.url, snippet: clip(hit.content, SEARCH_SNIPPET)});
    if (results.length >= SEARCH_RESULTS) break;
  }
  return results;
}

/** POST /v1/search {"query": "…"}: the hits as {"results": [{title, url, snippet}]}. */
async function search(req, res, application) {
  const {query} = object(await readJson(req));
  const terms = typeof query === 'string' ? query.replace(/\s+/g, ' ').trim() : '';
  if (!terms) throw new Refusal(400, 'query must be a text');
  if (terms.length > SEARCH_QUERY) throw new Refusal(400, `query must be at most ${SEARCH_QUERY} characters`);
  // The caller gave up: stop the search at SearXNG too.
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) abort.abort();
  });
  count('searches', {application: application.name, service: 'search'}, 1);
  let results;
  try {
    results = await webSearch(terms, abort.signal);
  } catch (err) {
    if (abort.signal.aborted) return;
    throw err;
  }
  send(res, 200, {results});
}

async function handle(req, res) {
  const path = (req.url ?? '').split('?')[0];
  if (req.method === 'GET' && path === '/healthz') return send(res, 200, {status: 'ok'});
  // Outside PREFIX: the OpenCloud proxy only hands on what is below it.
  if (req.method === 'GET' && path === '/metrics') {
    res.writeHead(200, {'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store'});
    return res.end(metrics());
  }
  if (!path.startsWith(`${PREFIX}/`)) return refuse(res, 404, 'not found');
  const application = authorized(req);
  if (!application) return refuse(res, 401, 'unauthorized');
  // For the log line and the counters.
  req.application = application.name;
  const open = (service) => {
    req.service = service;
    if (!application.services.includes(service)) throw new Refusal(403, `${service} is not open to ${application.name}`);
  };
  const endpoint = `${req.method} ${path.slice(PREFIX.length)}`;
  // What is offered to this application: the editor asks once and shows only that.
  if (endpoint === 'GET /v1/services') {
    return send(res, 200, {
      services: services.filter((service) => application.services.includes(service)),
      model: DEFAULT_MODEL.id,
      models: MODELS,
      ...(WEB_SEARCH ? {search_model: SEARCH_MODEL} : {}),
      ...(MAX_TOKENS ? {max_tokens: MAX_TOKENS} : {}),
    });
  }
  if (endpoint === 'POST /v1/web_image') {
    open('web_images');
    if (!services.includes('web_images')) return refuse(res, 404, 'web_images is not offered');
    return webImage(req, res);
  }
  if (endpoint === 'POST /v1/search') {
    open('search');
    if (!services.includes('search')) return refuse(res, 404, 'search is not offered');
    admit(application, 'search');
    return search(req, res, application);
  }
  // The skills, as read at start: the list, and one with its text. The name
  // is only looked up among them, never used as a path.
  if (endpoint === 'GET /v1/skills' || endpoint.startsWith('GET /v1/skills/')) {
    open('skills');
    if (!services.includes('skills')) return refuse(res, 404, 'skills is not offered');
    if (endpoint === 'GET /v1/skills') {
      return send(res, 200, {skills: [...SKILLS.values()].map(({name, description}) => ({name, description}))});
    }
    const name = endpoint.slice('GET /v1/skills/'.length);
    const skill = SKILL_NAME.test(name) ? SKILLS.get(name) : undefined;
    if (!skill) return refuse(res, 404, 'unknown skill');
    return send(res, 200, {name: skill.name, description: skill.description, text: skill.text});
  }
  const route = ROUTES[endpoint];
  if (!route) return refuse(res, 404, 'not found');
  open(route.service);
  if (!services.includes(route.service)) return refuse(res, 404, `${route.service} is not offered`);
  admit(application, route.service);
  await forward(req, res, route, application);
}

const server = createServer((req, res) => {
  const started = Date.now();
  res.on('close', () => {
    if (!['/healthz', '/metrics'].includes(req.url)) {
      // The application the key stands for; "-" when the request presented none.
      console.log(`${req.method} ${(req.url ?? '').split('?')[0]} ${res.statusCode} ${Date.now() - started}ms ${req.application ?? '-'}`);
    }
    // Requests of an application for one of the services; the rest (no key, unknown endpoints) is in the log only.
    if (req.application && req.service) {
      const labels = {application: req.application, service: req.service, status: res.statusCode};
      count('requests', labels, 1);
      count('seconds', labels, (Date.now() - started) / 1000);
    }
  });
  handle(req, res).catch((err) => {
    const status = err instanceof Refusal ? err.status : 500;
    if (!(err instanceof Refusal)) console.error(`error: ${err?.message ?? err}`);
    if (res.headersSent) res.end();
    else refuse(res, status, err instanceof Refusal ? err.message : 'internal error', err instanceof Refusal ? err.headers : undefined);
  });
});

server.listen(PORT, () => {
  if (!GATEWAY_KEY) console.error('mistral-services: LLM_GATEWAY_KEY is not set in .env; every request of the typst-editor is refused.');
  if (GATEWAY_KEY && GATEWAY_KEY === EURO_OFFICE_KEY) {
    console.error('mistral-services: LLM_EURO_OFFICE_KEY equals LLM_GATEWAY_KEY; every request counts as typst-editor. Set two different keys.');
  }
  const models = MODELS.map((model) => (model.effort ? `${model.id} (${model.effort})` : model.id)).join(', ');
  const research = services.includes('web_search') ? `, research with ${SEARCH_MODEL}` : '';
  const mistral = MISTRAL_KEY ? ` with ${models}${research}` : ' (LLM_MISTRAL_API_KEY is not set)';
  const offered = `offering ${services.join(', ') || 'nothing'}${mistral}`;
  const callers = APPLICATIONS.filter((application) => application.key).map((application) => {
    const {name, model} = application;
    return model ? `${name} (${model.effort ? `${model.id}, ${model.effort}` : model.id})` : name;
  });
  if (SKILLS.size) console.log(`mistral-services: skills ${[...SKILLS.keys()].join(', ')}`);
  for (const application of APPLICATIONS.filter((application) => application.key && services.includes('chat'))) {
    const tools = serverTools(application).map((tool) => `${tool.name} (at most ${tool.limit} a request)`);
    if (tools.length) console.log(`mistral-services: tools for ${application.name}: ${tools.join(', ')}, at most ${TOOL_ROUNDS} rounds`);
    if (serverTools(application).some((tool) => tool.name === 'load_skill')) {
      const names = skillsOf(application).map((skill) => skill.name);
      const cut = names.length > CATALOG_SKILLS ? ` (only the first ${CATALOG_SKILLS} are in the catalog)` : '';
      console.log(`mistral-services: skills for ${application.name}: ${names.join(', ')}${cut}`);
    }
  }
  if (RPM) console.log(`mistral-services: at most ${RPM} requests a minute for each application`);
  console.log(`mistral-services: ${offered}, open to ${callers.join(', ') || 'nobody'}, listening on ${PORT}`);
});

// Stop at once: open answers are streams that would keep the server alive.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
