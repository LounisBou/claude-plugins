// The Cloudflare side of the address: the Access application that guards it, the named tunnel that
// reaches the router, then the DNS record. The record goes through the cloudflare plugin's engine;
// tunnels and Access are no command of that engine, so they are called here.
import type { Config } from './config.ts'
import { PreviewError } from './config.ts'

export interface ApiAnswer {
  readonly success: boolean
  readonly result?: unknown
  readonly status?: number
  readonly message?: string
}

export interface CloudflareDeps {
  /** One call of the Cloudflare API, the token in its header only. */
  readonly call: (method: string, path: string, body?: unknown) => Promise<ApiAnswer>
  /** The cloudflare plugin's engine: `write` picks cf-write.py over cf.py. */
  readonly engine: (request: { command: string; args: Record<string, unknown>; account: string }, write: boolean) => Promise<{ code: number; stdout: string; stderr: string }>
  readonly accountId: string
  readonly save: (values: Record<string, string>) => void
  readonly state: () => Record<string, string>
  readonly saveToken: (secret: string) => void
  readonly dropToken: () => void
  readonly out: (line: string) => void
}

const SESSION = '720h'
const tunnelName = (config: Config): string => config.host.replace(/\./g, '-')
const zoneOf = (config: Config): string => config.host.split('.').slice(1).join('.')
const accountOf = (config: Config): string => {
  if (config.access.account === undefined) throw new PreviewError('access.account names no Cloudflare account in the configuration')
  return config.access.account
}

async function expect(deps: CloudflareDeps, method: string, path: string, body?: unknown): Promise<unknown> {
  const answer = await deps.call(method, path, body)
  if (!answer.success) throw new PreviewError(`${method} ${path.replace(`/accounts/${deps.accountId}`, '/accounts/<account>')} refused ${answer.status ?? ''} ${answer.message ?? ''}`.trim())
  return answer.result
}

const items = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null) : [])
const field = (item: Record<string, unknown> | undefined, key: string): string => {
  const value = item?.[key]
  if (typeof value !== 'string') throw new PreviewError(`Cloudflare answered no ${key}`)
  return value
}

async function find(deps: CloudflareDeps, path: string, wanted: Record<string, string>): Promise<Record<string, unknown> | undefined> {
  return items(await expect(deps, 'GET', path)).find(item => Object.entries(wanted).every(([key, value]) => item[key] === value))
}

async function organization(deps: CloudflareDeps, config: Config): Promise<string> {
  const base = `/accounts/${deps.accountId}/access/organizations`
  const answer = await deps.call('GET', base)
  let domain: string
  if (answer.success && typeof answer.result === 'object' && answer.result !== null) {
    domain = field(answer.result as Record<string, unknown>, 'auth_domain')
    deps.out(`organization: already there, ${domain}`)
  } else {
    const created = await expect(deps, 'POST', base, { name: config.access.team, auth_domain: `${config.access.team}.cloudflareaccess.com` })
    domain = field(created as Record<string, unknown>, 'auth_domain')
    deps.out(`organization: created, ${domain}`)
    deps.save({ organization_created: domain })
  }
  return domain.replace(/\.cloudflareaccess\.com$/, '')
}

async function pinProvider(deps: CloudflareDeps): Promise<string> {
  const base = `/accounts/${deps.accountId}/access/identity_providers`
  let provider = await find(deps, base, { type: 'onetimepin' })
  if (provider === undefined) {
    provider = (await expect(deps, 'POST', base, { name: 'One-time PIN', type: 'onetimepin', config: {} })) as Record<string, unknown>
    deps.out(`identity provider: created, one-time PIN ${field(provider, 'id')}`)
    deps.save({ identity_provider_created: field(provider, 'id') })
  } else {
    deps.out(`identity provider: already there, one-time PIN ${field(provider, 'id')}`)
  }
  return field(provider, 'id')
}

async function application(deps: CloudflareDeps, config: Config, provider: string): Promise<string> {
  const base = `/accounts/${deps.accountId}/access/apps`
  let app = await find(deps, base, { domain: config.host })
  if (app === undefined) {
    app = (await expect(deps, 'POST', base, {
      name: `Preview ${config.host}`,
      type: 'self_hosted',
      domain: config.host,
      session_duration: SESSION,
      allowed_idps: [provider],
      auto_redirect_to_identity: true,
      app_launcher_visible: false,
      http_only_cookie_attribute: true,
      policies: [{ name: 'Allowed', decision: 'allow', precedence: 1, include: config.access.emails.map(email => ({ email: { email } })) }],
    })) as Record<string, unknown>
    deps.out(`access application: created ${field(app, 'id')}`)
  } else {
    deps.out(`access application: already there ${field(app, 'id')}`)
  }
  deps.save({ application: field(app, 'id'), audience: field(app, 'aud') })
  return field(app, 'aud')
}

async function tunnel(deps: CloudflareDeps, config: Config, team: string, audience: string): Promise<string> {
  const base = `/accounts/${deps.accountId}/cfd_tunnel`
  let found = await find(deps, `${base}?is_deleted=false`, { name: tunnelName(config) })
  if (found === undefined) {
    found = (await expect(deps, 'POST', base, { name: tunnelName(config), config_src: 'cloudflare' })) as Record<string, unknown>
    deps.out(`tunnel: created ${field(found, 'id')}`)
  } else {
    deps.out(`tunnel: already there ${field(found, 'id')}`)
  }
  const id = field(found, 'id')
  deps.save({ tunnel: id })
  // The connector itself refuses a request that carries no valid Access token for this application
  await expect(deps, 'PUT', `${base}/${id}/configurations`, {
    config: {
      ingress: [
        { hostname: config.host, service: `http://${config.local.address}`, originRequest: { access: { required: true, teamName: team, audTag: [audience] } } },
        { service: 'http_status:404' },
      ],
    },
  })
  deps.out('tunnel: ingress set, Access token required')
  const secret = await expect(deps, 'GET', `${base}/${id}/token`)
  if (typeof secret !== 'string') throw new PreviewError('Cloudflare answered no tunnel token')
  deps.saveToken(secret)
  return id
}

async function engine(deps: CloudflareDeps, config: Config, command: string, args: Record<string, unknown>, write: boolean): Promise<string> {
  const answer = await deps.engine({ command, args, account: accountOf(config) }, write)
  if (answer.code !== 0) throw new PreviewError(`the cloudflare engine refused ${command} (exit ${answer.code}): ${answer.stderr.trim()}`)
  return answer.stdout
}

/** The records of the address's name, every type: `dns-list` answers [] with exit 0 when there is none, so any other exit is an error. */
async function recordsOf(deps: CloudflareDeps, config: Config, zone: string): Promise<Record<string, unknown>[]> {
  return items(JSON.parse(await engine(deps, config, 'dns-list', { zone, name: config.host, json: true }, false)))
}

async function record(deps: CloudflareDeps, config: Config, tunnelId: string): Promise<void> {
  const zone = zoneOf(config)
  const content = `${tunnelId}.cfargotunnel.com`
  let found = (await recordsOf(deps, config, zone))[0]
  if (found === undefined) {
    await engine(deps, config, 'dns-create', { zone, name: config.host, type: 'CNAME', content, proxied: true, comment: 'preview address (preview plugin)' }, true)
    deps.out(`dns: created CNAME ${config.host} -> ${content}`)
    // dns-create prints a table: the record's id, which destroy deletes, is read back
    found = (await recordsOf(deps, config, zone)).find(item => item['content'] === content)
  } else if (found['content'] !== content) {
    throw new PreviewError(`${config.host} already has a record (${String(found['type'])} ${String(found['content'])}): not touched`)
  } else {
    deps.out('dns: already there')
  }
  deps.save({ zone, record: field(found, 'id') })
}

/** Access first, the tunnel next, the DNS record last: the address never answers before Access guards it. */
export async function provision(deps: CloudflareDeps, config: Config): Promise<void> {
  accountOf(config)
  const team = await organization(deps, config)
  const audience = await application(deps, config, await pinProvider(deps))
  await record(deps, config, await tunnel(deps, config, team, audience))
}

/** The record, the tunnel and the application; the Zero Trust organization and its PIN provider are kept. */
export async function destroy(deps: CloudflareDeps, config: Config): Promise<void> {
  const state = deps.state()
  if (state['record'] !== undefined && state['zone'] !== undefined) {
    await engine(deps, config, 'dns-delete', { zone: state['zone'], record: state['record'] }, true)
    deps.out('dns: deleted')
  }
  if (state['tunnel'] !== undefined) {
    const base = `/accounts/${deps.accountId}/cfd_tunnel/${state['tunnel']}`
    await deps.call('DELETE', `${base}/connections`)
    await expect(deps, 'DELETE', base)
    deps.dropToken()
    deps.out('tunnel: deleted')
  }
  if (state['application'] !== undefined) {
    await expect(deps, 'DELETE', `/accounts/${deps.accountId}/access/apps/${state['application']}`)
    deps.out('access application: deleted')
  }
  deps.out('kept: the Zero Trust organization and its one-time PIN provider (dashboard to remove)')
}
