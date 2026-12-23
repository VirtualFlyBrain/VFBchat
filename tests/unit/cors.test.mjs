import test from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedOrigin, corsHeadersFor, parseExtraOrigins, isApiPath } from '../../lib/cors.mjs'

test('VFB sites over https are allowed, at any subdomain depth', () => {
  for (const origin of [
    'https://virtualflybrain.org',
    'https://www.virtualflybrain.org',
    'https://v3.virtualflybrain.org',
    'https://v3-dev.virtualflybrain.org',
    'https://fafb.catmaid.virtualflybrain.org'
  ]) assert.equal(isAllowedOrigin(origin), true, origin)
})

test('look-alike and malformed origins are refused', () => {
  for (const origin of [
    'https://virtualflybrain.org.example.com',
    'https://notvirtualflybrain.org',
    'https://evil.com/virtualflybrain.org',
    'https://virtualflybrain.org@evil.com',
    'https://evil.com#.virtualflybrain.org',
    'http://v3.virtualflybrain.org',
    'https://v3.virtualflybrain.org:8443',
    'https://v3.virtualflybrain.org/',
    'null', '', undefined, null, 42, 'not a url'
  ]) assert.equal(isAllowedOrigin(origin), false, String(origin))
})

test('extra origins match exactly and only when configured', () => {
  const extra = parseExtraOrigins(' http://localhost:8080/ , https://example.test ')
  assert.deepEqual(extra, ['http://localhost:8080', 'https://example.test'])
  assert.equal(isAllowedOrigin('http://localhost:8080', extra), true)
  assert.equal(isAllowedOrigin('http://localhost:8081', extra), false)
  assert.equal(isAllowedOrigin('http://localhost:8080'), false)
  assert.deepEqual(parseExtraOrigins(undefined), [])
})

test('headers echo the origin, vary on it and never allow credentials', () => {
  const h = corsHeadersFor('https://v3-dev.virtualflybrain.org')
  assert.equal(h['Access-Control-Allow-Origin'], 'https://v3-dev.virtualflybrain.org')
  assert.equal(h.Vary, 'Origin')
  assert.match(h['Access-Control-Allow-Methods'], /POST/)
  assert.equal(h['Access-Control-Allow-Headers'], 'Content-Type')
  assert.equal('Access-Control-Allow-Credentials' in h, false)
  assert.equal(corsHeadersFor('https://evil.com'), null)
  assert.equal(corsHeadersFor(undefined), null)
})

test('only /api paths are covered', () => {
  assert.equal(isApiPath('/api/chat'), true)
  assert.equal(isApiPath('/api'), true)
  assert.equal(isApiPath('/apiary'), false)
  assert.equal(isApiPath('/'), false)
  assert.equal(isApiPath('/privacy'), false)
})
