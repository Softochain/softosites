// Local user-agent parsing: device type, OS and browser from the User-Agent header, with no library and no lookup.
// Covers what shop traffic in Bangladesh actually sends: Android phones, iPhones, Facebook / Instagram / TikTok in-app
// browsers (ads open there), Samsung Internet, Opera, UC Browser, Edge, Chrome, Firefox and Safari.
// Bots are recognised here too (isBot), so the ingest drops them before anything is stored.

export type Device = 'mobile' | 'tablet' | 'desktop'
export type ParsedUa = { device: Device; os: string; browser: string }

/** Crawlers, link previews, monitors, headless browsers and HTTP libraries: never counted as visitors */
const BOT =
  /bot\b|bot\/|crawl|spider|slurp|archiver|scrape|headless|phantomjs|puppeteer|playwright|selenium|webdriver|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|statuscake|site24x7|newrelic|datadog|facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp\/|telegrambot|discordbot|slackbot|twitterbot|linkedinbot|embedly|quora link|skypeuripreview|bingpreview|googleother|google-inspectiontool|apis-google|mediapartners|adsbot|feedfetcher|curl\/|wget\/|python-|python\/|aiohttp|httpx|go-http|java\/|okhttp|axios\/|node-fetch|undici|postman|insomnia|libwww|http_request|httpclient|ruby|perl|php\/|scrapy|gptbot|chatgpt|claudebot|claude-web|anthropic|perplexity|bytespider|ccbot|amazonbot|applebot|yandex|baiduspider|semrush|ahrefs|mj12|dotbot|petalbot|dataforseo|serpstat|screaming frog/i

export function isBot(ua: string | null | undefined): boolean {
  if (!ua || ua.length < 20) return true
  return BOT.test(ua)
}

function osOf(ua: string): string {
  if (/windows phone/i.test(ua)) return 'Windows Phone'
  if (/windows nt/i.test(ua)) return 'Windows'
  if (/iphone|ipod/i.test(ua)) return 'iOS'
  if (/ipad/i.test(ua)) return 'iPadOS'
  if (/android/i.test(ua)) return 'Android'
  if (/cros/i.test(ua)) return 'ChromeOS'
  // iPadOS 13+ asks for the desktop site and says Macintosh; the tracker's touch flag tells them apart (see parseUa)
  if (/mac os x|macintosh/i.test(ua)) return 'macOS'
  if (/linux|x11/i.test(ua)) return 'Linux'
  return 'Other'
}

function browserOf(ua: string): string {
  // In-app browsers first: they also say Chrome or Safari
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return 'Facebook'
  if (/Instagram/i.test(ua)) return 'Instagram'
  if (/BytedanceWebview|musical_ly|TikTok/i.test(ua)) return 'TikTok'
  if (/Messenger|MESSENGER/.test(ua)) return 'Messenger'
  if (/\bLine\//.test(ua)) return 'LINE'
  if (/imo\b/i.test(ua) && /android/i.test(ua) && /; wv\)/.test(ua)) return 'imo'
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge'
  if (/OPR\/|Opera|OPX\//.test(ua)) return 'Opera'
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet'
  if (/UCBrowser|UCWEB/i.test(ua)) return 'UC Browser'
  if (/YaBrowser/.test(ua)) return 'Yandex'
  if (/Firefox|FxiOS/.test(ua)) return 'Firefox'
  if (/CriOS|Chrome\//.test(ua)) return /; wv\)/.test(ua) ? 'Android WebView' : 'Chrome'
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari'
  if (/iPhone|iPad/.test(ua)) return 'Safari'
  return 'Other'
}

function deviceOf(ua: string, os: string, touch: boolean): Device {
  if (/ipad|tablet|kindle|silk|playbook/i.test(ua) || os === 'iPadOS') return 'tablet'
  // Android tablets leave "Mobile" out of the UA
  if (/android/i.test(ua) && !/mobile/i.test(ua)) return 'tablet'
  if (/mobi|iphone|ipod|android|windows phone|opera mini/i.test(ua)) return 'mobile'
  if (os === 'macOS' && touch) return 'tablet'
  return 'desktop'
}

/**
 * Device, OS and browser of a User-Agent. `touch` is the tracker's "has a touch screen" flag: an iPad asking for the
 * desktop site sends a Mac UA, and only that flag tells it apart.
 */
export function parseUa(ua: string, touch = false): ParsedUa {
  let os = osOf(ua)
  if (os === 'macOS' && touch) os = 'iPadOS'
  return { device: deviceOf(ua, os, touch), os, browser: browserOf(ua) }
}
