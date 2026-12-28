// GET /api/health — can the chat answer, and with the language model or without?
//
// 200 whenever this process is up. `ok` is false, and `problems` says why, while
// the model is not replying: vfb-status shows that as a warning rather than as an
// outage, which is what it is, since questions are still answered from VFB's
// data. Asking makes a one-token test call at most once a minute, so a monitor
// or a page may poll it. No configuration and no gateway address is reported.
import { getConfiguredApiBaseUrl, getConfiguredApiKey, getConfiguredModel } from '../../../lib/runtimeConfig.js'
import { roleRequestOptions } from '../../../lib/roleProfiles.mjs'
import { modelHealth, probeModel } from '../../../lib/modelHealth.mjs'
import { startSavedAnswers } from '../../../lib/savedAnswers.mjs'

export const dynamic = 'force-dynamic'

export async function GET() {
  // The status page asks every minute, so this is the first to know of a restart.
  startSavedAnswers()
  let model
  try {
    model = await probeModel({
      baseUrl: getConfiguredApiBaseUrl(),
      apiKey: getConfiguredApiKey(),
      model: roleRequestOptions('synth', { fallback: getConfiguredModel() }).model,
      everyMs: 60 * 1000
    })
  } catch {
    model = modelHealth.status()
  }
  const ok = model.state !== 'unavailable'
  return Response.json({
    ok,
    problems: ok ? [] : [`Language model not replying (${model.last_error || 'no response'}); questions are answered from VFB data only`],
    model
  }, { headers: { 'cache-control': 'no-store' } })
}
