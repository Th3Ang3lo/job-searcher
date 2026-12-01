'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const { chatCompletion, parseJson } = require('./llm');
const { normalizeText } = require('./util');

const MASTER_SCHEMA_VERSION = 1;
const SUPPORTED_LANGUAGES = ['pt-BR', 'en'];
const MAX_MASTER_CHARS = 100000;
const MAX_SUMMARY_CHARS = 4000;
const MAX_HIGHLIGHT_CHARS = 1000;
const MAX_HIGHLIGHTS = 20;
const MAX_SKILL_KEYWORD_CHARS = 100;

const MONTHS = {
  jan: 1,
  janeiro: 1,
  january: 1,
  fev: 2,
  fevereiro: 2,
  feb: 2,
  february: 2,
  mar: 3,
  marco: 3,
  march: 3,
  abr: 4,
  abril: 4,
  apr: 4,
  april: 4,
  mai: 5,
  maio: 5,
  may: 5,
  jun: 6,
  junho: 6,
  june: 6,
  jul: 7,
  julho: 7,
  july: 7,
  ago: 8,
  agosto: 8,
  aug: 8,
  august: 8,
  set: 9,
  setembro: 9,
  sep: 9,
  sept: 9,
  september: 9,
  out: 10,
  outubro: 10,
  oct: 10,
  october: 10,
  nov: 11,
  novembro: 11,
  november: 11,
  dez: 12,
  dezembro: 12,
  dec: 12,
  december: 12,
};

const TEXT_LABELS = {
  'pt-BR': {
    summary: 'Resumo Profissional',
    skills: 'Habilidades',
    experience: 'Experiência Profissional',
    education: 'Formação Acadêmica',
    projects: 'Projetos',
    certificates: 'Certificações',
    languages: 'Idiomas',
    present: 'Atual',
  },
  en: {
    summary: 'Professional Summary',
    skills: 'Skills',
    experience: 'Work Experience',
    education: 'Education',
    projects: 'Projects',
    certificates: 'Certifications',
    languages: 'Languages',
    present: 'Present',
  },
};

class MasterResumeError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'MasterResumeError';
    this.errors = Array.isArray(errors) ? errors : [];
  }
}

function normalizeWhitespace(value) {
  if (value == null) return '';
  if (typeof value === 'object') return '';
  return String(value)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLanguage(value) {
  const text = normalizeText(value).replace(/_/g, '-');
  if (!text) return null;
  if (['pt', 'pt-br', 'ptbr', 'portugues', 'portuguese'].includes(text)) return 'pt-BR';
  if (['en', 'en-us', 'en-gb', 'enus', 'english', 'ingles'].includes(text)) return 'en';
  return null;
}

function normalizeDateValue(value, { end = false } = {}) {
  const text = normalizeWhitespace(value);
  if (!text) return '';

  const key = normalizeText(text);
  if (end && /^(atual|presente|present|o momento|now|hoje|today|em andamento)$/.test(key)) {
    return '';
  }

  let match = text.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);
  if (match) {
    const month = Number(match[2]);
    if (month >= 1 && month <= 12) return `${match[1]}-${String(month).padStart(2, '0')}`;
  }

  match = text.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (match) {
    const month = Number(match[1]);
    if (month >= 1 && month <= 12) return `${match[2]}-${String(month).padStart(2, '0')}`;
  }

  match = text.match(/^(\d{4})$/);
  if (match) return match[1];

  match = key.match(/^([a-z]+)(?:\s+de)?\s+(\d{4})$/);
  if (match && MONTHS[match[1]]) {
    return `${match[2]}-${String(MONTHS[match[1]]).padStart(2, '0')}`;
  }

  return text;
}

function isValidDateValue(value) {
  if (!value) return true;
  if (/^\d{4}$/.test(value)) return true;
  const match = value.match(/^(\d{4})-(\d{2})$/);
  return Boolean(match && Number(match[2]) >= 1 && Number(match[2]) <= 12);
}

function stringList(value, { maxLength = MAX_HIGHLIGHT_CHARS, maxItems = MAX_HIGHLIGHTS } = {}) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  const seen = new Set();
  const result = [];

  for (const item of items) {
    if (item != null && typeof item === 'object') continue;
    const text = normalizeWhitespace(item);
    if (!text) continue;
    const key = normalizeText(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(text.slice(0, maxLength));
    if (result.length >= maxItems) break;
  }

  return result;
}

function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const network = normalizeWhitespace(raw.network);
  const username = normalizeWhitespace(raw.username);
  const url = normalizeWhitespace(raw.url);
  if (!network && !username && !url) return null;
  return { network, username, url };
}

function normalizeLocation(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    const city = normalizeWhitespace(raw);
    return city ? { city, region: '', countryCode: '' } : null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const location = {
    city: normalizeWhitespace(raw.city),
    region: normalizeWhitespace(raw.region),
    countryCode: normalizeWhitespace(raw.countryCode || raw.country),
  };
  return location.city || location.region || location.countryCode ? location : null;
}

function normalizeBasics(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const basics = {
    name: normalizeWhitespace(source.name),
    label: normalizeWhitespace(source.label),
    email: normalizeWhitespace(source.email),
    phone: normalizeWhitespace(source.phone),
    url: normalizeWhitespace(source.url),
    summary: normalizeWhitespace(source.summary).slice(0, MAX_SUMMARY_CHARS),
    location: normalizeLocation(source.location),
    profiles: Array.isArray(source.profiles)
      ? source.profiles.map(normalizeProfile).filter(Boolean)
      : [],
  };
  return basics;
}

function normalizeWorkItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = {
    name: normalizeWhitespace(raw.name ?? raw.company),
    position: normalizeWhitespace(raw.position ?? raw.title),
    url: normalizeWhitespace(raw.url),
    startDate: normalizeDateValue(raw.startDate),
    endDate: normalizeDateValue(raw.endDate, { end: true }),
    location: normalizeWhitespace(raw.location),
    summary: normalizeWhitespace(raw.summary),
    highlights: stringList(raw.highlights),
  };
  if (!item.name && !item.position && !item.highlights.length) return null;
  return item;
}

function normalizeEducationItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = {
    institution: normalizeWhitespace(raw.institution ?? raw.school),
    url: normalizeWhitespace(raw.url),
    area: normalizeWhitespace(raw.area ?? raw.field ?? raw.course),
    studyType: normalizeWhitespace(raw.studyType ?? raw.degree),
    startDate: normalizeDateValue(raw.startDate),
    endDate: normalizeDateValue(raw.endDate, { end: true }),
    score: normalizeWhitespace(raw.score),
    courses: stringList(raw.courses, { maxLength: 300 }),
  };
  if (!item.institution && !item.area && !item.studyType) return null;
  return item;
}

function normalizeSkills(raw) {
  const items = Array.isArray(raw) ? raw : [];
  const groups = [];
  const loose = [];

  for (const item of items) {
    if (typeof item === 'string') {
      loose.push(item);
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;

    const name = normalizeWhitespace(item.name ?? item.label);
    if (Array.isArray(item.keywords)) {
      const keywords = stringList(item.keywords, {
        maxLength: MAX_SKILL_KEYWORD_CHARS,
        maxItems: 100,
      });
      if (!keywords.length) continue;
      if (name) groups.push({ name, keywords });
      else loose.push(...keywords);
    } else if (name) {
      loose.push(name);
    }
  }

  if (loose.length) {
    groups.unshift({
      name: '',
      keywords: stringList(loose, { maxLength: MAX_SKILL_KEYWORD_CHARS, maxItems: 100 }),
    });
  }

  const seen = new Set();
  return groups
    .map((group) => {
      const keywords = [];
      for (const keyword of group.keywords) {
        const key = normalizeText(keyword);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        keywords.push(keyword);
      }
      return { name: group.name, keywords };
    })
    .filter((group) => group.keywords.length);
}

function normalizeCertificates(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const name = normalizeWhitespace(item.name);
      if (!name) return null;
      return {
        name,
        issuer: normalizeWhitespace(item.issuer),
        date: normalizeDateValue(item.date),
        url: normalizeWhitespace(item.url),
      };
    })
    .filter(Boolean);
}

function normalizeLanguages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const language = normalizeWhitespace(item.language);
      if (!language) return null;
      return { language, fluency: normalizeWhitespace(item.fluency) };
    })
    .filter(Boolean);
}

function normalizeProjects(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const name = normalizeWhitespace(item.name);
      if (!name) return null;
      return {
        name,
        description: normalizeWhitespace(item.description),
        url: normalizeWhitespace(item.url),
        startDate: normalizeDateValue(item.startDate),
        endDate: normalizeDateValue(item.endDate, { end: true }),
        keywords: stringList(item.keywords, { maxLength: MAX_SKILL_KEYWORD_CHARS, maxItems: 100 }),
        highlights: stringList(item.highlights),
      };
    })
    .filter(Boolean);
}

/**
 * Normaliza o JSON do currículo mestre para o subconjunto JSON Resume usado
 * pelo projeto. Não valida regras de negócio; use validateMasterResume.
 */
function normalizeMasterResume(raw, { defaultLanguage = 'pt-BR' } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MasterResumeError('O currículo mestre precisa ser um objeto JSON.');
  }

  if (raw.schemaVersion != null && Number(raw.schemaVersion) !== MASTER_SCHEMA_VERSION) {
    throw new MasterResumeError(
      `Versão de schema não suportada: ${raw.schemaVersion}. Use ${MASTER_SCHEMA_VERSION}.`
    );
  }

  const warnings = [];
  const metaRaw = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  const requestedLanguage = normalizeLanguage(metaRaw.language);
  const language = requestedLanguage || defaultLanguage;
  if (metaRaw.language && !requestedLanguage) {
    warnings.push(
      `Idioma "${metaRaw.language}" não suportado; usando ${language}. Use pt-BR ou en.`
    );
  }

  const resume = {
    schemaVersion: MASTER_SCHEMA_VERSION,
    meta: { language },
    basics: normalizeBasics(raw.basics),
    work: Array.isArray(raw.work)
      ? raw.work.map(normalizeWorkItem).filter(Boolean)
      : [],
    education: Array.isArray(raw.education)
      ? raw.education.map(normalizeEducationItem).filter(Boolean)
      : [],
    skills: normalizeSkills(raw.skills),
    projects: normalizeProjects(raw.projects),
    certificates: normalizeCertificates(raw.certificates),
    languages: normalizeLanguages(raw.languages),
  };

  return { resume, warnings };}

function validateMasterResume(resume) {
  const errors = [];
  const warnings = [];

  if (!resume || typeof resume !== 'object' || Array.isArray(resume)) {
    return { errors: ['O currículo mestre precisa ser um objeto JSON.'], warnings };
  }

  const basics = resume.basics || {};
  if (!normalizeWhitespace(basics.name)) {
    errors.push('Informe o nome em basics.name.');
  }
  if (!basics.email && !basics.phone) {
    errors.push('Informe ao menos um contato: basics.email ou basics.phone.');
  }
  if (basics.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(basics.email)) {
    errors.push(`E-mail inválido: ${basics.email}.`);
  }
  if (!resume.work?.length && !resume.education?.length && !resume.projects?.length) {
    errors.push('Inclua ao menos uma experiência, formação ou projeto.');
  }
  if (!basics.summary) warnings.push('Sem resumo em basics.summary; o currículo gerado pode ficar mais fraco.');
  if (!resume.skills?.length) warnings.push('Sem habilidades em skills.');

  (resume.work || []).forEach((item, index) => {
    const label = `Experiência ${index + 1}`;
    if (!item.name) errors.push(`${label}: informe a empresa (name).`);
    if (!item.position) errors.push(`${label}: informe o cargo (position).`);
    if (!item.startDate) errors.push(`${label}: informe a data de início (startDate).`);
    if (!isValidDateValue(item.startDate)) errors.push(`${label}: data de início inválida (${item.startDate}).`);
    if (item.endDate && !isValidDateValue(item.endDate)) {
      errors.push(`${label}: data de fim inválida (${item.endDate}).`);
    }
    if (item.highlights.length > MAX_HIGHLIGHTS) {
      errors.push(`${label}: máximo de ${MAX_HIGHLIGHTS} destaques.`);
    }
  });

  (resume.education || []).forEach((item, index) => {
    const label = `Formação ${index + 1}`;
    if (!item.institution) errors.push(`${label}: informe a instituição (institution).`);
    if (item.startDate && !isValidDateValue(item.startDate)) {
      errors.push(`${label}: data de início inválida (${item.startDate}).`);
    }
    if (item.endDate && !isValidDateValue(item.endDate)) {
      errors.push(`${label}: data de fim inválida (${item.endDate}).`);
    }
  });

  (resume.certificates || []).forEach((item, index) => {
    if (item.date && !isValidDateValue(item.date)) {
      errors.push(`Certificação ${index + 1}: data inválida (${item.date}).`);
    }
  });

  const size = JSON.stringify(resume).length;
  if (size > MAX_MASTER_CHARS) {
    errors.push(`Currículo mestre muito grande (${size} caracteres; máximo ${MAX_MASTER_CHARS}).`);
  }

  return { errors, warnings };
}

function dateRangeText(item, labels) {
  const start = item.startDate || '';
  const end = item.endDate || labels.present;
  return start ? `${start} – ${end}` : end;
}

/**
 * Texto corrido do currículo mestre, usado como contexto legível e para
 * extrair tecnologias. Inclui nomes de empresas/instituições.
 */
function masterResumeToText(resume) {
  if (!resume) return '';
  const language = normalizeLanguage(resume.meta?.language) || 'pt-BR';
  const labels = TEXT_LABELS[language];
  const basics = resume.basics || {};
  const lines = [];

  if (basics.name) lines.push(basics.name);
  if (basics.label) lines.push(basics.label);

  const contact = [basics.email, basics.phone];
  if (basics.location) {
    contact.push(
      [basics.location.city, basics.location.region, basics.location.countryCode]
        .filter(Boolean)
        .join(', ')
    );
  }
  if (basics.url) contact.push(basics.url);
  for (const profile of basics.profiles || []) {
    if (profile.url) contact.push(profile.url);
  }
  if (contact.filter(Boolean).length) lines.push(contact.filter(Boolean).join(' | '));

  if (basics.summary) {
    lines.push('', labels.summary, basics.summary);
  }

  if (resume.skills?.length) {
    lines.push('', labels.skills);
    for (const group of resume.skills) {
      lines.push(`${group.name ? `${group.name}: ` : ''}${group.keywords.join(', ')}`);
    }
  }

  if (resume.work?.length) {
    lines.push('', labels.experience);
    for (const item of resume.work) {
      lines.push(`${item.position} @ ${item.name} (${dateRangeText(item, labels)})`);
      if (item.location) lines.push(item.location);
      if (item.summary) lines.push(item.summary);
      for (const highlight of item.highlights || []) lines.push(`- ${highlight}`);
    }
  }

  if (resume.projects?.length) {
    lines.push('', labels.projects);
    for (const item of resume.projects) {
      lines.push(item.name);
      if (item.description) lines.push(item.description);
      for (const highlight of item.highlights || []) lines.push(`- ${highlight}`);
      if (item.keywords?.length) lines.push(item.keywords.join(', '));
    }
  }

  if (resume.education?.length) {
    lines.push('', labels.education);
    for (const item of resume.education) {
      const degree = [item.studyType, item.area].filter(Boolean).join(' ');
      lines.push(
        `${degree || labels.education} @ ${item.institution} (${dateRangeText(item, labels)})`
      );
    }
  }

  if (resume.certificates?.length) {
    lines.push('', labels.certificates);
    for (const item of resume.certificates) {
      lines.push([item.name, item.issuer, item.date].filter(Boolean).join(' — '));
    }
  }

  if (resume.languages?.length) {
    lines.push('', labels.languages);
    for (const item of resume.languages) {
      lines.push([item.language, item.fluency].filter(Boolean).join(' — '));
    }
  }

  return lines.join('\n');
}

/**
 * Corpus usado para checar lastro de habilidades e cobertura de keywords.
 * Exclui empresas e instituições para evitar falsos positivos.
 */
function resumeKeywordCorpus(resume) {
  if (!resume) return '';
  const basics = resume.basics || {};
  const parts = [basics.label, basics.summary];

  for (const group of resume.skills || []) {
    parts.push(group.name, ...(group.keywords || []));
  }
  for (const item of resume.work || []) {
    parts.push(item.position, item.summary, ...(item.highlights || []));
  }
  for (const item of resume.projects || []) {
    parts.push(item.name, item.description, ...(item.keywords || []), ...(item.highlights || []));
  }
  for (const item of resume.education || []) {
    parts.push(item.area, item.studyType, ...(item.courses || []));
  }
  for (const item of resume.certificates || []) {
    parts.push(item.name, item.issuer);
  }
  for (const item of resume.languages || []) {
    parts.push(item.language, item.fluency);
  }

  return parts.filter(Boolean).join('\n');
}

async function loadMasterResume(file, { onWarning = () => {} } = {}) {
  let content;
  try {
    content = await fs.readFile(file, 'utf8');
  } catch (error) {
    throw new MasterResumeError(
      `Não foi possível ler o currículo mestre em ${file}: ${error.message}`
    );
  }

  let raw;
  try {
    raw = JSON.parse(content);
  } catch (error) {
    throw new MasterResumeError(
      `O currículo mestre em ${file} não é JSON válido: ${error.message}`
    );
  }

  const normalized = normalizeMasterResume(raw);
  const validation = validateMasterResume(normalized.resume);

  for (const warning of [...normalized.warnings, ...validation.warnings]) {
    onWarning(warning);
  }

  if (validation.errors.length) {
    throw new MasterResumeError(
      `Currículo mestre inválido em ${file}:\n- ${validation.errors.join('\n- ')}`,
      validation.errors
    );
  }

  return normalized.resume;
}

async function saveMasterResume(file, resume, { mode = 0o600 } = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(resume, null, 2)}\n`, {
    encoding: 'utf8',
    mode,
  });
  await fs.rename(temporary, file);
}

const MASTER_BOOTSTRAP_SYSTEM_PROMPT = `Você converte o texto extraído de um currículo em um JSON estruturado.
Use SOMENTE informações presentes no texto. Não invente empresas, cargos, datas, formações,
certificações, métricas ou tecnologias. Se uma seção não existir, deixe-a vazia.

Responda apenas com um objeto JSON, sem markdown, neste formato:
{
  "schemaVersion": 1,
  "meta": { "language": "pt-BR" },
  "basics": {
    "name": "", "label": "", "email": "", "phone": "", "url": "", "summary": "",
    "location": { "city": "", "region": "", "countryCode": "" },
    "profiles": [{ "network": "LinkedIn", "username": "", "url": "" }]
  },
  "work": [{
    "name": "Empresa", "position": "Cargo", "url": "",
    "startDate": "YYYY-MM", "endDate": "YYYY-MM ou vazio se atual",
    "location": "", "summary": "", "highlights": [""]
  }],
  "education": [{
    "institution": "", "url": "", "area": "", "studyType": "",
    "startDate": "YYYY-MM", "endDate": "YYYY-MM", "score": "", "courses": [""]
  }],
  "skills": [{ "name": "Grupo", "keywords": [""] }],
  "projects": [{ "name": "", "description": "", "url": "",
                  "startDate": "", "endDate": "", "keywords": [""], "highlights": [""] }],
  "certificates": [{ "name": "", "issuer": "", "date": "YYYY-MM", "url": "" }],
  "languages": [{ "language": "", "fluency": "" }]
}

Regras:
- Datas em YYYY-MM (ou YYYY quando o texto só tiver o ano).
- Use "endDate": "" para o emprego atual.
- Mantenha as tecnologias com o nome canônico em inglês (ex.: Node.js, Java, Spring Boot).
- Preserve todos os destaques (highlights) como fatos separados; não invente números.
- Defina meta.language como "pt-BR" ou "en" conforme o idioma predominante do currículo.
- Responda somente com o JSON.`;

function buildBootstrapMessages(pdfText) {
  return [
    { role: 'system', content: MASTER_BOOTSTRAP_SYSTEM_PROMPT },
    {
      role: 'user',
      content:
        'TEXTO EXTRAÍDO DO CURRÍCULO:\n' +
        String(pdfText || '') +
        '\n\nConverta o texto acima no JSON estruturado pedido. ' +
        'Responda somente com o objeto JSON.',
    },
  ];
}

/**
 * Converte o texto de um PDF no currículo mestre estruturado, com uma
 * tentativa de reparo quando o LLM devolve JSON inválido ou incompleto.
 */
async function bootstrapMasterResume({
  text,
  llm,
  maxTokens = 4000,
  completion = chatCompletion,
  signal,
}) {
  const source = String(text || '').trim();
  if (!source) {
    throw new MasterResumeError(
      'Nenhum texto extraível foi encontrado. Use um PDF de texto ou preencha o JSON manualmente.'
    );
  }

  const messages = buildBootstrapMessages(source);
  let currentMessages = messages;
  let tokens = maxTokens;
  let lastError = null;
  let attempts = 0;
  let finishReason = null;
  let usage = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    attempts = attempt;
    let result = await completion({
      messages: currentMessages,
      llm,
      jsonMode: true,
      maxTokens: tokens,
      returnMeta: true,
      signal,
    });

    if (typeof result === 'string') {
      result = { content: result, finishReason: null, usage: null };
    }

    finishReason = result.finishReason ?? null;
    usage = result.usage ?? null;

    if (finishReason === 'length') {
      lastError = new MasterResumeError(
        'A resposta do LLM foi truncada. Aumente TAILOR_MAX_TOKENS e tente novamente.'
      );
      tokens = Math.min(16000, tokens * 2);
      currentMessages = [
        ...messages,
        {
          role: 'user',
          content:
            'A resposta anterior foi truncada. Retorne o JSON completo e conciso, ' +
            'sem markdown.',
        },
      ];
      continue;
    }

    let parsed;
    try {
      parsed = parseJson(result.content);
    } catch (error) {
      lastError = new MasterResumeError(`O LLM não devolveu JSON válido: ${error.message}`);
      currentMessages = [
        ...messages,
        { role: 'user', content: 'Responda apenas com o objeto JSON, sem markdown.' },
      ];
      continue;
    }

    const normalized = normalizeMasterResume(parsed);
    const validation = validateMasterResume(normalized.resume);
    const warnings = [...normalized.warnings, ...validation.warnings];

    if (!validation.errors.length) {
      return { resume: normalized.resume, warnings, attempts, finishReason, usage };
    }

    lastError = new MasterResumeError(
      `O JSON devolvido pelo LLM está incompleto:\n- ${validation.errors.join('\n- ')}`,
      validation.errors
    );
    currentMessages = [
      ...messages,
      { role: 'assistant', content: result.content },
      {
        role: 'user',
        content:
          'Corrija apenas estes problemas e responda com o JSON completo, sem markdown:\n- ' +
          validation.errors.slice(0, 15).join('\n- '),
      },
    ];
  }

  throw lastError || new MasterResumeError('Não foi possível converter o currículo.');
}

module.exports = {
  MASTER_SCHEMA_VERSION,
  SUPPORTED_LANGUAGES,
  MasterResumeError,
  MASTER_BOOTSTRAP_SYSTEM_PROMPT,
  normalizeLanguage,
  normalizeMasterResume,
  validateMasterResume,
  normalizeDateValue,
  isValidDateValue,
  masterResumeToText,
  resumeKeywordCorpus,
  loadMasterResume,
  saveMasterResume,
  buildBootstrapMessages,
  bootstrapMasterResume,
};
