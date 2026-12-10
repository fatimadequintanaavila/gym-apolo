// Edge Function "gym-invitation" (versión corregida): la entrenadora crea la ficha de un socio
// y recibe un enlace de invitación para enviárselo por WhatsApp. No envía correos.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE_URL = Deno.env.get('SITE_URL') ?? ''
const cors = {
  'Access-Control-Allow-Origin': SITE_URL ? new URL(SITE_URL).origin : '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

function fromDict(name: string): string | undefined {
  try { return JSON.parse(Deno.env.get(name) ?? '{}').default || undefined } catch { return undefined }
}
const URL_API = Deno.env.get('SUPABASE_URL')!
const PUBLIC_KEY = fromDict('SUPABASE_PUBLISHABLE_KEYS') ?? Deno.env.get('SUPABASE_ANON_KEY')!
const ADMIN_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? fromDict('SUPABASE_SECRET_KEYS')!
const noSession = { persistSession: false, autoRefreshToken: false }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  if (!SITE_URL) { console.error('Falta el secreto SITE_URL'); return json({ error: 'could_not_invite' }, 500) }

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const caller = createClient(URL_API, PUBLIC_KEY, { auth: noSession, global: { headers: { Authorization: `Bearer ${jwt}` } } })
  const { data: { user }, error: userError } = await caller.auth.getUser(jwt)
  if (!user) { console.error('No se pudo validar la sesión:', userError?.message); return json({ error: 'trainer_only' }, 401) }
  const { data: me, error: meError } = await caller.from('profiles').select('role').eq('id', user.id).maybeSingle()
  if (meError) console.error('Error leyendo el perfil:', meError.message)
  if (me?.role !== 'trainer') { console.error('Rol recibido:', me?.role ?? 'ninguno'); return json({ error: 'trainer_only' }, 403) }

  let body: { name?: unknown; email?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_invitation' }, 400) }
  const name = String(body?.name ?? '').trim()
  const email = String(body?.email ?? '').trim().toLowerCase()
  if (!name || name.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return json({ error: 'invalid_invitation' }, 400)

  const admin = createClient(URL_API, ADMIN_KEY, { auth: noSession })
  const { data, error } = await admin.auth.admin.generateLink({ type: 'invite', email })
  if (error || !data?.user || !data.properties?.hashed_token) {
    console.error('generateLink:', error?.message)
    const taken = /already|registered|exists/i.test(error?.message ?? '')
    return json({ error: taken ? 'email_unavailable' : 'could_not_invite' }, taken ? 409 : 500)
  }

  const { error: profileError } = await admin.from('profiles')
    .insert({ id: data.user.id, name, role: 'member', trainer_id: user.id })
  if (profileError) {
    console.error('Crear ficha:', profileError.message)
    await admin.auth.admin.deleteUser(data.user.id)
    return json({ error: 'could_not_invite' }, 500)
  }

  const link = new URL(SITE_URL)
  link.hash = new URLSearchParams({ invitar: data.properties.hashed_token, tipo: 'invite' }).toString()
  return json({ url: link.href, memberId: data.user.id })
})
