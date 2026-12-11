'use strict';

const http = require('node:http');

/**
 * Lê as variáveis de proxy padrão. As versões minúsculas têm precedência, como
 * no próprio Node: HTTP_PROXY/http_proxy, HTTPS_PROXY/https_proxy e
 * NO_PROXY/no_proxy.
 */
function proxyFromEnv(env = process.env) {
  const read = (lower, upper) => {
    const lowerValue = String(env[lower] || '').trim();
    if (lowerValue) return lowerValue;
    return String(env[upper] || '').trim();
  };

  const httpProxy = read('http_proxy', 'HTTP_PROXY');
  const httpsProxy = read('https_proxy', 'HTTPS_PROXY');
  const noProxy = read('no_proxy', 'NO_PROXY');

  return {
    enabled: Boolean(httpProxy || httpsProxy),
    httpProxy,
    httpsProxy,
    noProxy,
  };
}

/** Esconde a senha de uma URL de proxy para poder exibi-la em logs. */
function maskProxyUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  const maskUserinfo = (match, prefix, userinfo) => {
    const separator = userinfo.indexOf(':');
    if (separator === -1) return match;
    return `${prefix}${userinfo.slice(0, separator)}:***@`;
  };

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]*)@/i, maskUserinfo);
  }

  // Valor sem esquema: ainda pode conter usuário e senha antes do "@".
  return raw.replace(/^([^/@]*)@/, (match, userinfo) => maskUserinfo(match, '', userinfo));
}

/** Texto curto e sem senha para o resumo da execução. */
function describeProxy(proxy) {
  if (!proxy || !proxy.enabled) return '';

  const parts = [];
  if (proxy.httpsProxy) parts.push(`HTTPS_PROXY=${maskProxyUrl(proxy.httpsProxy)}`);
  if (proxy.httpProxy) parts.push(`HTTP_PROXY=${maskProxyUrl(proxy.httpProxy)}`);
  if (proxy.noProxy) parts.push(`NO_PROXY=${proxy.noProxy}`);
  return parts.join(' | ');
}

/** Versões do Node com suporte nativo a proxy via NODE_USE_ENV_PROXY/--use-env-proxy. */
function supportsNativeProxyFlag(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  if (major >= 25) return true;
  if (major === 24) return minor >= 5;
  if (major === 22) return minor >= 21;
  return false;
}

function nativeProxyEnabled({ env, envFileKeys, execArgv, version }) {
  const args = Array.isArray(execArgv) ? execArgv : [];
  if (args.some((arg) => arg === '--use-env-proxy' || arg.startsWith('--use-env-proxy='))) {
    return true;
  }

  // O flag também pode vir de NODE_OPTIONS exportado no shell.
  const nodeOptions = String(env.NODE_OPTIONS || '');
  if (
    !envFileKeys.has('NODE_OPTIONS') &&
    /(^|\s)--use-env-proxy(?:\s|$)/.test(nodeOptions)
  ) {
    return true;
  }

  if (!supportsNativeProxyFlag(version)) return false;

  const flag = String(env.NODE_USE_ENV_PROXY || '').trim().toLowerCase();
  const enabled = Boolean(flag) && flag !== '0' && flag !== 'false';
  // O Node lê o flag apenas na inicialização; vindo do .env, ele não teve efeito.
  return enabled && !envFileKeys.has('NODE_USE_ENV_PROXY');
}

/**
 * Ativa o proxy nativo do Node para todas as requisições (fetch e http/https).
 * Sem variáveis de proxy, não faz nada. Retorna os dados para log/config.
 *
 * Usa http.setGlobalProxyFromEnv (Node 24.14+/25.4+). Em versões anteriores, o
 * proxy só funciona quando o processo já foi iniciado com NODE_USE_ENV_PROXY=1
 * (Node 22.21+/24.5+) ou --use-env-proxy; nesse caso a configuração do .env não
 * teria efeito, então falhamos com uma mensagem explícita.
 */
function applyProxyFromEnv({
  env = process.env,
  envFileKeys = new Set(),
  httpModule = http,
  execArgv = process.execArgv,
  version = process.versions.node,
} = {}) {
  const proxy = proxyFromEnv(env);
  if (!proxy.enabled) return proxy;

  if (typeof httpModule.setGlobalProxyFromEnv === 'function') {
    try {
      // Objeto normalizado: aceita maiúsculas e minúsculas em qualquer versão.
      httpModule.setGlobalProxyFromEnv({
        http_proxy: proxy.httpProxy || undefined,
        https_proxy: proxy.httpsProxy || undefined,
        no_proxy: proxy.noProxy || undefined,
      });
    } catch (error) {
      const variable = proxy.httpsProxy ? 'HTTPS_PROXY' : 'HTTP_PROXY';
      const value = proxy.httpsProxy || proxy.httpProxy;
      throw new Error(
        `Proxy inválido em ${variable} (${maskProxyUrl(value)}): ${error.message}`
      );
    }
    return proxy;
  }

  if (nativeProxyEnabled({ env, envFileKeys, execArgv, version })) return proxy;

  throw new Error(
    `Proxy configurado (${describeProxy(proxy)}), mas esta versão do Node ` +
      `(${version}) não oferece http.setGlobalProxyFromEnv. ` +
      'Atualize para Node 24.14+ ou, no Node 22.21+, exporte NODE_USE_ENV_PROXY=1 ' +
      'no shell antes de rodar o comando.'
  );
}

module.exports = {
  proxyFromEnv,
  maskProxyUrl,
  describeProxy,
  supportsNativeProxyFlag,
  applyProxyFromEnv,
};
