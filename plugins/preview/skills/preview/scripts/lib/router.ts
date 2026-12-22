// The router: one Caddy on this machine serves each entry's production build, chosen by the
// `poc` cookie that `?poc=<id>` sets; the catalogue is the home page; whatever is no file of the
// build goes to the entry's API (Mercure included). The tunnel is the only way in from outside.
import { join } from 'node:path'

/** Icons a build may carry, copied beside the catalogue so the installed preview shows them. */
export const ICONS = ['android-chrome-192x192.png', 'android-chrome-512x512.png', 'apple-touch-icon.png', 'favicon-32x32.png'] as const

/** An id: a row and its variant (`185-A`, `171A+175C`) or a pull request's number. */
export const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,40}$/

export interface RoutedEntry {
  readonly id: string
  /** The API that answers what is no file of the build, or none. */
  readonly api?: string
}

/** The built page of an entry: the preview's manifest (fetched with the Access cookie) and the banner, which knows its commit. */
export function stamp(html: string, id: string, commit: string): string {
  const manifest = '<link rel="manifest" href="/_preview/manifest.webmanifest" crossorigin="use-credentials">'
  const withManifest = html.replace(/<link rel="manifest"[^>]*>/g, '').replace('</head>', `${manifest}</head>`)
  const banner = `<script src="/_preview/banner.js" data-poc="${id}" data-commit="${commit}" defer></script>`
  return withManifest.replace('</body>', `${banner}</body>`)
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function relay(api: string): string {
  const tls = api.startsWith('https:') ? '\n\t\t\t\ttransport http {\n\t\t\t\t\ttls_insecure_skip_verify\n\t\t\t\t}' : ''
  return `reverse_proxy ${api} {
				header_up Host {upstream_hostport}
				header_up -X-Forwarded-For
				header_up -X-Forwarded-Host
				header_up -X-Forwarded-Proto
				header_down Set-Cookie \`(?i);\\s*Domain=[^;]*\` ""
				flush_interval -1${tls}
			}`
}

export interface RouterPaths {
  /** Each entry's build, `<sites>/<id>`. */
  readonly sites: string
  /** The public catalogue and the icons. */
  readonly public: string
  /** The catalogue page, banner, worker and manifest. */
  readonly web: string
}

/** The router's whole configuration, one block per entry. */
export function caddyfile(entries: readonly RoutedEntry[], paths: RouterPaths, port: number): string {
  const choose: string[] = []
  const assets: string[] = []
  const apps: string[] = []
  entries.forEach((entry, number) => {
    const site = join(paths.sites, entry.id)
    choose.push(`
		@choose${number} query poc=${entry.id}
		route @choose${number} {
			header +Set-Cookie "poc=${entry.id}; Path=/; SameSite=Lax; Secure; Max-Age=31536000"
			uri query {
				-poc
				r 1
			}
			redir * {uri} 302
		}`)
    // A build's names repeat from one publication to the next, so only a content-hashed name (`name-<8 chars>.ext`)
    // is cached for a year; every other name, the page included, revalidates
    assets.push(`
		handle_path /_poc/${entry.id}/* {
			root * "${site}"
			@hashed path_regexp hashed -[A-Za-z0-9_-]{8}\\.[A-Za-z0-9]+$
			handle @hashed {
				header Cache-Control "public, max-age=31536000, immutable"
				file_server
			}
			handle {
				header Cache-Control no-cache
				file_server
			}
		}`)
    // The app starts on `/` only when the visitor was already in it: a typed or installed address is the catalogue
    apps.push(`
		@entry${number} header_regexp Cookie \`(?:^|;\\s*)poc=${escapeRegExp(entry.id)}(?:$|;)\`
		handle @entry${number} {
			@page {
				method GET HEAD
				header Accept *text/html*
			}
			handle @page {
				root * "${site}"
				try_files {path} /index.html
				header Cache-Control no-store
				file_server
			}
			@file file {
				root "${site}"
				try_files {path}
			}
			handle @file {
				root * "${site}"
				header Cache-Control no-cache
				file_server
			}
			handle {
				${entry.api === undefined ? 'respond 404' : relay(entry.api)}
			}
		}`)
  })
  return `{
	admin 127.0.0.1:${port + 1}
	auto_https off
	persist_config off
}

http://:${port} {
	bind 127.0.0.1
	route {${choose.join('')}
		@unknown query poc=*
		redir @unknown /_preview/ 302

		@worker path /service-worker.js
		handle @worker {
			rewrite * /sw.js
			root * "${paths.web}"
			header Cache-Control no-store
			file_server
		}
		handle /_preview/catalog.json {
			root * "${paths.public}"
			rewrite * /catalog.json
			header Cache-Control no-store
			file_server
		}
		@icons path ${ICONS.map(icon => `/_preview/${icon}`).join(' ')}
		handle @icons {
			uri strip_prefix /_preview
			root * "${paths.public}"
			file_server
		}
		redir /_preview /_preview/ 302
		handle_path /_preview/* {
			root * "${paths.web}"
			header Cache-Control no-cache
			file_server
		}
		@home {
			path /
			expression \`{query} == ""\`
			header Sec-Fetch-Site none
			header Sec-Fetch-Site cross-site
		}
		handle @home {
			root * "${paths.web}"
			header Cache-Control no-store
			file_server
		}${assets.join('')}
		handle /_poc/* {
			respond 404
		}${apps.join('')}
		@start path /
		handle @start {
			root * "${paths.web}"
			header Cache-Control no-store
			file_server
		}
		@lost header Accept *text/html*
		redir @lost /_preview/ 302
		respond 404
	}
}
`
}
