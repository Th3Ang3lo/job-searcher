'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  proxyFromEnv,
  maskProxyUrl,
  describeProxy,
  supportsNativeProxyFlag,
  applyProxyFromEnv,
} = require('../src/proxy');

test('proxyFromEnv lê as variáveis padrão e respeita minúsculas', () => {
  const env = {
    HTTP_PROXY: 'http://maiuscula:8080',
    http_proxy: 'http://minuscula:8080',
    HTTPS_PROXY: 'http://seguro:8443',
    NO_PROXY: 'localhost',
  };

  assert.deepEqual(proxyFromEnv(env), {
    enabled: true,
    httpProxy: 'http://minuscula:8080',
    httpsProxy: 'http://seguro:8443',
    noProxy: 'localhost',
  });
});

test('proxyFromEnv fica desabilitado sem variáveis', () => {
  assert.deepEqual(proxyFromEnv({}), {
    enabled: false,
    httpProxy: '',
    httpsProxy: '',
    noProxy: '',
  });
});

test('maskProxyUrl esconde a senha e mantém o restante', () => {
  assert.equal(
    maskProxyUrl('http://usuario:segredo@proxy.exemplo.com:8080'),
    'http://usuario:***@proxy.exemplo.com:8080'
  );
  assert.equal(
    maskProxyUrl('http://usuario@proxy.exemplo.com:8080'),
    'http://usuario@proxy.exemplo.com:8080'
  );
  assert.equal(maskProxyUrl('http://proxy.exemplo.com:8080'), 'http://proxy.exemplo.com:8080');
  assert.equal(maskProxyUrl('usuario:segredo@proxy:8080'), 'usuario:***@proxy:8080');
  assert.equal(maskProxyUrl(''), '');
});

test('describeProxy não expõe a senha', () => {
  const description = describeProxy({
    enabled: true,
    httpProxy: 'http://usuario:segredo@proxy:8080',
    httpsProxy: '',
    noProxy: 'localhost',
  });

  assert.match(description, /HTTP_PROXY=http:\/\/usuario:\*\*\*@proxy:8080/);
  assert.match(description, /NO_PROXY=localhost/);
  assert.doesNotMatch(description, /segredo/);
});

test('supportsNativeProxyFlag segue as versões com proxy nativo', () => {
  assert.equal(supportsNativeProxyFlag('22.20.0'), false);
  assert.equal(supportsNativeProxyFlag('22.21.0'), true);
  assert.equal(supportsNativeProxyFlag('23.11.0'), false);
  assert.equal(supportsNativeProxyFlag('24.4.0'), false);
  assert.equal(supportsNativeProxyFlag('24.5.0'), true);
  assert.equal(supportsNativeProxyFlag('25.0.0'), true);
  assert.equal(supportsNativeProxyFlag('26.0.0'), true);
});

test('applyProxyFromEnv não faz nada sem variáveis', () => {
  let calls = 0;
  const result = applyProxyFromEnv({
    env: {},
    httpModule: {
      setGlobalProxyFromEnv: () => {
        calls++;
      },
    },
  });

  assert.equal(result.enabled, false);
  assert.equal(calls, 0);
});

test('applyProxyFromEnv ativa o proxy nativo com objeto normalizado', () => {
  let received = null;
  const result = applyProxyFromEnv({
    env: { HTTP_PROXY: 'http://proxy:8080', NO_PROXY: 'localhost' },
    httpModule: {
      setGlobalProxyFromEnv: (value) => {
        received = value;
      },
    },
  });

  assert.equal(result.enabled, true);
  assert.deepEqual(received, {
    http_proxy: 'http://proxy:8080',
    https_proxy: undefined,
    no_proxy: 'localhost',
  });
});

test('applyProxyFromEnv transforma erro de proxy inválido em mensagem clara', () => {
  assert.throws(
    () =>
      applyProxyFromEnv({
        env: { HTTPS_PROXY: 'proxy-invalido' },
        httpModule: {
          setGlobalProxyFromEnv: () => {
            throw new Error('proxy-invalido');
          },
        },
      }),
    /Proxy inválido em HTTPS_PROXY \(proxy-invalido\): proxy-invalido/
  );
});

test('applyProxyFromEnv aceita NODE_USE_ENV_PROXY na inicialização sem a API', () => {
  const result = applyProxyFromEnv({
    env: { HTTPS_PROXY: 'http://proxy:8080', NODE_USE_ENV_PROXY: '1' },
    envFileKeys: new Set(),
    httpModule: {},
    execArgv: [],
    version: '22.21.0',
  });

  assert.equal(result.enabled, true);
});

test('applyProxyFromEnv aceita --use-env-proxy sem a API', () => {
  const result = applyProxyFromEnv({
    env: { HTTPS_PROXY: 'http://proxy:8080' },
    httpModule: {},
    execArgv: ['--use-env-proxy'],
    version: '22.21.0',
  });

  assert.equal(result.enabled, true);
});

test('applyProxyFromEnv aceita --use-env-proxy via NODE_OPTIONS', () => {
  const result = applyProxyFromEnv({
    env: { HTTPS_PROXY: 'http://proxy:8080', NODE_OPTIONS: '--use-env-proxy' },
    envFileKeys: new Set(),
    httpModule: {},
    execArgv: [],
    version: '22.21.0',
  });

  assert.equal(result.enabled, true);
});

test('applyProxyFromEnv rejeita NODE_USE_ENV_PROXY vindo do .env', () => {
  assert.throws(
    () =>
      applyProxyFromEnv({
        env: { HTTPS_PROXY: 'http://proxy:8080', NODE_USE_ENV_PROXY: '1' },
        envFileKeys: new Set(['NODE_USE_ENV_PROXY']),
        httpModule: {},
        execArgv: [],
        version: '22.21.0',
      }),
    /não oferece http\.setGlobalProxyFromEnv/
  );
});

test('applyProxyFromEnv exige versão do Node compatível sem a API', () => {
  assert.throws(
    () =>
      applyProxyFromEnv({
        env: { HTTPS_PROXY: 'http://proxy:8080' },
        httpModule: {},
        execArgv: [],
        version: '22.20.0',
      }),
    /Node 24\.14\+|NODE_USE_ENV_PROXY/
  );
});
