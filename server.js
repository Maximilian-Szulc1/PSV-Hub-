
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const API_TOKEN = process.env.FOOTBALL_DATA_TOKEN;

const API_BASE = 'https://api.football-data.org/v4/';
const CACHE_TTL = 15 * 60 * 1000;
const REQUEST_TIMEOUT = 12000;

const cache = new Map();

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ico': 'image/x-icon'
};

// ========================================
// .ENV LOADER
// ========================================

function loadEnv() {
    try {
        const envFile = path.join(ROOT, '.env');

        if (!fs.existsSync(envFile)) return;

        const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);

        for (const line of lines) {
            const match = line.match(
                /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/
            );

            if (!match) continue;

            const key = match[1];
            let value = match[2];

            if (
                (value.startsWith('"') && value.endsWith('"')) ||
                (value.startsWith("'") && value.endsWith("'"))
            ) {
                value = value.slice(1, -1);
            }

            if (!process.env[key]) {
                process.env[key] = value;
            }
        }
    } catch (error) {
        console.error('.env laden mislukt:', error.message);
    }
}

loadEnv();

// ========================================
// CACHE
// ========================================

async function cachedGet(key, loader, ttl = CACHE_TTL) {
    const cached = cache.get(key);

    if (cached && Date.now() - cached.time < ttl) {
        return cached.data;
    }

    try {
        const data = await loader();

        cache.set(key, {
            data,
            time: Date.now()
        });

        return data;
    } catch (error) {
        if (cached) {
            console.warn('Cache fallback:', key);
            return cached.data;
        }

        throw error;
    }
}

// ========================================
// JSON RESPONSES
// ========================================

function sendJSON(res, status, data) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });

    res.end(JSON.stringify(data));
}

// ========================================
// FOOTBALL-DATA API
// ========================================

async function football(route) {
    const token = process.env.FOOTBALL_DATA_TOKEN;

    if (!token) {
        throw new Error(
            'API-token ontbreekt. Voeg FOOTBALL_DATA_TOKEN toe bij Render Environment Variables.'
        );
    }

    const response = await fetch(API_BASE + route, {
        headers: {
            'X-Auth-Token': token,
            'User-Agent': 'PSV-Hub/2.0'
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });

    if (!response.ok) {
        const messages = {
            400: 'Ongeldig API-verzoek.',
            403: 'API-token ongeldig of geen toegang tot deze competitie.',
            404: 'Gegevens niet gevonden bij football-data.org.',
            429: 'API-limiet bereikt. Probeer later opnieuw.',
            500: 'Football-data.org heeft een serverfout.',
            503: 'Football-data.org is tijdelijk niet beschikbaar.'
        };

        throw new Error(
            messages[response.status] ||
            'Football-data.org fout ' + response.status
        );
    }

    return response.json();
}

// ========================================
// COMPETITIESTANDEN
// ========================================

async function getStandings(code, force = false) {
    if (!['DED', 'CL'].includes(code)) {
        throw new Error('Ongeldige competitie.');
    }

    const key = 'standings_' + code;
    const cached = cache.get(key);

    if (!force && cached && Date.now() - cached.time < CACHE_TTL) {
        return cached.data;
    }

    try {
        const raw = await football(
            'competitions/' + code + '/standings'
        );

        const data = {
            standings: raw.standings || [],
            fetchedAt: new Date().toISOString()
        };

        cache.set(key, {
            data,
            time: Date.now()
        });

        return data;
    } catch (error) {
        if (cached) {
            return {
                ...cached.data,
                stale: true,
                warning: error.message
            };
        }

        throw error;
    }
}

// ========================================
// PSV TEAM ID
// ========================================

let psvId = null;

async function getPSVId() {
    if (psvId) return psvId;

    const data = await football('competitions/DED/standings');

    const rows = (data.standings || [])
        .flatMap(block => block.table || []);

    const psv = rows.find(row =>
        /\bpsv\b/i.test(row.team?.name || '')
    );

    if (!psv) {
        throw new Error('PSV niet gevonden in de Eredivisie-stand.');
    }

    psvId = psv.team.id;

    return psvId;
}

// ========================================
// WEDSTRIJDEN
// ========================================

async function getMatches() {
    const teamId = await getPSVId();

    const day = offset => {
        return new Date(Date.now() + offset * 86400000)
            .toISOString()
            .slice(0, 10);
    };

    const route =
        'teams/' + teamId +
        '/matches?dateFrom=' + day(-60) +
        '&dateTo=' + day(90);

    const data = await football(route);

    return {
        matches: (data.matches || [])
            .sort((a, b) =>
                a.utcDate.localeCompare(b.utcDate)
            )
    };
}

// ========================================
// TOPSCORERS
// ========================================

async function getScorers() {
    const data = await football(
        'competitions/DED/scorers?limit=100'
    );

    return {
        scorers: (data.scorers || [])
            .filter(s =>
                /\bpsv\b/i.test(s.team?.name || '')
            )
            .map(s => ({
                name: s.player?.name || 'Onbekend',
                goals: s.goals ?? 0,
                assists: s.assists ?? 0,
                team: s.team?.name || 'PSV'
            }))
    };
}

// ========================================
// RSS NIEUWS
// ========================================

const feeds = {
    NOS: 'https://feeds.nos.nl/nosvoetbal',
    VI: 'https://www.vi.nl/feed/news.xml',
    VoetbalPrimeur: 'https://www.voetbalprimeur.nl/feed/news.xml'
};

const seenNews = new Map();

function decodeEntities(value) {
    const entities = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
        nbsp: ' '
    };

    return value.replace(
        /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
        (match, entity) => {
            if (entity.startsWith('#x')) {
                return String.fromCodePoint(
                    parseInt(entity.slice(2), 16)
                );
            }

            if (entity.startsWith('#')) {
                return String.fromCodePoint(
                    parseInt(entity.slice(1), 10)
                );
            }

            return entities[entity] ?? match;
        }
    );
}

function extractTag(xml, tag) {
    const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const regex = new RegExp(
        '<' + escapedTag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' +
        escapedTag + '\\s*>',
        'i'
    );

    const match = xml.match(regex);

    if (!match) return '';

    return decodeEntities(
        match[1]
            .replace(/<!\[CDATA\[|\]\]>/g, '')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
    );
}

function extractImage(xml) {
    const match = xml.match(
        /<(?:enclosure|media:content|media:thumbnail)\b[^>]*\burl=["']([^"']+)["']/i
    ) || xml.match(
        /<img\b[^>]*\bsrc=["']([^"']+)["']/i
    );

    if (!match) return '';

    const url = decodeEntities(match[1]);

    return /^https?:\/\//i.test(url) ? url : '';
}

async function getNews() {
    const results = await Promise.allSettled(
        Object.entries(feeds).map(async ([source, address]) => {
            const response = await fetch(address, {
                headers: {
                    'User-Agent': 'PSV-Hub/2.0'
                },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT)
            });

            if (!response.ok) {
                throw new Error(
                    source + ' RSS fout ' + response.status
                );
            }

            const xml = await response.text();

            const items = xml.match(
                /<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi
            ) || [];

            for (const item of items) {
                const title = extractTag(item, 'title');
                const link = extractTag(item, 'link');

                if (!title) continue;

                const description =
                    extractTag(item, 'description') ||
                    extractTag(item, 'content:encoded');

                const pubDate = extractTag(item, 'pubDate');
                const date = new Date(pubDate);

                const psv = /\bpsv\b/i.test(
                    title + ' ' + description
                );

                seenNews.set(link || title, {
                    image: extractImage(item),
                    source,
                    title,
                    link,
                    desc: description.length > 200
                        ? description.slice(0, 200) + '…'
                        : description,
                    date: isNaN(date.getTime())
                        ? ''
                        : date.toISOString(),
                    psv
                });
            }
        })
    );

    results.forEach(result => {
        if (result.status === 'rejected') {
            console.warn(
                'Nieuwsbron mislukt:',
                result.reason.message
            );
        }
    });

    const all = [...seenNews.values()]
        .sort((a, b) => b.date.localeCompare(a.date));

    if (!all.length) {
        throw new Error('Nieuws niet beschikbaar.');
    }

    let psvCount = 0;

    const items = all.filter((item, index) => {
        if (item.psv && psvCount < 100) {
            psvCount++;
            return true;
        }

        return index < 60;
    });

    return { items };
}

// ========================================
// API ROUTES
// ========================================

async function handleAPI(req, res, url) {
    try {
        if (url.pathname === '/api/matches') {
            return sendJSON(
                res,
                200,
                await cachedGet('matches', getMatches)
            );
        }

        if (url.pathname === '/api/scorers') {
            return sendJSON(
                res,
                200,
                await cachedGet('scorers', getScorers)
            );
        }

        if (url.pathname === '/api/news') {
            return sendJSON(
                res,
                200,
                await cachedGet('news', getNews)
            );
        }

        if (url.pathname === '/api/standings') {
            const code = url.searchParams.get('competition');

            if (!['DED', 'CL'].includes(code)) {
                return sendJSON(res, 400, {
                    error: 'Ongeldige competitie. Gebruik DED of CL.'
                });
            }

            const force = url.searchParams.has('refresh');

            return sendJSON(
                res,
                200,
                await getStandings(code, force)
            );
        }

        return sendJSON(res, 404, {
            error: 'API-endpoint niet gevonden.'
        });
    } catch (error) {
        console.error('API fout:', error.message);

        return sendJSON(res, 502, {
            error: error.message || 'Onbekende serverfout.'
        });
    }
}

// ========================================
// WEBSITE FILES
// ========================================

function serveFile(res, pathname) {
    const file = pathname === '/'
        ? 'index.html'
        : pathname.slice(1);

    const allowed = [
        'index.html',
        'style.css',
        'script.js'
    ];

    if (!allowed.includes(file)) {
        res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8'
        });

        return res.end('Pagina niet gevonden.');
    }

    const fullPath = path.join(ROOT, file);

    fs.readFile(fullPath, (error, content) => {
        if (error) {
            res.writeHead(404, {
                'Content-Type': 'text/plain; charset=utf-8'
            });

            return res.end('Bestand niet gevonden.');
        }

        res.writeHead(200, {
            'Content-Type': MIME_TYPES[path.extname(file)],
            'Cache-Control': file === 'index.html'
                ? 'no-cache'
                : 'public, max-age=3600'
        });

        res.end(content);
    });
}

// ========================================
// MAIN SERVER
// ========================================

const server = http.createServer(async (req, res) => {
    const url = new URL(
        req.url,
        'http://' + (req.headers.host || 'localhost')
    );

    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Allow': 'GET, HEAD'
        });

        return res.end('Methode niet toegestaan.');
    }

    if (url.pathname.startsWith('/api/')) {
        return handleAPI(req, res, url);
    }

    return serveFile(res, url.pathname);
});

server.listen(PORT, HOST, () => {
    console.log('===================================');
    console.log(' PSV Hub server gestart');
    console.log(' Poort: ' + PORT);
    console.log(' Lokaal: http://localhost:' + PORT);
    console.log(' Render: online indien gedeployed');
    console.log('===================================');

    if (!process.env.FOOTBALL_DATA_TOKEN) {
        console.warn('LET OP: FOOTBALL_DATA_TOKEN ontbreekt.');
    }
});

server.on('error', error => {
    console.error('Serverfout:', error.message);
});
