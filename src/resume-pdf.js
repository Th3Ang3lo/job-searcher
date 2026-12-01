'use strict';

const PDFDocument = require('pdfkit');

const { normalizeLanguage } = require('./master-resume');
const { extractTextFromPdfBuffer } = require('./resume');

const SECTION_LABELS = {
  'pt-BR': {
    resumeTitle: 'Currículo',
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
    resumeTitle: 'Resume',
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

const PAGE = {
  size: 'A4',
  margins: { top: 50, bottom: 50, left: 50, right: 50 },
};

const BODY_SIZE = 10.3;
const BODY_LINE_GAP = 1.5;
const META_SIZE = 9.3;

function labelsFor(language) {
  const normalized = normalizeLanguage(language);
  return SECTION_LABELS[normalized] || SECTION_LABELS.en;
}

/**
 * Remove caracteres que a fonte padrão Helvetica/WinAnsi não representa.
 * Mantém acentos do português e normaliza pontuação tipográfica.
 */
function sanitizePdfText(value) {
  const text = String(value ?? '')
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return text.replace(
    /[^\x09\x0A\x0D\x20-\x7E -ÿ€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu,
    '?'
  );
}

function collapseWhitespace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function formatDateValue(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\d{4}$/.test(text)) return text;
  const match = text.match(/^(\d{4})-(\d{2})$/);
  if (match) return `${match[2]}/${match[1]}`;
  return text;
}

function formatDateRange(startDate, endDate, labels) {
  const start = formatDateValue(startDate);
  const end = endDate ? formatDateValue(endDate) : labels.present;
  if (!start) return end || '';
  return `${start} - ${end}`;
}

function locationText(basics) {
  const location = basics && basics.location;
  if (!location) return '';
  const cityState = [location.city, location.region].filter(Boolean).join(', ');
  return cityState || location.countryCode || '';
}

function buildContactSegments(basics) {
  if (!basics) return [];
  const segments = [];

  if (basics.email) segments.push({ text: basics.email, link: `mailto:${basics.email}` });
  if (basics.phone) segments.push({ text: basics.phone });

  const location = locationText(basics);
  if (location) segments.push({ text: location });
  if (basics.url) segments.push({ text: basics.url, link: basics.url });

  for (const profile of basics.profiles || []) {
    if (!profile.url) continue;
    segments.push({
      text: profile.network ? `${profile.network}: ${profile.url}` : profile.url,
      link: profile.url,
    });
  }

  return segments;
}

function contentWidth(doc) {
  return doc.page.width - doc.page.margins.left - doc.page.margins.right;
}

function ensureSpace(doc, height) {
  const bottom = doc.page.height - doc.page.margins.bottom;
  if (doc.y + height > bottom) doc.addPage();
}

function sectionHeading(doc, text) {
  ensureSpace(doc, 38);
  doc.moveDown(0.55);
  doc.font('Helvetica-Bold').fontSize(11.4).fillColor('#111111').text(text, {
    width: contentWidth(doc),
  });
  const y = doc.y + 1;
  doc
    .moveTo(doc.page.margins.left, y)
    .lineTo(doc.page.width - doc.page.margins.right, y)
    .lineWidth(0.6)
    .strokeColor('#888888')
    .stroke();
  doc.moveDown(0.45);
  doc.fillColor('#000000');
}

function bodyText(doc, text, options = {}) {
  doc
    .font('Helvetica')
    .fontSize(BODY_SIZE)
    .fillColor('#000000')
    .text(sanitizePdfText(text), {
      width: contentWidth(doc),
      lineGap: BODY_LINE_GAP,
      ...options,
    });
}

function metaText(doc, text) {
  if (!text) return;
  doc
    .font('Helvetica')
    .fontSize(META_SIZE)
    .fillColor('#444444')
    .text(sanitizePdfText(text), { width: contentWidth(doc), lineGap: 1 });
  doc.fillColor('#000000');
}

function hasSection(resume, section) {
  if (section === 'summary') return Boolean(resume.basics && resume.basics.summary);
  if (section === 'skills') return Boolean(resume.skills && resume.skills.length);
  if (section === 'experience') return Boolean(resume.work && resume.work.length);
  if (section === 'education') return Boolean(resume.education && resume.education.length);
  if (section === 'projects') return Boolean(resume.projects && resume.projects.length);
  if (section === 'certificates') return Boolean(resume.certificates && resume.certificates.length);
  if (section === 'languages') return Boolean(resume.languages && resume.languages.length);
  return false;
}

function dateRangeText(item, labels) {
  const range = formatDateRange(item.startDate, item.endDate, labels);
  return range ? range : '';
}

function renderHeader(doc, resume, labels) {
  const basics = resume.basics || {};
  doc.font('Helvetica-Bold').fontSize(19).fillColor('#000000').text(
    sanitizePdfText(basics.name || 'Currículo'),
    { width: contentWidth(doc) }
  );

  if (basics.label) {
    doc.moveDown(0.1);
    doc.font('Helvetica').fontSize(10.6).fillColor('#333333').text(
      sanitizePdfText(basics.label),
      { width: contentWidth(doc) }
    );
  }

  const contact = buildContactSegments(basics).map((segment) => segment.text);
  if (contact.length) {
    doc.moveDown(0.2);
    doc.font('Helvetica').fontSize(META_SIZE).fillColor('#333333').text(
      sanitizePdfText(contact.join(' | ')),
      { width: contentWidth(doc), lineGap: 1 }
    );
  }

  doc.fillColor('#000000');
}

function renderSummary(doc, resume, labels) {
  if (!hasSection(resume, 'summary')) return;
  sectionHeading(doc, labels.summary);
  bodyText(doc, resume.basics.summary);
}

function renderSkills(doc, resume, labels) {
  if (!hasSection(resume, 'skills')) return;
  sectionHeading(doc, labels.skills);

  for (const group of resume.skills) {
    ensureSpace(doc, 18);
    if (group.name) {
      doc
        .font('Helvetica-Bold')
        .fontSize(BODY_SIZE)
        .fillColor('#000000')
        .text(`${sanitizePdfText(group.name)}: `, {
          width: contentWidth(doc),
          continued: true,
        });
      doc.font('Helvetica').text(sanitizePdfText(group.keywords.join(', ')), {
        width: contentWidth(doc),
        lineGap: BODY_LINE_GAP,
      });
    } else {
      bodyText(doc, group.keywords.join(', '));
    }
    doc.moveDown(0.18);
  }
}

function renderHighlights(doc, highlights) {
  for (const highlight of highlights || []) {
    ensureSpace(doc, 14);
    bodyText(doc, `• ${highlight}`);
    doc.moveDown(0.12);
  }
}

function renderWork(doc, resume, labels) {
  if (!hasSection(resume, 'experience')) return;
  sectionHeading(doc, labels.experience);

  for (const item of resume.work) {
    ensureSpace(doc, 54);
    doc.font('Helvetica-Bold').fontSize(10.8).fillColor('#000000').text(
      sanitizePdfText(`${item.position} - ${item.name}`),
      { width: contentWidth(doc) }
    );

    const meta = [item.location, dateRangeText(item, labels)].filter(Boolean).join(' | ');
    if (meta) {
      doc.moveDown(0.05);
      metaText(doc, meta);
    }
    if (item.summary) {
      doc.moveDown(0.1);
      bodyText(doc, item.summary);
    }

    doc.moveDown(0.12);
    renderHighlights(doc, item.highlights);
    doc.moveDown(0.35);
  }
}

function renderProjects(doc, resume, labels) {
  if (!hasSection(resume, 'projects')) return;
  sectionHeading(doc, labels.projects);

  for (const item of resume.projects) {
    ensureSpace(doc, 44);
    doc.font('Helvetica-Bold').fontSize(10.6).fillColor('#000000').text(
      sanitizePdfText(item.name),
      { width: contentWidth(doc) }
    );

    const meta = [item.url, dateRangeText(item, labels)].filter(Boolean).join(' | ');
    if (meta) {
      doc.moveDown(0.05);
      metaText(doc, meta);
    }
    if (item.description) {
      doc.moveDown(0.1);
      bodyText(doc, item.description);
    }
    if (item.keywords && item.keywords.length) {
      doc.moveDown(0.05);
      metaText(doc, item.keywords.join(', '));
    }

    doc.moveDown(0.1);
    renderHighlights(doc, item.highlights);
    doc.moveDown(0.3);
  }
}

function renderEducation(doc, resume, labels) {
  if (!hasSection(resume, 'education')) return;
  sectionHeading(doc, labels.education);

  for (const item of resume.education) {
    ensureSpace(doc, 36);
    const degree = [item.studyType, item.area].filter(Boolean).join(' - ');
    doc.font('Helvetica-Bold').fontSize(10.6).fillColor('#000000').text(
      sanitizePdfText(degree || item.institution),
      { width: contentWidth(doc) }
    );
    if (degree && item.institution) {
      doc.moveDown(0.05);
      bodyText(doc, item.institution);
    }
    const range = dateRangeText(item, labels);
    if (range) {
      doc.moveDown(0.02);
      metaText(doc, range);
    }
    doc.moveDown(0.3);
  }
}

function renderCertificates(doc, resume, labels) {
  if (!hasSection(resume, 'certificates')) return;
  sectionHeading(doc, labels.certificates);

  for (const item of resume.certificates) {
    ensureSpace(doc, 30);
    doc.font('Helvetica-Bold').fontSize(10.4).fillColor('#000000').text(
      sanitizePdfText(item.name),
      { width: contentWidth(doc) }
    );
    const details = [item.issuer, formatDateValue(item.date)].filter(Boolean).join(' - ');
    if (details) {
      doc.moveDown(0.02);
      metaText(doc, details);
    }
    doc.moveDown(0.22);
  }
}

function renderLanguages(doc, resume, labels) {
  if (!hasSection(resume, 'languages')) return;
  sectionHeading(doc, labels.languages);

  for (const item of resume.languages) {
    ensureSpace(doc, 16);
    const line = item.fluency ? `${item.language} - ${item.fluency}` : item.language;
    bodyText(doc, line);
    doc.moveDown(0.12);
  }
}

function buildInfo(resume, labels, technologies, job) {
  const basics = resume.basics || {};
  const subject = [job && job.title, job && job.company].filter(Boolean).join(' @ ');
  return {
    Title: `${basics.name || labels.resumeTitle} - ${labels.resumeTitle}`,
    Author: basics.name || '',
    Subject: subject,
    Keywords: (technologies || []).join(', '),
    Creator: 'job-searcher',
  };
}

/**
 * Renderiza o currículo final em um Buffer PDF, em coluna única e com texto
 * real. O currículo recebido deve já estar validado/mergeado.
 */
async function renderResumePdfBuffer(
  resume,
  { language, technologies = [], job = null } = {}
) {
  const labels = labelsFor(language || resume.meta?.language);
  const doc = new PDFDocument({
    size: PAGE.size,
    margins: PAGE.margins,
    info: buildInfo(resume, labels, technologies, job),
  });

  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  renderHeader(doc, resume, labels);
  renderSummary(doc, resume, labels);
  renderSkills(doc, resume, labels);
  renderWork(doc, resume, labels);
  renderEducation(doc, resume, labels);
  renderProjects(doc, resume, labels);
  renderCertificates(doc, resume, labels);
  renderLanguages(doc, resume, labels);

  doc.end();
  return done;
}

/**
 * Confere, extraindo o texto do PDF gerado, se o nome e as seções esperadas
 * estão presentes e na ordem. É a garantia de que o arquivo é legível por ATS.
 */
async function verifyPdfText(buffer, { resume, language } = {}) {
  const text = await extractTextFromPdfBuffer(buffer);
  if (!resume) {
    return { ok: false, problems: ['currículo ausente para verificação'], text };
  }
  const normalized = collapseWhitespace(text);
  const compact = normalized.replace(/\s+/g, '');
  const labels = labelsFor(language || resume?.meta?.language);
  const problems = [];
  const basics = resume?.basics || {};

  if (basics.name && !compact.includes(collapseWhitespace(basics.name).replace(/\s+/g, ''))) {
    problems.push('nome não encontrado no texto do PDF');
  }
  if (basics.email && !compact.includes(basics.email.replace(/\s+/g, ''))) {
    problems.push('e-mail não encontrado no texto do PDF');
  }

  let lastIndex = -1;
  for (const section of [
    'summary',
    'skills',
    'experience',
    'education',
    'projects',
    'certificates',
    'languages',
  ]) {
    if (!hasSection(resume, section)) continue;
    const label = collapseWhitespace(labels[section]);
    const index = normalized.indexOf(label);
    if (index === -1) {
      problems.push(`seção "${label}" não encontrada no texto do PDF`);
      continue;
    }
    if (index < lastIndex) {
      problems.push(`seção "${label}" fora de ordem no texto do PDF`);
    }
    lastIndex = index;
  }

  if (text.includes('�')) {
    problems.push('o PDF contém caracteres não representáveis');
  }

  return { ok: problems.length === 0, problems, text };
}

module.exports = {
  SECTION_LABELS,
  labelsFor,
  sanitizePdfText,
  formatDateRange,
  buildContactSegments,
  renderResumePdfBuffer,
  verifyPdfText,
};
