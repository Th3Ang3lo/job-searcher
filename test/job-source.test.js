'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeJobUrl,
  isLinkedInJobUrl,
  parseInhireJobUrl,
  deriveJobId,
  jobFromArgument,
  parseMetaTags,
  jsonLdJobPosting,
  extractJobFromHtml,
  inhireJobToDetail,
  fetchJobDetailFromUrl,
  fetchJobDetailFor,
} = require('../src/job-source');

const INHIRE_URL =
  'https://jump.inhire.app/vagas/40947782-1827-467a-a2eb-4927acdcb06f/desenvolvedora-fullstack';

const JSON_LD_PAGE = `<!doctype html>
<html lang="pt-BR">
<head>
  <title>Dev Fullstack - Acme</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    "title": "Desenvolvedor(a) Fullstack",
    "hiringOrganization": { "@type": "Organization", "name": "Acme" },
    "jobLocation": {
      "@type": "Place",
      "address": { "addressLocality": "São Paulo", "addressRegion": "SP", "addressCountry": "BR" }
    },
    "baseSalary": {
      "currency": "BRL",
      "value": { "minValue": 8000, "maxValue": 12000, "unitText": "MONTH" }
    },
    "description": "&lt;p&gt;Vaga para atuar com &lt;strong&gt;Node.js&lt;/strong&gt; e React.&lt;/p&gt;"
  }
  </script>
</head>
<body><main><p>Conteúdo visível</p></main></body>
</html>`;

test('normalizeJobUrl completa o esquema e preserva ids numéricos', () => {
  assert.equal(normalizeJobUrl('https://x.com/vagas/1'), 'https://x.com/vagas/1');
  assert.equal(normalizeJobUrl('jump.inhire.app/vagas/1'), 'https://jump.inhire.app/vagas/1');
  assert.equal(normalizeJobUrl('1234567'), '1234567');
  assert.equal(normalizeJobUrl(''), '');
});

test('isLinkedInJobUrl reconhece links de vaga do LinkedIn', () => {
  assert.equal(isLinkedInJobUrl('https://www.linkedin.com/jobs/view/123456789'), true);
  assert.equal(isLinkedInJobUrl('https://br.linkedin.com/jobs/view/123456789?x=1'), true);
  assert.equal(isLinkedInJobUrl('https://www.linkedin.com/in/fulano'), false);
  assert.equal(isLinkedInJobUrl(INHIRE_URL), false);
});

test('parseInhireJobUrl extrai subdomínio e uuid, inclusive com careerPageId', () => {
  assert.deepEqual(parseInhireJobUrl(INHIRE_URL), {
    subdomain: 'jump',
    jobId: '40947782-1827-467a-a2eb-4927acdcb06f',
  });
  assert.deepEqual(
    parseInhireJobUrl(
      'https://empresa.inhire.app/outra-pagina/vagas/11111111-2222-3333-4444-555555555555/vaga'
    ),
    { subdomain: 'empresa', jobId: '11111111-2222-3333-4444-555555555555' }
  );
  assert.equal(parseInhireJobUrl('https://empresa.inhire.app/vagas/sem-uuid'), null);
  assert.equal(parseInhireJobUrl('https://example.com/vagas/11111111-2222-3333-4444-555555555555'), null);
});

test('deriveJobId usa id do LinkedIn, uuid do inhire ou hash estável da URL', () => {
  assert.equal(
    deriveJobId('https://www.linkedin.com/jobs/view/desenvolvedor-4410262237'),
    '4410262237'
  );
  assert.equal(deriveJobId(INHIRE_URL), '40947782-1827-467a-a2eb-4927acdcb06f');

  const first = deriveJobId('https://example.com/vagas/desenvolvedor-fullstack');
  const second = deriveJobId('https://example.com/vagas/desenvolvedor-fullstack');
  const other = deriveJobId('https://example.com/vagas/outra-vaga');
  assert.match(first, /^web-[0-9a-f]{12}$/);
  assert.equal(first, second);
  assert.notEqual(first, other);
});

test('jobFromArgument aceita id, link do LinkedIn e links de outros sites', () => {
  assert.deepEqual(jobFromArgument('1234567'), {
    id: '1234567',
    link: 'https://www.linkedin.com/jobs/view/1234567',
    company: '',
    title: '',
    salary: '',
  });

  const linkedIn = jobFromArgument(
    'https://www.linkedin.com/jobs/view/desenvolvedor-4410262237?trk=abc'
  );
  assert.equal(linkedIn.id, '4410262237');
  assert.equal(linkedIn.link, 'https://www.linkedin.com/jobs/view/4410262237');

  const inhire = jobFromArgument(INHIRE_URL);
  assert.equal(inhire.id, '40947782-1827-467a-a2eb-4927acdcb06f');
  assert.equal(inhire.link, INHIRE_URL);

  const generic = jobFromArgument('example.com/vagas/desenvolvedor');
  assert.match(generic.id, /^web-[0-9a-f]{12}$/);
  assert.equal(generic.link, 'https://example.com/vagas/desenvolvedor');

  const anyPage = jobFromArgument('https://example.com/sem-vaga');
  assert.match(anyPage.id, /^web-[0-9a-f]{12}$/, 'qualquer página recebe um hash');
  assert.equal(jobFromArgument(''), null);
  assert.equal(jobFromArgument('texto qualquer'), null);
});

test('parseMetaTags e jsonLdJobPosting leem as duas fontes', () => {
  const meta = parseMetaTags(JSON_LD_PAGE);
  assert.equal(meta['og:title'], undefined);

  const posting = jsonLdJobPosting(JSON_LD_PAGE);
  assert.equal(posting.title, 'Desenvolvedor(a) Fullstack');
});

test('extractJobFromHtml prioriza JSON-LD JobPosting', () => {
  const job = extractJobFromHtml(JSON_LD_PAGE, 'https://example.com/vagas/fullstack');

  assert.equal(job.title, 'Desenvolvedor(a) Fullstack');
  assert.equal(job.company, 'Acme');
  assert.equal(job.location, 'São Paulo, SP, BR');
  assert.match(job.salary, /BRL/);
  assert.match(job.salary, /8\.000/);
  assert.equal(job.description, 'Vaga para atuar com Node.js e React.');
  assert.match(job.id, /^web-[0-9a-f]{12}$/);
  assert.equal(job.link, 'https://example.com/vagas/fullstack');
});

test('extractJobFromHtml usa OpenGraph e texto visível quando não há JSON-LD', () => {
  const body = 'Responsabilidades da vaga: desenvolver APIs, integrações e interfaces. '.repeat(4);
  const html = `<!doctype html><html><head>
    <meta property="og:title" content="Pessoa Desenvolvedora &amp; Analista" />
    <meta property="og:site_name" content="Contoso" />
    <meta name="description" content="Vaga para o time de produto." />
  </head><body><main><h1>Vaga</h1><p>${body}</p></main></body></html>`;

  const job = extractJobFromHtml(html, 'https://contoso.example/vagas/42');
  assert.equal(job.title, 'Pessoa Desenvolvedora & Analista');
  assert.equal(job.company, 'Contoso');
  assert.match(job.description, /desenvolver APIs/);
});

test('extractJobFromHtml cai para a meta description quando o corpo é curto', () => {
  const html = `<!doctype html><html><head>
    <meta property="og:title" content="Vaga de Dev" />
    <meta property="og:description" content="${'Descrição resumida da vaga com requisitos e benefícios. '.repeat(2)}" />
  </head><body><div id="app"></div></body></html>`;

  const job = extractJobFromHtml(html, 'https://spa.example/vagas/99');
  assert.match(job.description, /Descrição resumida/);
});

test('extractJobFromHtml falha com mensagem clara quando não há conteúdo', () => {
  assert.throws(
    () => extractJobFromHtml('<html><body><div id="app"></div></body></html>', 'https://x.com/v'),
    /título/
  );
  assert.throws(
    () =>
      extractJobFromHtml(
        '<html><head><title>Vaga</title></head><body><div id="app"></div></body></html>',
        'https://x.com/v'
      ),
    /descrição/
  );
});

test('inhireJobToDetail monta título, empresa, local e descrição', () => {
  const detail = inhireJobToDetail(
    {
      tenantName: 'Jump ',
      displayName: 'Desenvolvedor(a) Fullstack',
      description: '<p>Atuar com <strong>Python</strong> e LLM.</p>',
      location: 'BR',
      workplaceType: 'Remote',
      contractType: ['PJ'],
    },
    { jobId: '40947782-1827-467a-a2eb-4927acdcb06f', link: INHIRE_URL }
  );

  assert.equal(detail.title, 'Desenvolvedor(a) Fullstack');
  assert.equal(detail.company, 'Jump');
  assert.equal(detail.location, 'BR · Remoto');
  assert.match(detail.description, /Tipo de contratação: PJ/);
  assert.match(detail.description, /Atuar com Python e LLM/);
});

test('fetchJobDetailFromUrl resolve o tenant e consulta a API do inhire', async () => {
  const calls = [];
  const fetchJson = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.includes('/tenants/public/config/resolve/')) {
      return { tenant: { id: 'tenant-jump' } };
    }
    return {
      tenantName: 'Jump ',
      displayName: 'Desenvolvedor(a) Fullstack',
      description: '<p>Atuar com Python.</p>',
      location: 'BR',
      workplaceType: 'Remote',
      contractType: ['PJ'],
    };
  };

  const detail = await fetchJobDetailFromUrl(INHIRE_URL, { fetchJson });

  assert.equal(detail.title, 'Desenvolvedor(a) Fullstack');
  assert.equal(detail.company, 'Jump');
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /config\/resolve\/jump$/);
  assert.match(calls[1].url, /job-posts\/public\/pages\/40947782-1827-467a-a2eb-4927acdcb06f$/);
  assert.equal(calls[1].options.headers['X-Tenant'], 'tenant-jump');
});

test('fetchJobDetailFromUrl delega o LinkedIn e extrai de páginas comuns', async () => {
  const linkedInCalls = [];
  const linkedIn = await fetchJobDetailFromUrl(
    'https://www.linkedin.com/jobs/view/desenvolvedor-4410262237',
    {
      fetchLinkedIn: async (id) => {
        linkedInCalls.push(id);
        return { id, title: 'Dev', description: 'Descrição' };
      },
    }
  );
  assert.equal(linkedInCalls[0], '4410262237');
  assert.equal(linkedIn.title, 'Dev');

  const generic = await fetchJobDetailFromUrl('https://example.com/vagas/fullstack', {
    fetchText: async (url) => {
      assert.equal(url, 'https://example.com/vagas/fullstack');
      return JSON_LD_PAGE;
    },
  });
  assert.equal(generic.title, 'Desenvolvedor(a) Fullstack');
  assert.equal(generic.company, 'Acme');
});

test('fetchJobDetailFor decide pela vaga e usa o id quando só há id', async () => {
  const linkedInCalls = [];
  await fetchJobDetailFor(
    { id: '1234567', link: 'https://www.linkedin.com/jobs/view/1234567' },
    {
      fetchLinkedIn: async (id) => {
        linkedInCalls.push(id);
        return { id, title: 'Dev', description: 'x' };
      },
    }
  );
  assert.deepEqual(linkedInCalls, ['1234567']);

  const detail = await fetchJobDetailFor(
    { id: '40947782-1827-467a-a2eb-4927acdcb06f', link: INHIRE_URL },
    {
      fetchJson: async (url) =>
        url.includes('/tenants/')
          ? { tenant: { id: 'jump' } }
          : {
              tenantName: 'Jump ',
              displayName: 'Dev',
              description: '<p>Descrição da vaga.</p>',
            },
    }
  );
  assert.equal(detail.title, 'Dev');
});
