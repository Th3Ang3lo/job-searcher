'use strict';

const crypto = require('node:crypto');

const { fetchJobDetail: fetchLinkedInJobDetail } = require('./linkedin');
const {
  canonicalJobUrl,
  cleanText,
  decodeEntities,
  extractJobId,
  htmlToText,
  sleep,
} = require('./util');

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const INHIRE_API = 'https://api.inhire.app';
const TIMEOUT_MS = 30000;
const MAX_GENERIC_DESCRIPTION_CHARS = 20000;
const MIN_BODY_DESCRIPTION_CHARS = 200;
const MIN_META_DESCRIPTION_CHARS = 80;

const WORKPLACE_LABELS = {
  remote: 'Remoto',
  remoto: 'Remoto',
  hybrid: 'Híbrido',
  hibrido: 'Híbrido',
  'on-site': 'Presencial',
  onsite: 'Presencial',
  'on_site': 'Presencial',
  presencial: 'Presencial',
};

function toUrl(value) {
  try {
    const url = value instanceof URL ? value : new URL(String(value || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

/** Aceita links sem esquema ("empresa.inhire.app/vagas/...") e devolve a URL completa. */
function normalizeJobUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(raw)) return `https://${raw}`;
  return raw;
}

function isLinkedInHost(hostname) {
  return /(^|\.)linkedin\.com$/i.test(hostname || '');
}

function isLinkedInJobUrl(value) {
  const url = toUrl(value);
  return Boolean(url && isLinkedInHost(url.hostname) && /\/jobs\//i.test(url.pathname));
}

/**
 * Reconhece páginas de vaga do inhire: https://<subdominio>.inhire.app/vagas/<uuid>/<slug>
 * (o segmento "vagas" pode vir depois de um careerPageId).
 */
function parseInhireJobUrl(value) {
  const url = toUrl(value);
  if (!url || !/(^|\.)inhire\.app$/i.test(url.hostname)) return null;

  const segments = url.pathname.split('/').filter(Boolean);
  const index = segments.indexOf('vagas');
  if (index === -1 || index + 1 >= segments.length) return null;

  const jobId = segments[index + 1];
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) {
    return null;
  }

  return { subdomain: url.hostname.split('.')[0], jobId };
}

/**
 * Id estável para nomear o artefato: id numérico do LinkedIn, UUID do inhire ou
 * um hash curto da URL para os demais sites.
 */
function deriveJobId(value) {
  const url = toUrl(value);
  if (!url) return null;

  if (isLinkedInHost(url.hostname)) return extractJobId(url.href);

  const inhire = parseInhireJobUrl(url);
  if (inhire) return inhire.jobId;

  const normalized = new URL(url.href);
  normalized.hash = '';
  const digest = crypto.createHash('sha1').update(normalized.href).digest('hex').slice(0, 12);
  return `web-${digest}`;
}

/**
 * Converte o argumento de --job em uma vaga. Aceita id numérico do LinkedIn,
 * link do LinkedIn ou link de qualquer outro site. Retorna null se não houver
 * como identificar a vaga.
 */
function jobFromArgument(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;

  if (/^\d{6,}$/.test(raw)) {
    return { id: raw, link: canonicalJobUrl(raw), company: '', title: '', salary: '' };
  }

  const url = toUrl(normalizeJobUrl(raw));
  if (!url) return null;

  if (isLinkedInHost(url.hostname)) {
    const id = extractJobId(url.href);
    if (!id) return null;
    return { id, link: canonicalJobUrl(id), company: '', title: '', salary: '' };
  }

  const id = deriveJobId(url.href);
  if (!id) return null;

  url.hash = '';
  return { id, link: url.href, company: '', title: '', salary: '' };
}

function decodeBody(buffer, contentType) {
  const match = /charset=["']?([^;"'\s]+)/i.exec(contentType || '');
  const encoding = (match ? match[1] : 'utf-8').toLowerCase();
  try {
    return new TextDecoder(encoding).decode(buffer);
  } catch {
    return buffer.toString('utf8');
  }
}

/** Baixa o HTML de uma página de vaga comum, com uma nova tentativa em falhas transitórias. */
async function fetchPageHtml(
  url,
  { attempts = 2, timeoutMs = TIMEOUT_MS, label = 'página da vaga' } = {}
) {
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await sleep(1500 * attempt);
        continue;
      }
      break;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (response.ok) return decodeBody(buffer, response.headers.get('content-type'));

    const error = new Error(`O site da vaga respondeu HTTP ${response.status} em ${label}`);
    error.status = response.status;
    error.rateLimited = response.status === 429;
    lastError = error;

    if (response.status !== 429 && response.status < 500) break;
    if (attempt < attempts) await sleep(2000 * attempt);
  }

  throw lastError || new Error(`Falha ao acessar ${label}`);
}

async function fetchJson(url, { headers = {}, timeoutMs = TIMEOUT_MS, label = 'API da vaga' } = {}) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Falha de rede ao acessar ${label}: ${error.message}`);
  }

  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${label} respondeu HTTP ${response.status}`);
    error.status = response.status;
    error.rateLimited = response.status === 429;
    throw error;
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} não devolveu JSON válido.`);
  }
}

function parseAttributes(tag) {
  const attributes = {};
  const regex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match;
  while ((match = regex.exec(tag))) {
    attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

function parseMetaTags(html) {
  const tags = {};
  const regex = /<meta\b[^>]*>/gi;
  let match;
  while ((match = regex.exec(String(html || '')))) {
    const attributes = parseAttributes(match[0]);
    const key = (attributes.property || attributes.name || '').trim().toLowerCase();
    const content = (attributes.content || '').trim();
    if (key && content && !tags[key]) tags[key] = content;
  }
  return tags;
}

function parseJsonLdBlocks(html) {
  const blocks = [];
  const regex =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(String(html || '')))) {
    const raw = match[1]
      .replace(/^\s*<!--/, '')
      .replace(/-->\s*$/, '')
      .trim();
    if (!raw) continue;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      // JSON-LD malformado é comum; ignora e tenta os outros blocos.
    }
  }
  return blocks;
}

function findJobPosting(node, depth = 0) {
  if (!node || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findJobPosting(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof node !== 'object') return null;

  const type = node['@type'];
  if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) {
    return node;
  }

  return findJobPosting(node['@graph'], depth + 1);
}

function jsonLdJobPosting(html) {
  for (const block of parseJsonLdBlocks(html)) {
    const posting = findJobPosting(block);
    if (posting) return posting;
  }
  return null;
}

function organizationName(organization) {
  if (!organization) return '';
  if (typeof organization === 'string') return cleanText(organization);
  if (Array.isArray(organization)) return organizationName(organization[0]);
  return cleanText(organization.name || '');
}

function placeName(place) {
  if (!place) return '';
  if (typeof place === 'string') return cleanText(place);
  if (Array.isArray(place)) {
    return place.map(placeName).filter(Boolean).join(', ');
  }

  const address = place.address || place;
  if (typeof address === 'string') return cleanText(address);

  const locality = address.addressLocality;
  const region = address.addressRegion;
  const country = address.addressCountry;
  const countryName =
    country && typeof country === 'object' ? country.name || country.addressCountry : country;

  return cleanText(
    [locality, region, countryName].filter((part) => typeof part === 'string' && part.trim()).join(', ')
  );
}

function jsonLdLocation(posting) {
  if (!posting) return '';
  const location = placeName(posting.jobLocation);
  if (location) return location;
  if (String(posting.jobLocationType || '').toUpperCase() === 'TELECOMMUTE') return 'Remoto';
  return '';
}

function jsonLdSalary(baseSalary) {
  if (!baseSalary) return '';
  const salary = Array.isArray(baseSalary) ? baseSalary[0] : baseSalary;
  if (!salary || typeof salary !== 'object') return '';

  const value = salary.value && typeof salary.value === 'object' ? salary.value : salary;
  const currency = String(salary.currency || value.currency || '').trim();
  const unit = String(value.unitText || salary.unitText || '').trim().toLowerCase();

  const amount = (number) => {
    if (number == null || number === '' || typeof number === 'object') return '';
    const parsed = Number(number);
    if (!Number.isFinite(parsed)) return String(number);
    return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(parsed);
  };

  const min = amount(value.minValue);
  const max = amount(value.maxValue);
  const single = amount(value.value != null ? value.value : salary.value);
  const range = min && max ? `${min} – ${max}` : min || max || single;
  if (!range) return '';

  return [currency, range, unit ? `/ ${unit}` : ''].filter(Boolean).join(' ').trim();
}

function stripNoise(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

function firstMatch(source, regex) {
  const match = String(source || '').match(regex);
  return match ? match[1] : '';
}

function visibleText(html) {
  const source = String(html || '');
  const main =
    firstMatch(source, /<main\b[^>]*>([\s\S]*?)<\/main>/i) ||
    firstMatch(source, /<article\b[^>]*>([\s\S]*?)<\/article>/i) ||
    firstMatch(source, /<body\b[^>]*>([\s\S]*?)<\/body>/i) ||
    source;
  return htmlToText(stripNoise(main));
}

/**
 * Extrai os dados da vaga de uma página comum, na ordem: JSON-LD JobPosting,
 * tags OpenGraph/meta e, por fim, o texto visível da página.
 */
function extractJobFromHtml(html, link = '') {
  const source = String(html || '');
  const posting = jsonLdJobPosting(source);
  const meta = parseMetaTags(source);
  const pageTitle = firstMatch(source, /<title[^>]*>([\s\S]*?)<\/title>/i);

  const title = cleanText(
    (posting && posting.title) ||
      meta['og:title'] ||
      meta['twitter:title'] ||
      pageTitle
  );
  const company = organizationName(posting && posting.hiringOrganization) || meta['og:site_name'] || '';
  const location = jsonLdLocation(posting);
  const salary = jsonLdSalary(posting && posting.baseSalary);

  const jsonLdDescription = htmlToText(
    decodeEntities((posting && posting.description) || '')
  );
  const bodyDescription = visibleText(source);
  const metaDescription = cleanText(meta['og:description'] || meta.description || '');

  let description = '';
  if (jsonLdDescription) description = jsonLdDescription;
  else if (bodyDescription.length >= MIN_BODY_DESCRIPTION_CHARS) description = bodyDescription;
  else if (metaDescription.length >= MIN_META_DESCRIPTION_CHARS) description = metaDescription;

  if (description.length > MAX_GENERIC_DESCRIPTION_CHARS) {
    description = `${description.slice(0, MAX_GENERIC_DESCRIPTION_CHARS).trimEnd()}…`;
  }

  const url = toUrl(link);
  if (!title) {
    throw new Error(
      `Não foi possível identificar o título da vaga${url ? ` em ${url.hostname}` : ''}.`
    );
  }
  if (!description) {
    throw new Error(
      `Não foi possível extrair a descrição da vaga${url ? ` de ${url.hostname}` : ''}; ` +
        'a página pode depender de JavaScript ou bloquear o acesso.'
    );
  }

  return {
    id: link ? deriveJobId(link) : null,
    title,
    company,
    location,
    salary,
    description,
    link: link || '',
  };
}

function workplaceLabel(value) {
  return WORKPLACE_LABELS[String(value || '').trim().toLowerCase()] || '';
}

function inhireJobToDetail(payload, { jobId, link }) {
  const contract = Array.isArray(payload.contractType)
    ? payload.contractType.filter(Boolean).join(', ')
    : String(payload.contractType || '').trim();
  const workType = workplaceLabel(payload.workplaceType);
  const location = [cleanText(payload.location || ''), workType].filter(Boolean).join(' · ');

  const description = htmlToText(payload.description || '');
  const parts = [];
  if (contract) parts.push(`Tipo de contratação: ${contract}`);
  if (description) parts.push(description);

  const detail = {
    id: jobId,
    title: cleanText(payload.displayName || payload.title || ''),
    company: cleanText(payload.tenantName || ''),
    location,
    salary: '',
    description: parts.join('\n\n'),
    link,
  };

  if (!detail.title) throw new Error('A vaga do inhire não tem título.');
  if (!description) throw new Error('A vaga do inhire não tem descrição.');

  return detail;
}

async function fetchInhireJobDetail(parsed, link, { fetchJson: fetchJsonImpl = fetchJson } = {}) {
  const { subdomain, jobId } = parsed;

  let tenantId = subdomain;
  try {
    const config = await fetchJsonImpl(
      `${INHIRE_API}/tenants/public/config/resolve/${encodeURIComponent(subdomain)}`,
      { label: `configuração do inhire (${subdomain})` }
    );
    const resolved = config && config.tenant && config.tenant.id;
    if (resolved) tenantId = String(resolved);
  } catch {
    // Sem a resolução, tenta direto com o subdomínio como tenant.
  }

  const payload = await fetchJsonImpl(
    `${INHIRE_API}/job-posts/public/pages/${encodeURIComponent(jobId)}`,
    {
      headers: { 'X-Tenant': tenantId },
      label: `vaga do inhire (${jobId})`,
    }
  );

  return inhireJobToDetail(payload, { jobId, link });
}

/** Busca a descrição da vaga a partir de qualquer link suportado. */
async function fetchJobDetailFromUrl(
  value,
  {
    fetchText = fetchPageHtml,
    fetchJson: fetchJsonImpl = fetchJson,
    fetchLinkedIn = fetchLinkedInJobDetail,
  } = {}
) {
  const url = toUrl(normalizeJobUrl(value));
  if (!url) throw new Error(`Link de vaga inválido: ${value}`);

  if (isLinkedInJobUrl(url)) {
    const id = extractJobId(url.href);
    if (!id) throw new Error('O link do LinkedIn não contém um id de vaga.');
    return fetchLinkedIn(id);
  }

  const inhire = parseInhireJobUrl(url);
  if (inhire) {
    url.hash = '';
    return fetchInhireJobDetail(inhire, url.href, { fetchJson: fetchJsonImpl });
  }

  url.hash = '';
  const html = await fetchText(url.href, { label: `página da vaga (${url.hostname})` });
  return extractJobFromHtml(html, url.href);
}

/**
 * `fetchDetail` usado pelo lote do tailoring: decide entre LinkedIn, inhire ou
 * página comum a partir da vaga (link ou id).
 */
async function fetchJobDetailFor(job, options = {}) {
  if (!job) throw new Error('Vaga não informada.');
  const fetchLinkedIn = options.fetchLinkedIn || fetchLinkedInJobDetail;

  if (job.link) {
    const url = toUrl(normalizeJobUrl(job.link));
    if (url && isLinkedInJobUrl(url)) {
      const id = job.id || extractJobId(url.href);
      if (!id) throw new Error('O link do LinkedIn não contém um id de vaga.');
      return fetchLinkedIn(id);
    }
    if (url) return fetchJobDetailFromUrl(url.href, options);
  }

  if (job.id) return fetchLinkedIn(job.id);
  throw new Error('Vaga sem link ou id válido.');
}

module.exports = {
  normalizeJobUrl,
  isLinkedInJobUrl,
  parseInhireJobUrl,
  deriveJobId,
  jobFromArgument,
  parseMetaTags,
  parseJsonLdBlocks,
  findJobPosting,
  jsonLdJobPosting,
  extractJobFromHtml,
  inhireJobToDetail,
  fetchPageHtml,
  fetchJson,
  fetchInhireJobDetail,
  fetchJobDetailFromUrl,
  fetchJobDetailFor,
};
